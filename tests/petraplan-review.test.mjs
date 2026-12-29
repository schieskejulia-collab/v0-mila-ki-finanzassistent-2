import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtemp, rm, readFile, writeFile, readdir, chmod, unlink, symlink, stat } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { randomBytes } from 'node:crypto'
import { makePetraPlanReviewHandler, isLocalReviewEnabled, legacyRoutePaused } from '../lib/mila-core/petraplan-review.mjs'
import { isLegacyPreviewEnabled } from '../lib/mila-core/petraplan-flags.mjs'
import { makeProofLedger } from '../lib/mila-core/petraplan-proof-ledger.mjs'
import { sha256, inspectLocalInvoice } from '../lib/mila-core/petraplan-local-runner.mjs'

const actor='user-1', args={clientId:'client-1',caseId:'case-1',documentId:'doc-1'}
const fileUrl=actor+'/'+args.clientId+'/12345678-1234-1234-1234-123456789abc-sample.xml'
const bytes=Buffer.from('<Invoice>SYNTHETIC TEST ONLY</Invoice>')
const H='a'.repeat(64)
const scopeDir=root=>join(root,sha256(Buffer.from(JSON.stringify({actorId:actor,...args}))))
const ref=check=>({proofId:check.proofId,inputSha256:check.review.inputSha256,reportSha256:check.review.reportSha256,proofEventHash:check.proofEventHash})
const affirmative={approved:true,businessConfirmed:true,visualConfirmed:false}

// This fixture exercises the positive control flow only. It is not a real KoSIT report.
function syntheticPositive(original) {
  const inputSha256=sha256(original), pdf=original.subarray(0,5).toString()==='%PDF-'
  const xmlHash=pdf?H:inputSha256
  const kositBytes=Buffer.from('<simulation>NOT KOSIT</simulation>')
  const kositReportSha256=sha256(kositBytes)
  const fakePdfa=Buffer.from('<simulation>NOT VERAPDF</simulation>')
  const report={version:'local-pilot-v1.2 / e9c10290 + local review',inputSha256,
    pdfEvidence:pdf?{pdfSha256:inputSha256,xmlSha256:xmlHash,attachmentName:'xrechnung.xml',status:'NEEDS_VISUAL_CONFIRMATION'}:null,
    ...(pdf?{
      hybridEvidence:{policy:'MILA-PP-HYBRID-PILOT-1',pdfSha256:inputSha256,xmlSha256:xmlHash,attachmentName:'xrechnung.xml',profile:'XRECHNUNG',codes:[],status:'MATCHED'},
      pdfaEvidence:{validator:'veraPDF',version:'1.28.2',profile:'3b',pdfSha256:inputSha256,
        jarSha256:'442bf0d7f53f9ce30caa7b4d350ca9b0d86084b8cafe60ed4e6d67778a597c22',
        reportSha256:sha256(fakePdfa),reportBase64:fakePdfa.toString('base64'),accepted:true,code:null}
    }:{}),
    manualVisualConfirmationRequired:pdf,
    projection:{syntax:pdf?'CII':'UBL',sourceSha256:xmlHash},resourceVerification:true,
    technicalEvidence:{accepted:true,invoiceSha256:xmlHash,reportSha256:kositReportSha256,validatorDecision:'accept',reportContract:{status:'MATCHED'},
      validatorJarSha256:H,scenariosSha256:H,ruleResourcesSha256:H},
    technicalDecision:{status:'READY_FOR_REVIEW',releaseAllowed:false,blockers:[]},
    localReview:{applicable:true,findings:[]},references:[],
    decision:{status:'READY_FOR_REVIEW',releaseAllowed:false,blockers:[]}}
  const reportBytes=Buffer.from(JSON.stringify(report))
  return {status:'READY_FOR_REVIEW',releaseAllowed:false,requiresApproval:true,inputSha256,reportSha256:sha256(reportBytes),
    kositReportSha256,blockerCodes:[],evidence:{reportBytes,kositBytes,exitCode:0}}
}
function syntheticBlocked(original) {
  const inputSha256=sha256(original)
  const reportBytes=Buffer.from(JSON.stringify({version:'local-pilot-v1.2 / e9c10290 + local review',inputSha256,
    decision:{status:'BLOCKED',releaseAllowed:false,blockers:['KOSIT_UNAVAILABLE_OR_FAILED: TEST']}}))
  return {status:'BLOCKED',releaseAllowed:false,requiresApproval:true,inputSha256,reportSha256:sha256(reportBytes),
    kositReportSha256:null,blockerCodes:['KOSIT_UNAVAILABLE_OR_FAILED'],evidence:{reportBytes,kositBytes:null,exitCode:1}}
}
async function harness(t) {
  const root=await mkdtemp(join(tmpdir(),'mila-ledger-test-'))
  t.after(()=>rm(root,{recursive:true,force:true}))
  const keyHex=randomBytes(32).toString('hex')
  const h={root,keyHex,enabled:true,actor,auth:true,blob:new Blob([bytes]),inspect:syntheticPositive,calls:[],
    rows:{clients:[{id:args.clientId,user_id:actor}],mila_intake_cases:[{id:args.caseId,user_id:actor,client_id:args.clientId}],
      documents:[{id:args.documentId,user_id:actor,client_id:args.clientId,case_id:args.caseId,file_url:fileUrl,assignment_revision:'1',file_name:'sample.xml'}]}}
  const client={from(table){return{select(){const filters={};const q={eq(k,v){filters[k]=v;return q},async maybeSingle(){
    h.calls.push({table,filters});return{error:null,data:h.rows[table]?.find(r=>Object.entries(filters).every(([k,v])=>r[k]===v))??null}
  }};return q}}}}
  h.handler=()=>makePetraPlanReviewHandler({technicalOnly:true,enabled:()=>h.enabled,authenticate:async()=>({client,user:h.auth?{id:h.actor}:null,error:h.auth?null:'invalid'}),
    downloadObject:async path=>{h.calls.push({download:path});return h.blob},inspect:async b=>{h.calls.push('inspect');return h.inspect(b)},
    ledger:()=>makeProofLedger({root:h.root,keyHex:h.keyHex})})
  h.call=async(action,extra={},handler=h.handler())=>{
    const r=await handler(new Request('http://localhost/api/mila/petraplan/review',{method:'POST',
      headers:{authorization:'Bearer test-token','content-type':'application/json'},body:JSON.stringify({action,...args,...extra})}))
    const j=await r.json()
    assert.match(r.headers.get('cache-control'),/no-store/)
    assert.equal(j.releaseAllowed,false);assert.equal(j.handoffReady,false);assert.equal(j.execution,'not_executed')
    return {status:r.status,...j}
  }
  h.check=async()=>{const r=await h.call('check');assert.equal(r.status,200,JSON.stringify(r));return r}
  h.approve=async(c,extra={})=>h.call('approve',{...ref(c),...affirmative,...extra})
  h.prepare=async(c,a,extra={})=>h.call('prepare',{...ref(c),approvalId:a.approvalId,...extra})
  h.package=async(c,a,p,extra={})=>h.call('package',{...ref(c),approvalId:a.approvalId,packetId:p.packetId,packetSha256:p.packetSha256,...extra})
  return h
}
const expectCode=(r,status,code)=>{assert.equal(r.status,status,JSON.stringify(r));assert.equal(r.code,code)}
async function journal(h) {
  const envelope=JSON.parse(await readFile(join(scopeDir(h.root),'journal.json'),'utf8'))
  return JSON.parse(Buffer.from(envelope.payload,'base64').toString('utf8'))
}

test('actual opt-in prevents Vercel/production; both legacy routes use the local guard',()=>{
  const enabled={NODE_ENV:'development',MILA_PETRAPLAN_LOCAL_PREVIEW:'1',MILA_PETRAPLAN_LOCAL_REVIEW:'1'}
  assert.equal(isLocalReviewEnabled(enabled),true);assert.equal(legacyRoutePaused(enabled),true);assert.equal(isLegacyPreviewEnabled(enabled),false)
  assert.equal(isLegacyPreviewEnabled({...enabled,MILA_PETRAPLAN_LOCAL_REVIEW:'0'}),true)
  for(const env of [{},{...enabled,NODE_ENV:'production'},{...enabled,VERCEL:'1'},{...enabled,MILA_PETRAPLAN_LOCAL_REVIEW:'0'}]){
    assert.equal(isLocalReviewEnabled(env),false);assert.equal(legacyRoutePaused(env),false)
  }
})
test('disabled and unauthenticated requests create no ledger',async t=>{
  const h=await harness(t);h.enabled=false;expectCode(await h.call('check'),503,'LOCAL_REVIEW_DISABLED')
  h.enabled=true;h.auth=false;expectCode(await h.call('check'),401,'AUTH_REQUIRED')
  assert.deepEqual(await readdir(h.root),[]);assert.deepEqual(h.calls,[])
})
test('untrusted identity, filename, proof or approval cannot be posted in check',async t=>{
  const h=await harness(t)
  for(const extra of [{actorId:actor},{fileUrl},{reportText:'foo'},{approved:true}]){
    expectCode(await h.call('check',extra),400,'INVALID_REQUEST')
  }
  assert.deepEqual(await readdir(h.root),[])
})
test('foreign case/client/document cannot trigger storage or proof creation',async t=>{
  const h=await harness(t)
  for(const extra of [{clientId:'other'},{caseId:'other'},{documentId:'other'}]){
    expectCode(await h.call('check',extra),404,'DOCUMENT_NOT_IN_SCOPE')
  }
  assert.deepEqual(await readdir(h.root),[]);assert.ok(!h.calls.some(x=>x.download||x==='inspect'))
})
test('synthetic full chain survives a fresh handler and ledger instance; exact files and package hash',async t=>{
  const h=await harness(t),c=await h.check()
  assert.equal(c.review.status,'READY_FOR_REVIEW');assert.equal(c.approvalGranted,false);assert.equal(c.auditPersisted,true)
  const v=await h.call('view',ref(c));assert.equal(v.status,200);assert.equal(sha256(Buffer.from(v.reportText)),c.review.reportSha256)
  expectCode(await h.prepare(c,{approvalId:'12345678-1234-1234-1234-123456789abc'}),409,'APPROVAL_REQUIRED')
  const a=await h.approve(c);assert.equal(a.status,200);assert.equal(a.approvedBy,actor);assert.equal(a.proofEventHash,c.proofEventHash)
  const p=await h.prepare(c,a);assert.equal(p.status,200);assert.equal(p.localHandoffPrepared,true)
  const proofDir=join(scopeDir(h.root),c.proofId)
  assert.deepEqual(await readFile(join(proofDir,'original.bin')),bytes)
  assert.equal(sha256(await readFile(join(proofDir,'report.json'))),c.review.reportSha256)
  assert.equal(sha256(await readFile(join(proofDir,'kosit.xml'))),c.review.kositReportSha256)
  const packet=await readFile(join(proofDir,'handoff-'+p.packetId+'.json'))
  assert.equal(sha256(packet),p.packetSha256)
  const parsed=JSON.parse(packet)
  assert.deepEqual(Buffer.from(parsed.originalBase64,'base64'),bytes)
  assert.equal(parsed.releaseAllowed,false);assert.equal(parsed.execution,'not_executed');assert.equal(parsed.approvalId,a.approvalId)
  assert.deepEqual((await journal(h)).events.map(e=>e.type),['CHECK_STARTED','CHECK_RECORDED','APPROVED','HANDOFF_PREPARED'])
  expectCode(await h.prepare(c,a),409,'HANDOFF_ALREADY_PREPARED')
  const received=await h.package(c,a,p);assert.equal(received.status,200);assert.equal(received.packetText,packet.toString('utf8'))
  assert.equal((await stat(join(proofDir,'original.bin'))).mode&0o777,0o600)
})
test('prepared packet cannot be retrieved after subsequent original change, even if restored',async t=>{
  const h=await harness(t),c=await h.check(),a=await h.approve(c),p=await h.prepare(c,a)
  h.blob=new Blob([Buffer.from('<changed after preparation/>')])
  expectCode(await h.package(c,a,p),409,'ORIGINAL_CHANGED')
  h.blob=new Blob([bytes]);expectCode(await h.package(c,a,p),409,'PACKAGE_NOT_PREPARED')
})
test('tampering with a prepared package fails the hash-bound download',async t=>{
  const h=await harness(t),c=await h.check(),a=await h.approve(c),p=await h.prepare(c,a)
  expectCode(await h.package(c,a,p,{packetSha256:H}),409,'STALE_PACKAGE')
  await writeFile(join(scopeDir(h.root),c.proofId,'handoff-'+p.packetId+'.json'),'{"changed":true}')
  expectCode(await h.package(c,a,p),503,'PACKAGE_TAMPERED')
  assert.equal((await journal(h)).events.at(-1).type,'INVALIDATED')
})
test('blocked report is preserved but cannot be approved or prepared',async t=>{
  const h=await harness(t);h.inspect=syntheticBlocked
  const c=await h.check();assert.equal(c.review.status,'BLOCKED')
  assert.ok(c.review.reportSha256);assert.equal(c.review.kositReportSha256,null)
  expectCode(await h.approve(c),409,'CHECK_BLOCKED')
  expectCode(await h.prepare(c,{approvalId:'12345678-1234-1234-1234-123456789abc'}),409,'APPROVAL_REQUIRED')
})
test('PDF requires explicit visual confirmation; no fabricated human identity field',async t=>{
  const h=await harness(t);h.blob=new Blob([Buffer.from('%PDF-TEST ONLY')])
  h.rows.documents[0].file_name='sample.pdf';h.rows.documents[0].file_url=fileUrl.replace(/xml$/,'pdf')
  const c=await h.check();assert.equal(c.review.pdf,true)
  expectCode(await h.approve(c),400,'CONFIRMATION_REQUIRED')
  expectCode(await h.approve(c,{visualConfirmed:true,approvedBy:'other'}),400,'INVALID_REQUEST')
  assert.equal((await h.approve(c,{visualConfirmed:true})).status,200)
})
test('proof reference must match the exact report, input, event and proof id',async t=>{
  const h=await harness(t),c=await h.check()
  for(const extra of [{inputSha256:H},{reportSha256:H},{proofEventHash:H},{proofId:'12345678-1234-1234-1234-123456789abc'}]){
    expectCode(await h.approve(c,extra),409,'STALE_PROOF')
  }
  assert.equal((await h.approve(c)).status,200)
})
test('approval needs explicit decision and business-context confirmation',async t=>{
  const h=await harness(t),c=await h.check()
  for(const extra of [{approved:false},{businessConfirmed:false},{visualConfirmed:'yes'}]){
    expectCode(await h.approve(c,extra),400,'INVALID_REQUEST')
  }
})
test('same-path content change before approval is permanently invalidated even if bytes are restored',async t=>{
  const h=await harness(t),c=await h.check();h.blob=new Blob([Buffer.from('<changed/>')])
  expectCode(await h.approve(c),409,'ORIGINAL_CHANGED')
  h.blob=new Blob([bytes]);expectCode(await h.approve(c),409,'NO_CURRENT_PROOF')
  assert.equal((await journal(h)).events.at(-1).type,'INVALIDATED')
})
test('same-path content change after approval blocks neutral package',async t=>{
  const h=await harness(t),c=await h.check(),a=await h.approve(c)
  h.blob=new Blob([Buffer.from('<changed/>')])
  expectCode(await h.prepare(c,a),409,'ORIGINAL_CHANGED')
  assert.equal((await readdir(join(scopeDir(h.root),c.proofId))).some(f=>f.startsWith('handoff-')),false)
})
test('different storage path after approval invalidates proof even when bytes match',async t=>{
  const h=await harness(t),c=await h.check(),a=await h.approve(c)
  h.rows.documents[0].file_url=fileUrl.replace('sample.xml','other.xml')
  expectCode(await h.prepare(c,a),409,'SCOPE_CHANGED')
})
test('same-path change during engine execution never records an approvable check',async t=>{
  const h=await harness(t)
  h.inspect=original=>{h.blob=new Blob([Buffer.from('<changed/>')]);return syntheticPositive(original)}
  expectCode(await h.call('check'),409,'ORIGINAL_CHANGED')
  assert.equal((await journal(h)).events.at(-1).type,'CHECK_FAILED')
})
test('case reassignment after approval invalidates the proof',async t=>{
  const h=await harness(t),c=await h.check(),a=await h.approve(c)
  h.rows.documents[0].case_id='other';h.rows.documents[0].assignment_revision='2'
  expectCode(await h.prepare(c,a),404,'DOCUMENT_NOT_IN_SCOPE')
  h.rows.documents[0].case_id=args.caseId;h.rows.documents[0].assignment_revision='3';expectCode(await h.prepare(c,a),409,'SCOPE_CHANGED');expectCode(await h.prepare(c,a),409,'NO_CURRENT_PROOF')
})
test('different logged-in owner cannot use another owner proof',async t=>{
  const h=await harness(t),c=await h.check()
  h.actor='foreign';expectCode(await h.approve(c),404,'DOCUMENT_NOT_IN_SCOPE')
  assert.equal((await readdir(h.root)).length,1)
  assert.equal((await journal(h)).events.at(-1).type,'CHECK_RECORDED')
})
test('recheck of identical bytes supersedes approval; old reference cannot export',async t=>{
  const h=await harness(t),c=await h.check(),a=await h.approve(c),next=await h.check()
  assert.notEqual(c.proofId,next.proofId);expectCode(await h.prepare(c,a),409,'STALE_PROOF')
})
test('failed new run supersedes approval even if older bytes remain available',async t=>{
  const h=await harness(t),c=await h.check(),a=await h.approve(c)
  h.inspect=()=>{throw Error('engine down')}
  expectCode(await h.call('check'),503,'REVIEW_FAILED');expectCode(await h.prepare(c,a),409,'NO_CURRENT_PROOF')
})
test('positive report without raw evidence fails closed',async t=>{
  const h=await harness(t);h.inspect=original=>{const r=syntheticPositive(original);delete r.evidence;return r}
  expectCode(await h.call('check'),503,'PROOF_MISSING');assert.equal((await journal(h)).events.at(-1).type,'CHECK_FAILED')
})
test('modified archived original blocks approval',async t=>{
  const h=await harness(t),c=await h.check()
  await writeFile(join(scopeDir(h.root),c.proofId,'original.bin'),'<modified/>')
  const a=await h.approve(c);expectCode(a,503,'PROOF_TAMPERED')
  await writeFile(join(scopeDir(h.root),c.proofId,'original.bin'),bytes)
  expectCode(await h.approve(c),409,'NO_CURRENT_PROOF')
})
test('modified archived JSON report blocks approval',async t=>{
  const h=await harness(t),c=await h.check()
  await writeFile(join(scopeDir(h.root),c.proofId,'report.json'),'{}')
  const a=await h.approve(c);assert.equal(a.status,503);assert.equal(a.success,false)
})
test('modified archived KoSIT evidence blocks preparation',async t=>{
  const h=await harness(t),c=await h.check(),a=await h.approve(c)
  await writeFile(join(scopeDir(h.root),c.proofId,'kosit.xml'),'<modified/>')
  const p=await h.prepare(c,a);assert.equal(p.status,503);assert.equal(p.success,false)
})
test('journal alteration without secret detected',async t=>{
  const h=await harness(t),c=await h.check()
  const p=join(scopeDir(h.root),'journal.json')
  const env=JSON.parse(await readFile(p,'utf8'));const value=JSON.parse(Buffer.from(env.payload,'base64'))
  value.events[1].data.review.status='BLOCKED';env.payload=Buffer.from(JSON.stringify(value)).toString('base64')
  await writeFile(p,JSON.stringify(env))
  expectCode(await h.approve(c),503,'LEDGER_TAMPERED')
})
test('wrong HMAC key refuses existing ledger',async t=>{
  const h=await harness(t),c=await h.check();h.keyHex=randomBytes(32).toString('hex')
  expectCode(await h.approve(c),503,'LEDGER_TAMPERED')
})
test('deleted journal with remaining evidence blocks new check',async t=>{
  const h=await harness(t);await h.check();await unlink(join(scopeDir(h.root),'journal.json'))
  expectCode(await h.call('check'),503,'LEDGER_MISSING')
})
test('insecure root permissions, invalid config and symlink evidence fail closed',async t=>{
  const h=await harness(t);await chmod(h.root,0o755)
  expectCode(await h.call('check'),503,'LEDGER_NOT_PRIVATE');await chmod(h.root,0o700)
  const key=h.keyHex;h.keyHex='bad';expectCode(await h.call('check'),503,'LEDGER_NOT_CONFIGURED');h.keyHex=key
  const c=await h.check(),f=join(scopeDir(h.root),c.proofId,'report.json')
  await unlink(f);await symlink('/dev/null',f);assert.equal((await h.approve(c)).status,503)
})
test('parallel independent handler instances cannot race the same scope lock',async t=>{
  const h=await harness(t)
  let started,finish;const s=new Promise(r=>started=r),f=new Promise(r=>finish=r)
  h.inspect=async b=>{started();await f;return syntheticPositive(b)}
  const first=h.call('check');await s
  expectCode(await h.call('check'),429,'LEDGER_BUSY');finish();assert.equal((await first).status,200)
})
test('real Python negative: actual malformed XML is stored intact, cannot be approved', {skip:!process.env.TEST_PETRAPLAN_ROOT||!process.env.TEST_PETRAPLAN_PYTHON},async t=>{
  const h=await harness(t),resourceDir=await mkdtemp(join(tmpdir(),'mila-missing-rules-'))
  t.after(()=>rm(resourceDir,{recursive:true,force:true}))
  h.blob=new Blob([Buffer.from('<broken')])
  h.inspect=b=>inspectLocalInvoice(b,{engineRoot:resolve(process.env.TEST_PETRAPLAN_ROOT),resources:resourceDir,
    python:process.env.TEST_PETRAPLAN_PYTHON,captureEvidence:true})
  const c=await h.check()
  assert.equal(c.review.status,'BLOCKED');assert.ok(c.review.reportSha256)
  assert.ok(c.review.blockerCodes.includes('INPUT_OR_OCR_ERROR'))
  assert.equal(sha256(await readFile(join(scopeDir(h.root),c.proofId,'report.json'))),c.review.reportSha256)
  expectCode(await h.approve(c),409,'CHECK_BLOCKED')
})

test('round trip without intermediate request invalidates approval',async t=>{const h=await harness(t),c=await h.check(),a=await h.approve(c);h.rows.documents[0].case_id='other';h.rows.documents[0].assignment_revision='2';h.rows.documents[0].case_id=args.caseId;h.rows.documents[0].assignment_revision='3';expectCode(await h.prepare(c,a),409,'SCOPE_CHANGED')})
test('missing revision blocks new check',async t=>{const h=await harness(t);delete h.rows.documents[0].assignment_revision;expectCode(await h.call('check'),503,'ASSIGNMENT_REVISION_REQUIRED')})

test('pilot resume retrieves exact sealed status after reload without another event or raw package',async t=>{
  const h=await harness(t)
  expectCode(await h.call('status'),409,'NO_CURRENT_PROOF')
  const c=await h.check()
  const s=await h.call('status')
  assert.equal(s.status,200);assert.equal(s.proofId,c.proofId);assert.equal(s.proofEventHash,c.proofEventHash)
  assert.equal(s.approvalGranted,false);assert.equal(s.historicalSnapshot,true)
  const a=await h.approve(c);assert.equal(a.status,200)
  const a2=await h.call('status');assert.equal(a2.approvalId,a.approvalId)
  const p=await h.prepare(c,a);assert.equal(p.status,200)
  const p2=await h.call('status')
  assert.equal(p2.status,200);assert.equal(p2.packetId,p.packetId);assert.equal(p2.packetSha256,p.packetSha256)
  assert.equal(p2.localHandoffPrepared,true);assert.ok(!('packetText' in p2));assert.equal((await journal(h)).events.length,4)
  assert.equal((await h.package(p2,p2,p2)).status,200)
  expectCode(await h.call('status',{clientId:'other'}),404,'DOCUMENT_NOT_IN_SCOPE')
  expectCode(await h.call('status',{approvalId:p2.approvalId}),400,'INVALID_REQUEST')
  h.blob=new Blob([Buffer.from('changed')])
  expectCode(await h.call('status'),409,'ORIGINAL_CHANGED');assert.equal((await journal(h)).events.length,4)
})
