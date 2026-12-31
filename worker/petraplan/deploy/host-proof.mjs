// Initial acceptance of the actual dedicated HTTPS host. Synthetic files only.
// Pass the HMAC key through the environment, never command-line arguments/logs.
import assert from 'node:assert/strict'
import {readFile} from 'node:fs/promises'
import {inspectRemoteInvoice} from '../../../lib/petraplan/remote-worker-client.mjs'
import {PILOT_FIXTURES} from '../../../lib/petraplan/pilot-fixtures.mjs'
import {sha256} from '../../../lib/petraplan/petraplan-local-runner.mjs'
import {requestProof,validKey,WORKER_PATH} from '../../../lib/petraplan/remote-protocol.mjs'
const key=process.env.MILA_WORKER_KEY
assert.ok(validKey(key),'Worker key missing or invalid')
const endpoint=new URL(process.env.MILA_PETRAPLAN_WORKER_URL??'https://invalid.invalid/')
assert.ok(endpoint.protocol==='https:'&&endpoint.pathname===WORKER_PATH&&!endpoint.port&&!endpoint.username&&!endpoint.password&&!endpoint.search&&!endpoint.hash,'Exact HTTPS endpoint required')
const config={endpoint:endpoint.href,key,fixtureOnly:true}
const unknown=Buffer.from('<Invoice/>')
const unsigned=await fetch(endpoint,{method:'POST',redirect:'error',headers:{'content-type':'application/octet-stream'},body:unknown,signal:AbortSignal.timeout(10_000)})
assert.equal(unsigned.status,401,'Unsigned request must be denied')
const p=requestProof(key,unknown,Date.now())
const forbidden=await fetch(endpoint,{method:'POST',redirect:'error',headers:{'content-type':'application/octet-stream','x-mila-timestamp':p.ts,'x-mila-nonce':p.nonce,'x-mila-input-sha256':p.hash,'x-mila-signature':p.signature},body:unknown,signal:AbortSignal.timeout(10_000)})
assert.equal(forbidden.status,403,'Unapproved file must be denied on host')
for(const [name,hash] of Object.entries(PILOT_FIXTURES)){
  const bytes=await readFile(new URL('../fixtures/'+name,import.meta.url))
  assert.equal(sha256(bytes),hash)
  const d=await inspectRemoteInvoice(bytes,config)
  assert.equal(d.inputSha256,hash)
  assert.equal(d.technicalAccepted,true)
  assert.equal(d.pdfaAccepted,true)
  assert.equal(d.requiresApproval,true)
  assert.equal(d.releaseAllowed,false)
  if(name==='valid-xrechnung.pdf'){
    assert.equal(d.status,'READY_FOR_REVIEW')
    assert.equal(d.hybridMatched,true)
  }else{
    assert.equal(d.status,'BLOCKED')
    assert.equal(d.hybridMatched,false)
    assert.ok(d.blockerCodes.includes('PDF_XML_PAYABLE_DIFFERENT'))
  }
  console.log(name+': '+d.status+'; SHA-256 and signed response verified; no release authority')
}
console.log('Dedicated HTTPS worker acceptance: passed. Netlify/UI acceptance still separate.')
