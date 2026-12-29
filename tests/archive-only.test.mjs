import {makeArchiveStore} from '../lib/mila-core/petraplan-archive.mjs'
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
  const archiveRoot=await mkdtemp(join(tmpdir(),'mila-archive-'));t.after(()=>rm(archiveRoot,{recursive:true,force:true}));const archive=makeArchiveStore({root:archiveRoot,keyHex:randomBytes(32).toString('hex'),keyId:'test'});
  const h={archiveRoot,root,keyHex,enabled:true,actor,auth:true,blob:new Blob([bytes]),inspect:syntheticPositive,calls:[],
    rows:{clients:[{id:args.clientId,user_id:actor}],mila_intake_cases:[{id:args.caseId,user_id:actor,client_id:args.clientId}],
      documents:[{id:args.documentId,user_id:actor,client_id:args.clientId,case_id:args.caseId,file_url:fileUrl,assignment_revision:'1',file_name:'sample.xml'}]}}
  const client={from(table){return{select(){const filters={};const q={eq(k,v){filters[k]=v;return q},async maybeSingle(){
    h.calls.push({table,filters});return{error:null,data:h.rows[table]?.find(r=>Object.entries(filters).every(([k,v])=>r[k]===v))??null}
  }};return q}}}}
  h.handler=()=>makePetraPlanReviewHandler({technicalOnly:true,enabled:()=>h.enabled,authenticate:async()=>({client,user:h.auth?{id:h.actor}:null,error:h.auth?null:'invalid'}),
    downloadObject:async path=>{h.calls.push({download:path});return h.blob},inspect:async b=>{h.calls.push('inspect');return h.inspect(b)},
    ledger:()=>makeProofLedger({root:h.root,keyHex:h.keyHex,archive,requireArchive:true,archiveOnly:true})})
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

test('archive-only complete workflow without plaintext proof or packet directories',async t=>{const h=await harness(t);const c=await h.check();const a=await h.approve(c);assert.equal(a.status,200,JSON.stringify(a));const p=await h.prepare(c,a);assert.equal(p.status,200,JSON.stringify(p));const result=await h.package(c,a,p);assert.equal(result.status,200,JSON.stringify(result));assert.deepEqual(await readdir(scopeDir(h.root)),['journal.json'])})
test('missing encrypted proof blocks approval',async t=>{const h=await harness(t);const c=await h.check();const dir=join(h.archiveRoot,(await readdir(h.archiveRoot))[0]);await unlink(join(dir,(await readdir(dir))[0]));const a=await h.approve(c);assert.notEqual(a.status,200);assert.equal(a.code,'ARCHIVE_MISSING')})
test('archive-only requires configured archive',()=>assert.throws(()=>makeProofLedger({root:'/tmp/a',keyHex:H,archiveOnly:true}),{code:'ARCHIVE_STORE_NOT_CONFIGURED'}))
