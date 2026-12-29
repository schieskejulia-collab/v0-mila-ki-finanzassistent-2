import { test } from 'node:test'
import { execFileSync } from 'node:child_process'
import assert from 'node:assert/strict'
import { mkdtemp, writeFile, readFile, rm, readdir } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { isLocalPreviewEnabled, makePetraPlanPreviewHandler } from '../lib/mila-core/petraplan-preview.mjs'
import { inspectLocalInvoice, validateReport, sha256, MAX_INPUT_BYTES } from '../lib/mila-core/petraplan-local-runner.mjs'

const args = { clientId: 'client-1', caseId: 'case-1', documentId: 'doc-1' }
const actor = 'user-1'
const path = actor + '/' + args.clientId + '/12345678-1234-1234-1234-123456789abc-sample.xml'
const bytes = Buffer.from('<broken')
const hash = sha256(bytes)
const H = 'a'.repeat(64)
const request = (body = args) => new Request('http://localhost/api/mila/petraplan/preview', {
  method: 'POST', headers: { authorization: 'Bearer test-token', 'Content-Type': 'application/json' },
  body: JSON.stringify(body),
})

function harness({ records, enabled=true, auth=true, blob=new Blob([bytes]), result, inspect, lookupError=false } = {}) {
  const calls = []
  const rows = records ?? {
    clients: [{ id: args.clientId, user_id: actor }],
    mila_intake_cases: [{ id: args.caseId, user_id: actor, client_id: args.clientId }],
    documents: [{ id: args.documentId, user_id: actor, client_id: args.clientId, case_id: args.caseId, file_url: path, assignment_revision:'1',file_name: 'sample.xml' }],
  }
  const client = {
    from(table) {
      return {
        select(columns) {
          const filters = {}
          const query = {
            eq(key, value) { filters[key] = value; return query },
            async maybeSingle() {
              calls.push({ table, columns, filters })
              return { error: lookupError ? Error('db failure') : null, data: rows[table]?.find(r => Object.entries(filters).every(([k,v])=>r[k]===v)) ?? null }
            },
          }
          return query
        },
      }
    },
  }
  const blocked = { status:'BLOCKED', releaseAllowed:false, requiresApproval:true, inputSha256:hash,
    reportSha256:H, blockerCodes:['INPUT_OR_OCR_ERROR'], resourceVerification:false, technicalAccepted:false }
  const handler = makePetraPlanPreviewHandler({
    enabled: () => enabled,
    authenticate: async () => { calls.push('auth'); return { client, user: auth ? { id: actor } : null, error: auth ? null : 'invalid' } },
    downloadObject: async p => { calls.push({ storage: p }); return typeof blob==='function'?blob():blob },
    inspect: async b => { calls.push('inspect'); return inspect ? inspect(b,rows) : result ?? blocked },
  })
  return { handler, calls, rows, blocked }
}
const run = async (h, body = args) => {
  const response = await h.handler(request(body))
  assert.match(response.headers.get('cache-control'), /no-store/)
  const payload = await response.json()
  assert.equal(payload.handoffReady, false)
  assert.equal(payload.data?.releaseAllowed ?? payload.releaseAllowed, false)
  return [response.status,payload]
}
const noFile = h => assert.equal(h.calls.some(c=>c==='inspect'||c?.storage),false)

test('real environment gate requires local development opt-in and rejects Vercel', () => {
  assert.equal(isLocalPreviewEnabled({}),false)
  assert.equal(isLocalPreviewEnabled({ NODE_ENV:'development' }),false)
  assert.equal(isLocalPreviewEnabled({ NODE_ENV:'production', MILA_PETRAPLAN_LOCAL_PREVIEW:'1' }),false)
  assert.equal(isLocalPreviewEnabled({ NODE_ENV:'development', MILA_PETRAPLAN_LOCAL_PREVIEW:'1', VERCEL:'1' }),false)
  assert.equal(isLocalPreviewEnabled({ NODE_ENV:'development', MILA_PETRAPLAN_LOCAL_PREVIEW:'1' }),true)
})
test('disabled preview does not call authentication or database', async()=>{
  const h=harness({ enabled:false }); assert.equal((await run(h))[0],503); assert.deepEqual(h.calls,[])
})
test('no valid login does not reach rows or storage', async()=>{
  const h=harness({ auth:false }); assert.equal((await run(h))[0],401); assert.deepEqual(h.calls,['auth'])
})
test('request cannot supply a path, actor, or approval',async()=>{
  for (const extra of [{path:'evil'},{userId:actor},{approved:true}]) {
    const h=harness(); assert.equal((await run(h,{...args,...extra}))[0],400); noFile(h)
  }
})
test('foreign client rejected',async()=>{
  const h=harness(); assert.equal((await run(h,{...args,clientId:'client-X'}))[0],404);noFile(h)
})
test('foreign case rejected',async()=>{
  const h=harness(); h.rows.mila_intake_cases[0].client_id='other';assert.equal((await run(h))[0],404);noFile(h)
})
test('another owner rejected',async()=>{
  const h=harness(); h.rows.documents[0].user_id='other';assert.equal((await run(h))[0],404);noFile(h)
})
test('unlinked or foreign document rejected',async()=>{
  for (const caseId of [null,'other']) {
    const h=harness();h.rows.documents[0].case_id=caseId;assert.equal((await run(h))[0],404);noFile(h)
  }
})
test('foreign client on document rejected',async()=>{
  const h=harness();h.rows.documents[0].client_id='other';assert.equal((await run(h))[0],404);noFile(h)
})
test('malicious or wrong-scope storage path rejected',async()=>{
  for (const url of ['other/client-1/x','user-1/other/x','user-1/client-1/../secret','https://outside.invalid/a','user-1/client-1/x']) {
    const h=harness();h.rows.documents[0].file_url=url;assert.equal((await run(h))[0],404);noFile(h)
  }
})
test('database error stops before download',async()=>{
  const h=harness({lookupError:true});assert.equal((await run(h))[0],503);noFile(h)
})
test('unsupported file, mismatched contents, missing or oversize blob fail closed',async()=>{
  const invalid=harness();invalid.rows.documents[0].file_name='sample.jpg';assert.equal((await run(invalid))[0],415);noFile(invalid)
  const mismatch=harness();mismatch.rows.documents[0].file_name='sample.pdf';assert.equal((await run(mismatch))[0],415);assert.ok(!mismatch.calls.includes('inspect'))
  for (const [blob,code] of [[null,404],[new Blob([]),413],[new Blob([Buffer.alloc(MAX_INPUT_BYTES+1)]),413]]) {
    const h=harness({blob});assert.equal((await run(h))[0],code);assert.ok(!h.calls.includes('inspect'))
  }
})
test('verified scope, exact bytes and no writes; ephemeral audit',async()=>{
  const h=harness(); const [status,payload]=await run(h)
  assert.equal(status,200);assert.equal(payload.data.status,'BLOCKED');assert.equal(payload.data.inputSha256,hash)
  assert.equal(payload.audit.persisted,false);assert.equal(payload.execution,'not_executed')
  assert.deepEqual(h.calls[1].filters,{user_id:actor,id:args.clientId})
  assert.deepEqual(h.calls[2].filters,{user_id:actor,client_id:args.clientId,id:args.caseId})
  assert.deepEqual(h.calls[3].filters,{user_id:actor,client_id:args.clientId,case_id:args.caseId,id:args.documentId})
  assert.deepEqual(h.calls[4],{storage:path});assert.equal(h.calls[5],'inspect')
  assert.equal(h.calls.filter(c=>c?.table).length,9)
  assert.equal(h.calls.filter(c=>c?.storage).length,2)
  assert.equal(payload.assignmentRevision,'1')
})
test('scope changed during processing stops delivery',async()=>{
  const h=harness({inspect:async(_b,rows)=>{
    rows.documents[0].case_id='other'
    return h.blocked
  }})
  assert.equal((await run(h))[0],409)
})
test('bad engine result never reaches review state',async()=>{
  const base=harness().blocked
  for (const result of [{...base,inputSha256:H},{...base,releaseAllowed:true},{...base,status:'READY_FOR_REVIEW',blockerCodes:[]},{...base,requiresApproval:false},{...base,blockerCodes:[]}]) {
    const h=harness({result});assert.equal((await run(h))[0],502)
  }
})
test('simulated accepted engine result stays review-only',async()=>{
  const h=harness({result:{...harness().blocked,status:'READY_FOR_REVIEW',blockerCodes:[],resourceVerification:true,technicalAccepted:true,kositReportSha256:H}})
  const [status,payload]=await run(h)
  assert.equal(status,200);assert.equal(payload.data.status,'READY_FOR_REVIEW');assert.equal(payload.data.requiresApproval,true)
  assert.equal(payload.execution,'not_executed')
})
test('concurrent request fails closed',async()=>{
  let begin, unblock
  const started = new Promise(r=>begin=r)
  const gate = new Promise(r=>unblock=r)
  const h=harness({inspect:async()=>{begin();await gate;return h.blocked}})
  const first=run(h);await started
  assert.equal((await run(h))[0],429);unblock();assert.equal((await first)[0],200)
})

function positiveReport() {
  return { version:'local-pilot-v1.2 / e9c10290 + local review', inputSha256:hash, pdfEvidence:null,
    projection:{syntax:'UBL',sourceSha256:hash}, resourceVerification:true,
    technicalEvidence:{accepted:true,invoiceSha256:hash,reportSha256:H,validatorDecision:'accept',reportContract:{status:'MATCHED'},
      validatorJarSha256:H,scenariosSha256:H,ruleResourcesSha256:H},
    technicalDecision:{status:'READY_FOR_REVIEW',releaseAllowed:false,blockers:[]},
    localReview:{applicable:true,findings:[]},references:[],
    decision:{status:'READY_FOR_REVIEW',releaseAllowed:false,blockers:[]},
  }
}
test('report contract: accepted simulated XML evidence is still non-releasable',()=>{
  const r=validateReport({report:positiveReport(),hash,exitCode:0,pdf:false,kositHash:H})
  assert.equal(r.status,'READY_FOR_REVIEW');assert.equal(r.releaseAllowed,false)
})
test('report contract: conflicting or missing evidence rejected',()=>{
  for (const mutate of [
    r=>r.inputSha256=H, r=>r.decision.releaseAllowed=true, r=>r.resourceVerification=false,
    r=>r.technicalEvidence.reportSha256='b'.repeat(64),r=>r.technicalEvidence.invoiceSha256=H,
    r=>r.localReview.findings.push({code:'PP-MANUAL'}),r=>r.technicalEvidence.reportContract.status='MISMATCH',
    r=>r.decision.blockers.push('SPLIT'),r=>r.version='other',r=>delete r.technicalDecision,
  ]) {
    const report=positiveReport();mutate(report)
    assert.throws(()=>validateReport({report,hash,exitCode:0,pdf:false,kositHash:H}))
  }
  assert.throws(()=>validateReport({report:positiveReport(),hash,exitCode:1,pdf:false,kositHash:H}))
  assert.throws(()=>validateReport({report:positiveReport(),hash,exitCode:0,pdf:true,kositHash:H}))
})
test('engine not configured and invalid input stay blocked',async()=>{
  assert.equal((await inspectLocalInvoice(bytes)).blockerCodes[0],'ENGINE_NOT_CONFIGURED')
  assert.equal((await inspectLocalInvoice(Buffer.alloc(0))).blockerCodes[0],'INVALID_FILE')
})

const engineRoot=process.env.TEST_PETRAPLAN_ROOT
const python=process.env.TEST_PETRAPLAN_PYTHON
test('real Python engine via case-scoped handler: malformed XML + missing KoSIT', {skip:!engineRoot||!python}, async()=>{
  const resources=await mkdtemp(join(tmpdir(),'mila-no-kosit-'))
  try {
    const config={engineRoot:resolve(engineRoot),resources,python}
    const h=harness({inspect:b=>inspectLocalInvoice(b,config)})
    const [status,r]=await run(h)
    assert.equal(status,200);assert.equal(r.data.status,'BLOCKED');assert.ok(r.data.reportSha256)
    assert.ok(r.data.blockerCodes.includes('INPUT_OR_OCR_ERROR'))
    const ubl=Buffer.from('<Invoice xmlns="urn:oasis:names:specification:ubl:schema:xsd:Invoice-2" xmlns:cbc="urn:oasis:names:specification:ubl:schema:xsd:CommonBasicComponents-2"><cbc:ID>TEST</cbc:ID></Invoice>')
    const h2=harness({blob:new Blob([ubl]),inspect:b=>inspectLocalInvoice(b,config)})
    const [status2,r2]=await run(h2)
    assert.equal(status2,200);assert.equal(r2.data.status,'BLOCKED');assert.ok(r2.data.reportSha256)
    assert.ok(r2.data.blockerCodes.includes('KOSIT_UNAVAILABLE_OR_FAILED'))
    assert.equal(r2.data.resourceVerification,false)
    const pdfPath=join(resources,'normal.pdf')
    execFileSync(python,['-c','from reportlab.pdfgen import canvas; import sys; c=canvas.Canvas(sys.argv[1]); c.drawString(30,750,"Synthetic PDF, no embedded XML"); c.save()',pdfPath])
    const pdf=await readFile(pdfPath)
    const pdfHarness=harness({blob:new Blob([pdf]),inspect:b=>inspectLocalInvoice(b,config)})
    pdfHarness.rows.documents[0].file_name='sample.pdf'
    pdfHarness.rows.documents[0].file_url=path.replace(/xml$/,'pdf')
    const [status3,r3]=await run(pdfHarness)
    assert.equal(status3,200);assert.equal(r3.data.status,'BLOCKED');assert.ok(r3.data.reportSha256)
    assert.equal(r3.data.inputSha256,sha256(pdf));assert.ok(r3.data.blockerCodes.includes('INPUT_OR_OCR_ERROR'))
  } finally { await rm(resources,{recursive:true,force:true}) }
})
test('real subprocess timeout kills local process and clears temp directory', {skip:!python}, async()=>{
  const root=await mkdtemp(join(tmpdir(),'mila-timeout-fixture-'))
  try {
    await writeFile(join(root,'pruefen.py'),'import time\ntime.sleep(10)\n')
    const before=(await readdir(tmpdir())).filter(x=>x.startsWith('mila-petraplan-')).sort()
    const result=await inspectLocalInvoice(bytes,{engineRoot:root,resources:root,python,timeoutMs:100})
    assert.equal(result.blockerCodes[0],'ENGINE_TIMEOUT')
    assert.deepEqual((await readdir(tmpdir())).filter(x=>x.startsWith('mila-petraplan-')).sort(),before)
  } finally { await rm(root,{recursive:true,force:true}) }
})

test('hybrid report contract: older positive report without PDF/A proof cannot proceed',()=>{
  const report=positiveReport()
  report.projection.syntax='CII'
  report.projection.sourceSha256=H
  report.technicalEvidence.invoiceSha256=H
  report.pdfEvidence={pdfSha256:hash,xmlSha256:H,status:'NEEDS_VISUAL_CONFIRMATION',attachmentName:'xrechnung.xml'}
  report.manualVisualConfirmationRequired=true
  assert.throws(()=>validateReport({report,hash,exitCode:0,pdf:true,kositHash:H}),/PDF_EVIDENCE_MISSING/)
})
test('hybrid report contract: simulated PDF/A report must be byte-hash-bound and profile-bound',()=>{
  const report=positiveReport()
  report.projection={syntax:'CII',sourceSha256:H}
  report.technicalEvidence.invoiceSha256=H
  report.pdfEvidence={pdfSha256:hash,xmlSha256:H,status:'NEEDS_VISUAL_CONFIRMATION',attachmentName:'xrechnung.xml'}
  report.manualVisualConfirmationRequired=true
  report.hybridEvidence={policy:'MILA-PP-HYBRID-PILOT-1',status:'MATCHED',pdfSha256:hash,xmlSha256:H,codes:[],profile:'XRECHNUNG',attachmentName:'xrechnung.xml'}
  const raw=Buffer.from('<simulated-test-report/>')
  report.pdfaEvidence={validator:'veraPDF',version:'1.28.2',profile:'3b',pdfSha256:hash,accepted:true,code:null,jarSha256:'442bf0d7f53f9ce30caa7b4d350ca9b0d86084b8cafe60ed4e6d67778a597c22',reportSha256:sha256(raw),reportBase64:raw.toString('base64')}
  assert.equal(validateReport({report,hash,exitCode:0,pdf:true,kositHash:H}).pdfaReportSha256,sha256(raw))
  for(const mutate of [r=>r.pdfaEvidence.reportBase64=Buffer.from('changed').toString('base64'),r=>r.pdfaEvidence.pdfSha256=H,r=>r.pdfaEvidence.jarSha256=H,r=>r.pdfaEvidence.profile='3u',r=>r.pdfaEvidence.accepted=false,r=>r.hybridEvidence.attachmentName='factur-x.xml',r=>r.hybridEvidence.codes=['CONFLICT']]){
    const changed=structuredClone(report);mutate(changed)
    assert.throws(()=>validateReport({report:changed,hash,exitCode:0,pdf:true,kositHash:H}))
  }
})

test('preview rejects missing assignment revision before storage', async () => {
  const h = harness(); delete h.rows.documents[0].assignment_revision
  const [status, body] = await run(h); assert.equal(status,409); assert.equal(body.code,'ASSIGNMENT_REVISION_REQUIRED'); noFile(h)
})
test('preview rejects reassignment revision changed during inspection', async () => {
  const h = harness({inspect: async (_,rows) => {rows.documents[0].assignment_revision='3'; return h.blocked}})
  const [status, body] = await run(h); assert.equal(status,409); assert.equal(body.code,'SCOPE_CHANGED')
})

test('same-path byte replacement during preview blocks result',async()=>{
  let reads=0
  const h=harness({blob:()=>new Blob([++reads===1?bytes:Buffer.from('<other!')])})
  const [status,payload]=await run(h)
  assert.equal(status,409);assert.equal(payload.code,'ORIGINAL_CHANGED');assert.equal(reads,2)
})
test('actual preview handler -> PetraPlan connector binds assignment revision and source hash',async()=>{
 const {createBridgeConnectorRegistry,createPetraPlanConnector}=await import('../lib/mila-core/bridge-connect.mjs')
 const h=harness({result:{...harness().blocked,status:'READY_FOR_REVIEW',blockerCodes:[],resourceVerification:true,technicalAccepted:true,kositReportSha256:H}})
 const scope={actorId:actor,...args}
 const setup=rev=>{const r=createBridgeConnectorRegistry({authorize:async s=>({...s,revision:rev})})
  r.register(createPetraPlanConnector({preview:h.handler,requestForScope:async()=>request()}));return r}
 const result=await setup(1).connect('petraplan',scope);assert.equal(result.sourceSha256,hash);assert.equal(result.revision,1);assert.equal(result.releaseAllowed,false);assert.equal(result.previewEvidence.reportSha256,H);assert.equal(result.previewEvidence.kositReportSha256,H);assert.equal(result.previewEvidence.auditPersisted,false)
 await assert.rejects(setup(2).connect('petraplan',scope),/PREVIEW_REVISION_MISMATCH/)
})
test('PetraPlan connector denies incomplete positive proof and missing revision',async()=>{
 const {createBridgeConnectorRegistry,createPetraPlanConnector}=await import('../lib/mila-core/bridge-connect.mjs')
 const scope={actorId:actor,...args}
 for (const [assignmentRevision,rejection] of [[undefined,/PREVIEW_REVISION_MISMATCH/],['1',/PREVIEW_EVIDENCE_MISSING/]]) {
  const registry=createBridgeConnectorRegistry({authorize:async s=>({...s,revision:1})})
  registry.register(createPetraPlanConnector({requestForScope:async()=>request(),preview:async()=>Response.json({success:true,preview:true,...args,assignmentRevision,audit:{actorId:actor,persisted:false},handoffReady:false,execution:'not_executed',data:{status:'READY_FOR_REVIEW',blockerCodes:[],inputSha256:hash,releaseAllowed:false,requiresApproval:true}})}))
  await assert.rejects(registry.connect('petraplan',scope),rejection)
 }
})
