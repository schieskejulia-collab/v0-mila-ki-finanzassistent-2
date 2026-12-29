import {test,after} from 'node:test'
import assert from 'node:assert/strict'
import {readFile, writeFile, mkdir, mkdtemp, copyFile, rm} from 'node:fs/promises'
import {tmpdir} from 'node:os'
import {join,resolve} from 'node:path'
import {fileURLToPath} from 'node:url'
import {randomBytes} from 'node:crypto'
import {makePetraPlanReviewHandler} from '../lib/mila-core/petraplan-review.mjs'
import {makeProofLedger} from '../lib/mila-core/petraplan-proof-ledger.mjs'
import {makeBusinessStore} from '../lib/mila-core/petraplan-business-store.mjs'
import {inspectLocalInvoice,sha256} from '../lib/mila-core/petraplan-local-runner.mjs'
import {setupOrigin,makeSigned,disposePki,guard} from './origin-test-support.mjs'
import {normalizeGermanIban,validateReference} from '../lib/mila-core/petraplan-business-policy.mjs'

// Real KoSIT, veraPDF and rendered OCR; V0.5 local engine and handler. DB/auth/storage are mocks.
// Mandatory explicit paths; do not silently skip anything or use a simulated pass.
const required=k=>{const s=process.env[k];assert.ok(s,'Missing '+k);return resolve(s)}
const engineRoot=required('TEST_PETRAPLAN_ROOT'),resources=required('TEST_PETRAPLAN_RESOURCES'),python=required('TEST_PETRAPLAN_PYTHON')
const verapdfJar=required('TEST_PETRAPLAN_VERAPDF_JAR'),evidenceRoot=required('TEST_PETRAPLAN_EVIDENCE_OUT')
after(disposePki)
await mkdir(evidenceRoot,{mode:0o700}) // fresh output directory only
const fixture=async name=>readFile(fileURLToPath(new URL('../fixtures/'+name,import.meta.url)))
const frozenReference=JSON.parse(await fixture('reference.json'))
const {actorId,clientId}=frozenReference.scope
validateReference(frozenReference,frozenReference.scope)
const json=(p,d)=>writeFile(p,JSON.stringify(d,null,2)+'\n',{flag:'wx',mode:0o600})
const record=(p,d)=>writeFile(p,d,{flag:'wx',mode:0o600})
const ref=c=>({proofId:c.proofId,inputSha256:c.review.inputSha256,reportSha256:c.review.reportSha256,proofEventHash:c.proofEventHash})
const affirmative={approved:true,businessConfirmed:true,visualConfirmed:false}
function status(r,n,code) {
  assert.equal(r.http,n,JSON.stringify(r))
  if(code)assert.equal(r.code,code,JSON.stringify(r))
}
const checkExpected=(c,technical,business,effective)=>{
  status(c,200)
  assert.equal(c.review.technicalAccepted,technical,JSON.stringify(c.review))
  assert.equal(c.review.resourceVerification,true)
  assert.equal(c.business.status,business,JSON.stringify(c.business))
  assert.equal(c.effectiveStatus,effective)
}
async function harness(t,label,{pdfaJar=verapdfJar,originOptions={},legacy=false}={}) {
  const temp=await mkdtemp(join(tmpdir(),'mila-real-e2e-'))
  const ledgerRoot=join(temp,'ledger'),contextRoot=join(temp,'context')
  const out=join(evidenceRoot,label)
  await Promise.all([mkdir(ledgerRoot,{mode:0o700}),mkdir(contextRoot,{mode:0o700}),mkdir(out,{mode:0o700})])
  t.after(()=>rm(temp,{recursive:true,force:true}))
  const keyHex=randomBytes(32).toString('hex'),ctxKey=randomBytes(32).toString('hex')
  let strict=!legacy
  const ledger=()=>makeProofLedger({root:ledgerRoot,keyHex,requireBusiness:true,requireOrigin:strict})
  const business=()=>makeBusinessStore({root:contextRoot,keyHex:ctxKey})
  const trust=await setupOrigin(temp,originOptions)
  const reference=structuredClone(frozenReference)
  let version=await business().provision(reference,{expectedReferenceSha256:null})
  const rows={clients:[{id:clientId,user_id:actorId}],mila_intake_cases:[],documents:[],
    mila_memory_entities:[{id:'test-contact',user_id:actorId,client_id:clientId,entity_type:'contact',name:reference.suppliers[0].name,active:true},
      {id:'test-project',user_id:actorId,client_id:clientId,entity_type:'project',name:reference.orders[0].projectName,active:true}]}
  const objects=new Map(),calls=[],results=[],scopes=[]
  const client={from(table){assert.ok(Object.hasOwn(rows,table));return {select(){const filters={};const q={eq(k,v){filters[k]=v;return q},async maybeSingle(){calls.push({table,filters});return {error:null,data:rows[table].find(r=>Object.entries(filters).every(([k,v])=>r[k]===v))??null}}};return q}}}}
  let actor=actorId
  let engineRuns=0
  const makeHandler=()=>makePetraPlanReviewHandler({enabled:()=>true,authenticate:async()=>({client,user:{id:actor},error:null}),ledger,business,...(strict?{origin:trust.createStore,requireOrigin:true}:{}),
    downloadObject:async path=>objects.get(path)??null,
    inspect:async bytes=>{engineRuns++;return inspectLocalInvoice(bytes,{engineRoot,resources,python,verapdfJar:pdfaJar,workerGuard:guard,requireWorkerGuard:true,captureEvidence:true})}})
  let post=makeHandler()
  const h={out,rows,results,reference,scopes,trust,
    activateStrict(){strict=true;post=makeHandler()},
    async sign(sc,bytes,opts){await trust.put({actorId,...sc},await makeSigned(bytes,opts))},
    async removeSignature(sc){await trust.remove({actorId,...sc})},
    add(name,bytes){const i=scopes.length+1,sc={clientId,caseId:'case-'+i,documentId:'doc-'+i}
      const path=actorId+'/'+clientId+'/12345678-1234-1234-1234-123456789abc-'+sc.documentId+(name.endsWith('.pdf')?'.pdf':'.xml')
      rows.mila_intake_cases.push({id:sc.caseId,user_id:actorId,client_id:clientId})
      rows.documents.push({id:sc.documentId,user_id:actorId,client_id:clientId,case_id:sc.caseId,assignment_revision:'1',file_name:name,file_url:path})
      objects.set(path,new Blob([bytes]));scopes.push(sc);return sc},
    change(sc,bytes){objects.set(rows.documents.find(x=>x.id===sc.documentId).file_url,new Blob([bytes]))},
    setActor(a){actor=a},
    async call(action,sc,extra={}){const res=await post(new Request('http://localhost/api/mila/petraplan/review',{method:'POST',
      body:JSON.stringify({action,...sc,...extra}),headers:{'content-type':'application/json',authorization:'Bearer synthetic-only'}}))
      const r={http:res.status,...await res.json()};assert.equal(r.releaseAllowed,false);assert.equal(r.handoffReady,false);assert.equal(r.execution,'not_executed')
      const entry={action,scope:sc,result:{...r}}
      // Exact packets and reports are copied separately; API summary remains compact.
      for(const field of ['packetText','reportText'])if(Object.hasOwn(entry.result,field))delete entry.result[field]
      results.push(entry);return r},
    check(sc){return h.call('check',sc)},
    approve(sc,c,visual=true){return h.call('approve',sc,{...ref(c),...affirmative,visualConfirmed:visual})},
    prepare(sc,c,a){return h.call('prepare',sc,{...ref(c),approvalId:a.approvalId})},
    package(sc,c,a,p){return h.call('package',sc,{...ref(c),approvalId:a.approvalId,packetId:p.packetId,packetSha256:p.packetSha256})},
    async update(){const next=structuredClone(reference);next.revision++;next.orders[0].status='closed';version=await business().provision(next,{expectedReferenceSha256:version.referenceSha256});return version},
    // Archive exact original/KoSIT/report/business evidence + decoded hash chain, never secrets.
    async finish(expectedRuns){
      assert.equal(engineRuns,expectedRuns)
      assert.ok(calls.every(c=>c.filters.user_id&&c.filters.id))
      await json(join(out,'actions.json'),{label,engineRuns,results})
      await json(join(out,'mock-query-filters.json'),calls)
      for(const sc of scopes){
        const d=join(ledgerRoot,sha256(Buffer.from(JSON.stringify({actorId,...sc}))))
        const env=JSON.parse(await readFile(join(d,'journal.json'),'utf8'))
        const state=JSON.parse(Buffer.from(env.payload,'base64'))
        let prev=null
        const local=join(out,sc.caseId);await mkdir(local)
        for(const [i,event] of state.events.entries()){
          const {eventHash,...body}=event;assert.equal(body.seq,i+1);assert.equal(body.prev,prev);assert.equal(eventHash,sha256(Buffer.from(JSON.stringify(body))));prev=eventHash
          if(event.type==='CHECK_RECORDED'){
            const {proofId,review,business,origin}=event.data
            const proofDir=join(d,proofId),dest=join(local,proofId);await mkdir(dest)
            for(const [f,digest] of [['original.bin',review.inputSha256],['report.json',review.reportSha256],['kosit.xml',review.kositReportSha256],['business-evidence.json',business.evidenceSha256],['origin-evidence.json',origin?.evidenceSha256]]){
              if(!digest)continue
              const bytes=await readFile(join(proofDir,f));assert.equal(sha256(bytes),digest);await record(join(dest,f),bytes)
            }
            if(review.pdfaReportSha256){
              const data=JSON.parse(await readFile(join(proofDir,'report.json'),'utf8'))
              const raw=Buffer.from(data.pdfaEvidence.reportBase64,'base64')
              assert.equal(sha256(raw),review.pdfaReportSha256)
              await record(join(dest,'verapdf-original.xml'),raw)
            }
          }
          if(event.type==='HANDOFF_PREPARED'){
            const {proofId,packetId,packetSha256}=event.data
            const raw=await readFile(join(d,proofId,'handoff-'+packetId+'.json'));assert.equal(sha256(raw),packetSha256)
            await record(join(local,proofId,'handoff.json'),raw)
          }
        }
        // Re-opening the real ledger verifies its HMAC in the running process.
        await ledger().transact({actorId,...sc},async tx=>assert.equal(tx.current().eventHash,prev))
        await json(join(local,'journal-decoded.json'),state)
      }
    },
  };return h
}

async function goodInput(h,name,signature=true,opts={}){
  const b=await fixture(name),sc=h.add(name,b)
  if(signature)await h.sign(sc,b,opts)
  const c=await h.check(sc);status(c,200)
  assert.equal(c.review.technicalAccepted,true);assert.equal(c.review.status,'READY_FOR_REVIEW')
  assert.equal(c.business.status,'MATCHED')
  return {b,sc,c}
}
async function complete(h,sc,c,pdf){
  assert.equal(c.origin.status,'MATCHED');assert.equal(c.effectiveStatus,'READY_FOR_REVIEW')
  if(pdf)status(await h.approve(sc,c,false),400,'CONFIRMATION_REQUIRED')
  const a=await h.approve(sc,c,pdf);status(a,200)
  const p=await h.prepare(sc,c,a);status(p,200)
  const k=await h.package(sc,c,a,p);status(k,200)
  const pack=JSON.parse(k.packetText);assert.deepEqual(pack.origin,c.origin);assert.equal(pack.releaseAllowed,false)
  assert.equal(pack.origin.inputSha256,c.review.inputSha256)
  assert.equal(sha256(Buffer.from(pack.originalBase64,'base64')),c.review.inputSha256)
  return {a,p}
}
for(const name of ['valid-xrechnung.pdf','synthetic-cii.xml']){
  test('Full guarded real validators, business, CMS, explicit approval and neutral package: '+name,async t=>{
    const h=await harness(t,'positive-'+name.replace('.','-')), {sc,c}=await goodInput(h,name)
    assert.equal(c.origin.signerSha256,h.trust.policy.suppliers[0].certificateSha256)
    await complete(h,sc,c,name.endsWith('.pdf'));await h.finish(1)
  })
}
for(const [label,opts,signer,sign,code] of [
  ['unsigned',{},'supplier',false,'ORIGIN_SIGNATURE_MISSING'],
  ['wrong-signer',{},'other',true,'ORIGIN_SIGNER_NOT_PINNED'],
  ['revoked-pinned',{signer:'revoked'},'revoked',true,'ORIGIN_REVOCATION_OR_CHAIN_CHECK_FAILED'],
]){
  test('Technically and commercially valid XML stopped by origin: '+label,async t=>{
    const h=await harness(t,'stop-'+label,{originOptions:opts}),{sc,c}=await goodInput(h,'synthetic-cii.xml',sign,{signer})
    assert.equal(c.effectiveStatus,'BLOCKED');assert.deepEqual(c.origin.codes,[code])
    status(await h.approve(sc,c,false),409,'ORIGIN_BLOCKED');await h.finish(1)
  })
}
test('signature removed after approval; no packet even after restoring same bytes',async t=>{
  const h=await harness(t,'stop-removed-sidecar'),{b,sc,c}=await goodInput(h,'synthetic-cii.xml')
  const a=await h.approve(sc,c,false);status(a,200)
  await h.removeSignature(sc);status(await h.prepare(sc,c,a),409,'ORIGIN_CONTEXT_CHANGED')
  await h.sign(sc,b);status(await h.prepare(sc,c,a),409,'NO_CURRENT_PROOF');await h.finish(1)
})
test('new separately pinned trust revision invalidates approved old proof',async t=>{
  const h=await harness(t,'stop-trust-update'),{sc,c}=await goodInput(h,'synthetic-cii.xml')
  const a=await h.approve(sc,c,false);status(a,200)
  await h.trust.refresh({...h.trust.policy,revision:2})
  status(await h.prepare(sc,c,a),409,'ORIGIN_CONTEXT_CHANGED');await h.finish(1)
})
test('legacy V0.5 approved evidence without origin cannot proceed in strict V0.6',async t=>{
  const h=await harness(t,'stop-legacy-proof',{legacy:true}),{sc,c}=await goodInput(h,'synthetic-cii.xml')
  assert.equal(c.effectiveStatus,'READY_FOR_REVIEW');assert.equal(c.origin,undefined)
  const a=await h.approve(sc,c,false);status(a,200)
  h.activateStrict()
  status(await h.prepare(sc,c,a),409,'ORIGIN_PROOF_REQUIRED');await h.finish(1)
})
test('valid signature cannot fix manipulated visible amount; origin skipped for blocked business',async t=>{
  const h=await harness(t,'stop-signed-contradiction'),name='visible-amount-conflict.pdf',b=await fixture(name),sc=h.add(name,b)
  await h.sign(sc,b)
  const c=await h.check(sc);status(c,200);assert.equal(c.review.technicalAccepted,true)
  assert.equal(c.effectiveStatus,'BLOCKED');assert.ok(c.review.blockerCodes.includes('PDF_XML_PAYABLE_DIFFERENT'))
  assert.deepEqual(c.origin.codes,['ORIGIN_BUSINESS_NOT_MATCHED'])
  status(await h.approve(sc,c,true),409,'BUSINESS_BLOCKED');await h.finish(1)
})
