import {test} from 'node:test'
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
import {normalizeGermanIban,validateReference} from '../lib/mila-core/petraplan-business-policy.mjs'

// Real KoSIT, veraPDF and rendered OCR; V0.5 local engine and handler. DB/auth/storage are mocks.
// Mandatory explicit paths; do not silently skip anything or use a simulated pass.
const required=k=>{const s=process.env[k];assert.ok(s,'Missing '+k);return resolve(s)}
const engineRoot=required('TEST_PETRAPLAN_ROOT'),resources=required('TEST_PETRAPLAN_RESOURCES'),python=required('TEST_PETRAPLAN_PYTHON')
const verapdfJar=required('TEST_PETRAPLAN_VERAPDF_JAR'),evidenceRoot=required('TEST_PETRAPLAN_EVIDENCE_OUT')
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
async function harness(t,label,{pdfaJar=verapdfJar}={}) {
  const temp=await mkdtemp(join(tmpdir(),'mila-real-e2e-'))
  const ledgerRoot=join(temp,'ledger'),contextRoot=join(temp,'context')
  const out=join(evidenceRoot,label)
  await Promise.all([mkdir(ledgerRoot,{mode:0o700}),mkdir(contextRoot,{mode:0o700}),mkdir(out,{mode:0o700})])
  t.after(()=>rm(temp,{recursive:true,force:true}))
  const keyHex=randomBytes(32).toString('hex'),ctxKey=randomBytes(32).toString('hex')
  const ledger=()=>makeProofLedger({root:ledgerRoot,keyHex,requireBusiness:true})
  const business=()=>makeBusinessStore({root:contextRoot,keyHex:ctxKey})
  const reference=structuredClone(frozenReference)
  let version=await business().provision(reference,{expectedReferenceSha256:null})
  const rows={clients:[{id:clientId,user_id:actorId}],mila_intake_cases:[],documents:[],
    mila_memory_entities:[{id:'test-contact',user_id:actorId,client_id:clientId,entity_type:'contact',name:reference.suppliers[0].name,active:true},
      {id:'test-project',user_id:actorId,client_id:clientId,entity_type:'project',name:reference.orders[0].projectName,active:true}]}
  const objects=new Map(),calls=[],results=[],scopes=[]
  const client={from(table){assert.ok(Object.hasOwn(rows,table));return {select(){const filters={};const q={eq(k,v){filters[k]=v;return q},async maybeSingle(){calls.push({table,filters});return {error:null,data:rows[table].find(r=>Object.entries(filters).every(([k,v])=>r[k]===v))??null}}};return q}}}}
  let actor=actorId
  let engineRuns=0
  const post=makePetraPlanReviewHandler({enabled:()=>true,authenticate:async()=>({client,user:{id:actor},error:null}),ledger,business,
    downloadObject:async path=>objects.get(path)??null,
    inspect:async bytes=>{engineRuns++;return inspectLocalInvoice(bytes,{engineRoot,resources,python,verapdfJar:pdfaJar,captureEvidence:true})}})
  const h={out,rows,results,reference,scopes,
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
            const {proofId,review,business}=event.data
            const proofDir=join(d,proofId),dest=join(local,proofId);await mkdir(dest)
            for(const [f,digest] of [['original.bin',review.inputSha256],['report.json',review.reportSha256],['kosit.xml',review.kositReportSha256],['business-evidence.json',business.evidenceSha256]]){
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
async function getReport(h,sc,c){
  const r=await h.call('view',sc,ref(c));status(r,200)
  const raw=Buffer.from(r.reportText);assert.equal(sha256(raw),c.review.reportSha256)
  const report=JSON.parse(raw.toString())
  if(report.pdfaEvidence?.reportSha256){
    assert.equal(sha256(Buffer.from(report.pdfaEvidence.reportBase64,'base64')),c.review.pdfaReportSha256)
    assert.equal(report.pdfaEvidence.pdfSha256,c.review.inputSha256)
  }
  if(report.pdfEvidence){assert.equal(report.pdfEvidence.pdfSha256,c.review.inputSha256);assert.equal(report.pdfEvidence.xmlSha256,report.projection.sourceSha256)}
  return report
}
async function fullChain(h,sc,b,profile){
  const c=await h.check(sc);checkExpected(c,true,'MATCHED','READY_FOR_REVIEW')
  const report=await getReport(h,sc,c)
  assert.equal(report.technicalEvidence.validatorDecision,'accept')
  assert.equal(report.pdfaEvidence.accepted,true)
  assert.equal(report.hybridEvidence.status,'MATCHED');assert.equal(report.hybridEvidence.profile,profile)
  assert.equal(report.pdfEvidence.status,'NEEDS_VISUAL_CONFIRMATION')
  assert.equal(report.pdfEvidence.candidates[0].amount,'119.00');assert.equal(report.pdfEvidence.candidates[0].currency,'EUR')
  assert.equal(report.pdfEvidence.ibanCandidates[0].iban,frozenReference.suppliers[0].accounts[0].iban)
  const before=await h.call('prepare',sc,{...ref(c),approvalId:'12345678-1234-1234-1234-123456789abc'});status(before,409,'APPROVAL_REQUIRED')
  status(await h.approve(sc,c,false),400,'CONFIRMATION_REQUIRED')
  const a=await h.approve(sc,c,true);status(a,200)
  const p=await h.prepare(sc,c,a);status(p,200)
  const k=await h.package(sc,c,a,p);status(k,200)
  const packet=JSON.parse(k.packetText);assert.equal(sha256(Buffer.from(k.packetText)),p.packetSha256)
  assert.deepEqual(Buffer.from(packet.originalBase64,'base64'),b)
  assert.equal(packet.review.pdfaReportSha256,c.review.pdfaReportSha256)
  assert.equal(packet.review.kositReportSha256,c.review.kositReportSha256)
  assert.equal(packet.business.xmlSha256,report.projection.sourceSha256)
  assert.equal(packet.releaseAllowed,false)
  return {c,a,p}
}
for(const [file,profile] of [['valid-xrechnung.pdf','XRECHNUNG'],['valid-facturx-en16931.pdf','EN 16931']]){
  test('Real PDF/A-3B + KoSIT + OCR + visual confirmation: '+profile,async t=>{
    const h=await harness(t,'positive-'+profile.replace(' ','-')),b=await fixture(file),sc=h.add(file,b)
    await fullChain(h,sc,b,profile);await h.finish(1)
  })
}
const negative=[
 ['visible-amount-conflict.pdf','PDF_XML_PAYABLE_DIFFERENT',true,true,'DIFFERENT'],
 ['ambiguous-amount.pdf','PDF_XML_PAYABLE_NOT_COMPARABLE',true,true,'NOT_COMPARABLE'],
 ['missing-amount.pdf','PDF_XML_PAYABLE_NOT_COMPARABLE',true,true,'NOT_COMPARABLE'],
 ['visible-bank-conflict.pdf','HYBRID_VISIBLE_IBAN_UNCLEAR_OR_DIFFERENT',true,true,'NEEDS_VISUAL_CONFIRMATION'],
 ['xml-bank-conflict.pdf','HYBRID_VISIBLE_IBAN_UNCLEAR_OR_DIFFERENT',true,true,'NEEDS_VISUAL_CONFIRMATION'],
 ['metadata-name-conflict.pdf','HYBRID_XMP_CONFLICT',true,true,'NEEDS_VISUAL_CONFIRMATION'],
 ['no-association.pdf','HYBRID_CONTAINER_UNSUPPORTED',true,false,'NEEDS_VISUAL_CONFIRMATION'],
 ['ordinary-pdf-with-xml.pdf','PDFA_NOT_COMPLIANT',true,false,'NEEDS_VISUAL_CONFIRMATION']
]
for(const [file,code,ko,pa,ocr] of negative){
  test('Real hybrid rejection: '+file,async t=>{
    const h=await harness(t,'stop-'+file.slice(0,-4)),b=await fixture(file),sc=h.add(file,b),c=await h.check(sc)
    checkExpected(c,ko,'BLOCKED','BLOCKED')
    assert.ok(c.review.blockerCodes.includes(code),JSON.stringify(c.review))
    const r=await getReport(h,sc,c)
    assert.equal(r.pdfaEvidence.accepted,pa,JSON.stringify(r.pdfaEvidence))
    assert.equal(r.pdfEvidence.status,ocr)
    status(await h.approve(sc,c,true),409,'BUSINESS_BLOCKED')
    await h.finish(1)
  })
}
test('Both representations match substituted IBAN, both validators accept, separate business reference stops',async t=>{
  const h=await harness(t,'stop-both-bank-conflict'),file='both-bank-conflict.pdf',b=await fixture(file),sc=h.add(file,b),c=await h.check(sc)
  checkExpected(c,true,'BLOCKED','BLOCKED');assert.equal(c.review.status,'READY_FOR_REVIEW')
  assert.deepEqual(c.business.codes,['IBAN_NOT_VERIFIED'])
  const r=await getReport(h,sc,c);assert.equal(r.pdfaEvidence.accepted,true);assert.equal(r.hybridEvidence.status,'MATCHED')
  status(await h.approve(sc,c,true),409,'BUSINESS_BLOCKED');await h.finish(1)
})
for(const file of ['duplicate-attachment.pdf','no-xml.pdf']){
  test('Missing or ambiguous XML stops before validators: '+file,async t=>{
    const h=await harness(t,'stop-'+file.slice(0,-4)),b=await fixture(file),sc=h.add(file,b),c=await h.check(sc)
    status(c,200);assert.equal(c.effectiveStatus,'BLOCKED');assert.ok(c.review.blockerCodes.includes('INPUT_OR_OCR_ERROR'))
    const report=await getReport(h,sc,c);assert.equal(report.technicalEvidence,null)
    status(await h.approve(sc,c,true),409,'BUSINESS_BLOCKED');await h.finish(1)
  })
}
test('No PDF/A validator configured: otherwise matching hybrid cannot proceed',async t=>{
  const h=await harness(t,'stop-missing-pdfa',{pdfaJar:null}),file='valid-xrechnung.pdf',b=await fixture(file),sc=h.add(file,b),c=await h.check(sc)
  checkExpected(c,true,'BLOCKED','BLOCKED');assert.ok(c.review.blockerCodes.includes('PDFA_VALIDATOR_NOT_CONFIGURED'))
  const r=await getReport(h,sc,c);assert.equal(r.hybridEvidence.status,'MATCHED');assert.equal(r.pdfaEvidence.accepted,false)
  status(await h.approve(sc,c,true),409,'BUSINESS_BLOCKED');await h.finish(1)
})
test('Same CII as standalone XML and as PDF, identical XML hash, only one package',async t=>{
  const h=await harness(t,'stop-pdf-xml-duplicate'),pdf=await fixture('valid-xrechnung.pdf'),xml=await fixture('synthetic-cii.xml'),s1=h.add('synthetic-cii.xml',xml),s2=h.add('valid-xrechnung.pdf',pdf)
  const c1=await h.check(s1),c2=await h.check(s2)
  checkExpected(c1,true,'MATCHED','READY_FOR_REVIEW');checkExpected(c2,true,'MATCHED','READY_FOR_REVIEW')
  assert.notEqual(c1.review.inputSha256,c2.review.inputSha256);assert.equal(c1.business.xmlSha256,c2.business.xmlSha256)
  const a1=await h.approve(s1,c1,false),a2=await h.approve(s2,c2,true);status(a1,200);status(a2,200)
  const p=await h.prepare(s1,c1,a1);status(p,200)
  status(await h.prepare(s2,c2,a2),409,'BUSINESS_CONTEXT_CHANGED');status(await h.package(s1,c1,a1,p),200)
  await h.finish(2)
})
test('Accepted PDF changed after visual test approval: old proof invalid even after restoration',async t=>{
  const h=await harness(t,'stop-pdf-after-approval'),file='valid-xrechnung.pdf',b=await fixture(file),sc=h.add(file,b)
  const c=await h.check(sc);checkExpected(c,true,'MATCHED','READY_FOR_REVIEW')
  const a=await h.approve(sc,c,true);status(a,200)
  h.change(sc,await fixture('visible-amount-conflict.pdf'))
  status(await h.prepare(sc,c,a),409,'ORIGINAL_CHANGED')
  h.change(sc,b);status(await h.prepare(sc,c,a),409,'NO_CURRENT_PROOF')
  await h.finish(1)
})
