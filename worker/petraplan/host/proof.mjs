// CI only, synthetic PDF, real Docker and loopback transport, no production secrets.
import assert from 'node:assert/strict'
import {spawn} from 'node:child_process'
import {randomBytes} from 'node:crypto'
import {readFile} from 'node:fs/promises'
import {inspectRemoteInvoice} from '../../../lib/petraplan/remote-worker-client.mjs'
import {sha256} from '../../../lib/petraplan/petraplan-local-runner.mjs'
const image=process.env.CI_PETRAPLAN_IMAGE_ID
assert.match(image??'',/^sha256:[a-f0-9]{64}$/)
const key=randomBytes(32).toString('hex')
const child=spawn(process.execPath,[new URL('./server.mjs',import.meta.url).pathname],{stdio:'ignore',env:{PATH:process.env.PATH,HOME:process.env.HOME,MILA_WORKER_IMAGE_ID:image,MILA_WORKER_KEY:key,MILA_WORKER_GATEWAY_ENABLED:'1',MILA_WORKER_MODE:'fixture'}})
const loopback='http://127.0.0.1:8787/v1/check'
try{
  let running=false
  for(let i=0;i<30;i++){
    try{const r=await fetch(loopback,{signal:AbortSignal.timeout(300)});running=r.status===404;if(running)break}catch{}
    await new Promise(r=>setTimeout(r,200))
  }
  assert.ok(running,'loopback gateway unavailable')
  const bytes=await readFile(new URL('../fixtures/valid-xrechnung.pdf',import.meta.url))
  const unauth=await fetch(loopback,{method:'POST',body:bytes,headers:{'content-type':'application/octet-stream'}})
  assert.equal(unauth.status,401)
  await assert.rejects(inspectRemoteInvoice(Buffer.from('<Invoice/>'),{endpoint:loopback,key},{fetcher:(_url,options)=>fetch(loopback,options)}),/REMOTE_WORKER_UNAVAILABLE/)
  const result=await inspectRemoteInvoice(bytes,{fixtureOnly:true,endpoint:'https://test.example.invalid/v1/check',key},{fetcher:(_url,options)=>fetch(loopback,options)})
  assert.equal(result.inputSha256,sha256(bytes));assert.equal(result.status,'READY_FOR_REVIEW')
  assert.equal(result.pdfaAccepted,true);assert.equal(result.hybridMatched,true);assert.equal(result.technicalAccepted,true)
  assert.equal(result.releaseAllowed,false);assert.equal(result.requiresApproval,true)
  const conflict=await readFile(new URL('../fixtures/visible-amount-conflict.pdf',import.meta.url))
  const blocked=await inspectRemoteInvoice(conflict,{endpoint:loopback,key,fixtureOnly:true},{fetcher:(_url,options)=>fetch(loopback,options)})
  assert.equal(blocked.inputSha256,sha256(conflict));assert.equal(blocked.status,'BLOCKED');assert.equal(blocked.hybridMatched,false)
  assert.ok(blocked.blockerCodes.includes('PDF_XML_PAYABLE_DIFFERENT'));assert.equal(blocked.releaseAllowed,false)
  console.log('Signed loopback gateway + immutable image + real KoSIT/veraPDF/OCR: passed; no release authority.')
}finally{child.kill('SIGTERM')}
