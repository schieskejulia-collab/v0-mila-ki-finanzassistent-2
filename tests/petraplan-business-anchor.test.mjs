import {test,after} from 'node:test'
import assert from 'node:assert/strict'
import {mkdtempSync,mkdirSync,writeFileSync,readFileSync,copyFileSync,renameSync,unlinkSync,rmSync,chmodSync,readdirSync} from 'node:fs'
import {tmpdir} from 'node:os'
import {join,resolve} from 'node:path'
import {generateKeyPairSync,randomBytes,randomUUID,hkdfSync,createDecipheriv} from 'node:crypto'
import {spawnSync,execFileSync} from 'node:child_process'
import {fileURLToPath} from 'node:url'
import {DatabaseSync} from 'node:sqlite'
import {fixture,scope,reference,setupOrigin,disposePki} from './origin-test-support.mjs'
import {setupControl,setupArchive} from './control-test-support.mjs'
import {petraPlanAnchorStream,durableBusinessAnchorFromEnv} from '../lib/mila-core/petraplan-durable-anchor.mjs'
import {proofScopeHash,makeProofLedger} from '../lib/mila-core/petraplan-proof-ledger.mjs'
import {makePetraPlanReviewHandler,durableLocalLedgerFromEnv} from '../lib/mila-core/petraplan-review.mjs'
import {businessScopeHash,petraPlanBusinessAnchorStream,verifyBusinessHistory} from '../lib/mila-core/petraplan-business-commitment.mjs'
import {makeBusinessStore,durableLocalBusinessFromEnv} from '../lib/mila-core/petraplan-business-store.mjs'
import {createBridgeAnchorClient} from '../lib/mila-core/bridge-anchor-client.mjs'
import {signBridgeCheckpoint} from '../lib/mila-core/bridge-checkpoint.mjs'
import {ZERO,digest,verifyAnchorReceipt,validExtension} from '../lib/mila-core/bridge-anchor-protocol.mjs'
import {sha256} from '../lib/mila-core/petraplan-local-runner.mjs'
after(disposePki)
const original=await fixture('synthetic-cii.xml')
const {actorId,...args}=scope
const tenant=petraPlanAnchorStream(scope)
const scope2={...scope,caseId:'case-2',documentId:'doc-2'}
const {actorId:ignored,...args2}=scope2
const otherBusinessScope={actorId,clientId:'other-isolated-tenant'}
const otherScope={...otherBusinessScope,caseId:'case-3',documentId:'doc-3'}
const businessScope=reference.scope
const businessTenant=petraPlanBusinessAnchorStream(businessScope)
const ref=c=>({proofId:c.proofId,inputSha256:c.review.inputSha256,reportSha256:c.review.reportSha256,proofEventHash:c.proofEventHash})
const affirmative={approved:true,businessConfirmed:true,visualConfirmed:false}
const service=fileURLToPath(new URL('../tools/bridge-anchor-service.mjs',import.meta.url))
const rnd=()=>randomBytes(32).toString('hex')
const H='a'.repeat(64)
const json=(p,v)=>writeFileSync(p,JSON.stringify(v),{mode:0o600})
const engineRoot=resolve(process.env.TEST_PETRAPLAN_ROOT)
const python=process.env.TEST_PETRAPLAN_PYTHON
// Real unchanged Python projection; simulated KoSIT accept, never a real conformance pass.
function simulatedPass(bytes){
 const projection=JSON.parse(execFileSync(python,['-c','import json,sys; from backend.ingestion.invoice import project_invoice; print(json.dumps(project_invoice(sys.stdin.buffer.read())))'],{cwd:engineRoot,input:bytes,maxBuffer:8*1024*1024}).toString())
 const inputSha256=sha256(bytes),kositBytes=Buffer.from('<simulation>NOT KOSIT</simulation>'),kositReportSha256=sha256(kositBytes)
 const report={version:'local-pilot-v1.2 / e9c10290 + local review',inputSha256,pdfEvidence:null,
  projection,resourceVerification:true,technicalEvidence:{accepted:true,invoiceSha256:projection.sourceSha256,
   reportSha256:kositReportSha256,validatorDecision:'accept',reportContract:{status:'MATCHED'},validatorJarSha256:H,scenariosSha256:H,ruleResourcesSha256:H},
  technicalDecision:{status:'READY_FOR_REVIEW',releaseAllowed:false,blockers:[]},
  localReview:{applicable:true,findings:[]},references:[],decision:{status:'READY_FOR_REVIEW',releaseAllowed:false,blockers:[]}}
 const reportBytes=Buffer.from(JSON.stringify(report))
 return {status:'READY_FOR_REVIEW',releaseAllowed:false,requiresApproval:true,inputSha256,reportSha256:sha256(reportBytes),kositReportSha256,blockerCodes:[],evidence:{reportBytes,kositBytes,exitCode:0}}
}
const expect=(r,status,code)=>{assert.equal(r.status,status,JSON.stringify(r));if(code)assert.equal(r.code,code,JSON.stringify(r))}
async function harness(t,{legacy=false}={}){
 const home=mkdtempSync(join(tmpdir(),'pp13-'));t.after(()=>rmSync(home,{recursive:true,force:true}))
 const dir=name=>{const p=join(home,name);mkdirSync(p,{mode:0o700});return p}
 const ledgerRoot=dir('ledger'),contextRoot=dir('context'),vault=dir('vault'),serviceDir=dir('service'),appDir=dir('app'),witnessDir=dir('witness')
 const archive=await setupArchive(home),cms=await setupOrigin(home),control=await setupControl(home,cms)
 const ledgerKey=rnd(),ctxKey=rnd()
 const {privateKey,publicKey}=generateKeyPairSync('ed25519'),pem=publicKey.export({format:'pem',type:'spki'}).toString()
 const serviceConfigPath=join(serviceDir,'config.json'),configPath=join(appDir,'config.json'),db=join(vault,'bridge-anchor.sqlite')
 const specs=[scope,scope2,otherScope,businessScope,otherBusinessScope].map((s,i)=>({
  scope:s,tenant:i<3?petraPlanAnchorStream(s):petraPlanBusinessAnchorStream(s),
  checkpointKeyHex:rnd(),accessKeyHex:rnd(),minimumReceiptPath:join(witnessDir,'minimum-'+i+'.json')}))
 const serviceConfig={version:1,anchorDirectory:vault,signingPrivateKeyPem:privateKey.export({format:'pem',type:'pkcs8'}).toString(),
  tenants:specs.map(({tenant,checkpointKeyHex,accessKeyHex})=>({tenant,checkpointKeyHex,accessKeyHex}))}
 json(serviceConfigPath,serviceConfig)
 const provision=spawnSync(process.execPath,[service,'provision',serviceConfigPath],{encoding:'utf8',timeout:12000})
 assert.equal(provision.status,0,provision.stderr)
 const clientOptions=s=>({tenantId:s.tenant,serviceConfigPath,accessKey:Buffer.from(s.accessKeyHex,'hex'),pinnedPublicKey:publicKey})
 const receipt=s=>createBridgeAnchorClient(clientOptions(s)).readReceipt(s.tenant)
 for(const s of specs){const r=receipt(s);assert.equal(r.checkpoint.sequence,0);json(s.minimumReceiptPath,r)}
 const clean=s=>{const {tenant,...fields}=s;return fields}
 const cfg={version:2,serviceConfigPath,pinnedPublicKeyPem:pem,streams:specs.slice(0,3).map(clean),businessStreams:specs.slice(3).map(clean)}
 json(configPath,cfg)
 const env={MILA_PETRAPLAN_LEDGER_ROOT:ledgerRoot,MILA_PETRAPLAN_LEDGER_KEY:ledgerKey,MILA_PETRAPLAN_CONTEXT_KEY:ctxKey,
  MILA_PETRAPLAN_CONTEXT_ROOT:contextRoot,MILA_PETRAPLAN_ARCHIVE_ROOT:archive.root,MILA_PETRAPLAN_ARCHIVE_KEY:archive.keyHex,MILA_PETRAPLAN_ARCHIVE_KEY_ID:archive.keyId,
  MILA_PETRAPLAN_ANCHOR_CONFIG:configPath,MILA_PETRAPLAN_TENANT_KEYS:'1'}
 const business=()=>durableLocalBusinessFromEnv(env)
 const oldBusiness=()=>makeBusinessStore({root:contextRoot,keyHex:ctxKey})
 const version=await (legacy?oldBusiness():business()).provision(reference,{expectedReferenceSha256:null})
 await control.provision(scope,original);await control.provision(scope2,original)
 const rows={clients:[{id:scope.clientId,user_id:actorId},{id:otherBusinessScope.clientId,user_id:actorId}],
  mila_intake_cases:[scope,scope2,otherScope].map(s=>({id:s.caseId,user_id:actorId,client_id:s.clientId})),
  documents:[scope,scope2,otherScope].map(s=>({id:s.documentId,user_id:actorId,client_id:s.clientId,case_id:s.caseId,
    file_url:actorId+'/'+s.clientId+'/12345678-1234-1234-1234-123456789abc-'+s.documentId+'.xml',assignment_revision:'1',file_name:'sample.xml'})),
  mila_memory_entities:[businessScope,otherBusinessScope].flatMap(s=>[
   {id:'test-contact',user_id:actorId,client_id:s.clientId,entity_type:'contact',name:reference.suppliers[0].name,active:true},
   {id:'test-project',user_id:actorId,client_id:s.clientId,entity_type:'project',name:reference.orders[0].projectName,active:true}])}
 const dbClient={from(table){return{select(){const filters={};const q={eq(k,v){filters[k]=v;return q},async maybeSingle(){return{error:null,data:rows[table]?.find(r=>Object.entries(filters).every(([k,v])=>r[k]===v))??null}}};return q}}}}
 const h={home,db,archive,control,rows,env,cfg,configPath,specs,serviceConfigPath,publicKey,receipt,contextRoot,ctxKey,ledgerRoot,ledgerKey,business,oldBusiness,version,dbClient,
  blob:new Blob([original]),actor:actorId,inspect:simulatedPass,downloads:0,ledger:()=>durableLocalLedgerFromEnv(env)}
 h.stateDir=join(contextRoot,businessScopeHash(businessScope));h.statePath=join(h.stateDir,'state.json')
 h.decode=()=>{ // Test-only verification of the private ciphertext, using ephemeral fixture key.
  const rec=JSON.parse(readFileSync(h.statePath,'utf8')),hash=businessScopeHash(businessScope)
  const key=Buffer.from(hkdfSync('sha256',Buffer.from(ctxKey,'hex'),Buffer.from(hash,'hex'),Buffer.from('mila-petraplan-business-v2:encryption'),32))
  const dec=createDecipheriv('aes-256-gcm',key,Buffer.from(rec.iv,'hex'));dec.setAAD(Buffer.from('mila-petraplan-business-v2:'+hash));dec.setAuthTag(Buffer.from(rec.tag,'hex'))
  return JSON.parse(Buffer.concat([dec.update(Buffer.from(rec.payload,'base64')),dec.final()]).toString())
 }
 h.disable=()=>renameSync(serviceConfigPath,serviceConfigPath+'.disabled')
 h.enable=()=>renameSync(serviceConfigPath+'.disabled',serviceConfigPath)
 h.seq=(i=3)=>receipt(specs[i]).checkpoint.sequence
 h.download=async()=>{h.downloads++;return h.blob}
 h.handler=()=>makePetraPlanReviewHandler({enabled:()=>true,authenticate:async()=>({client:dbClient,user:{id:h.actor},error:null}),ledger:()=>h.ledger(),business:()=>h.business(),origin:control.createStore,requireOrigin:true,downloadObject:()=>h.download(),inspect:b=>h.inspect(b)})
 h.call=async(action,extras={},sc=args)=>{
  const response=await h.handler()(new Request('http://localhost/api/mila/petraplan/review',{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify({action,...sc,...extras})}))
  const b=await response.json();assert.equal(b.releaseAllowed,false);assert.equal(b.handoffReady,false);assert.equal(b.execution,'not_executed')
  return {status:response.status,...b}
 }
 h.check=async(sc=args)=>{const c=await h.call('check',{},sc);expect(c,200);assert.equal(c.effectiveStatus,'READY_FOR_REVIEW',JSON.stringify(c));return c}
 h.approve=(c,sc=args)=>h.call('approve',{...ref(c),...affirmative},sc)
 h.prepare=(c,a,sc=args)=>h.call('prepare',{...ref(c),approvalId:a.approvalId},sc)
 h.package=(c,a,p,sc=args)=>h.call('package',{...ref(c),approvalId:a.approvalId,packetId:p.packetId,packetSha256:p.packetSha256},sc)
 h.flow=async(sc=args)=>{const c=await h.check(sc),a=await h.approve(c,sc);expect(a,200);const p=await h.prepare(c,a,sc);expect(p,200);return {c,a,p}}
 return h
}
const expectDuplicate=r=>{expect(r,200);assert.equal(r.effectiveStatus,'BLOCKED');assert.ok(r.business.codes.includes('POSSIBLE_DUPLICATE_BYTES'));assert.ok(r.business.codes.includes('POSSIBLE_DUPLICATE_NUMBER'));assert.ok(r.business.codes.includes('ORDER_ALREADY_REFERENCED'))}
test('strict route factories: independently anchored encrypted business history and exact document approval binding',async t=>{
 const h=await harness(t);assert.equal(h.seq(),1)
 const {c,a,p}=await h.flow();expect(await h.package(c,a,p),200)
 assert.equal(h.seq(),2);assert.equal(h.seq(0),4)
 const state=h.decode();assert.equal(verifyBusinessHistory(state),true)
 assert.deepEqual(state.events.map(e=>e.type),['REFERENCE_PROVISIONED','RESERVATION_CREATED'])
 const r=state.reservations[0];assert.equal(r.approvalId,a.approvalId);assert.equal(r.proofEventHash,c.proofEventHash);assert.equal(r.approvalEventHash,a.approvalEventHash)
 assert.equal(r.caseId,scope.caseId);assert.equal(r.documentId,scope.documentId)
 const enc=JSON.parse(readFileSync(h.statePath,'utf8'));assert.equal(enc.version,2);assert.ok(!Buffer.from(enc.payload,'base64').includes(Buffer.from(reference.suppliers[0].name)))
 const receipt=h.receipt(h.specs[3]);assert.ok(verifyAnchorReceipt(receipt,businessTenant,h.publicKey))
 const db=new DatabaseSync(h.db);const all=db.prepare('SELECT receipt FROM receipts WHERE tenant=? ORDER BY seq').all(businessTenant);db.close()
 assert.equal(all.length,3);assert.ok(!JSON.stringify(all).includes(reference.suppliers[0].name))
})
test('same invoice across two different document scopes is blocked after first reservation',async t=>{
 const h=await harness(t);await h.flow()
 const duplicate=await h.call('check',{},args2);expectDuplicate(duplicate)
 expect(await h.approve(duplicate,args2),409,'BUSINESS_BLOCKED');assert.equal(h.seq(),2)
})
test('two scopes approved before either reservation: concurrent prepare has at most one winner, retry blocked',async t=>{
 const h=await harness(t),c1=await h.check(),c2=await h.check(args2),a1=await h.approve(c1),a2=await h.approve(c2,args2);expect(a1,200);expect(a2,200)
 const results=await Promise.all([h.prepare(c1,a1),h.prepare(c2,a2,args2)])
 assert.equal(results.filter(r=>r.status===200).length,1,JSON.stringify(results))
 const loser=results[0].status===200?1:0
 const retry=loser===0?await h.prepare(c1,a1):await h.prepare(c2,a2,args2)
 assert.equal(retry.status,409,JSON.stringify(retry))
 assert.ok(['BUSINESS_CONTEXT_CHANGED','NO_CURRENT_PROOF'].includes(retry.code))
 assert.equal(h.seq(),2);assert.equal(h.decode().reservations.length,1)
})
test('old authentic encrypted business state cannot remove existing reservation across cases or serve old packet',async t=>{
 const h=await harness(t),old=readFileSync(h.statePath),{c,a,p}=await h.flow(),latest=readFileSync(h.statePath)
 writeFileSync(h.statePath,old);const n=h.downloads
 expect(await h.call('check',{},args2),409,'ANCHOR_MISMATCH')
 expect(await h.package(c,a,p),409,'ANCHOR_MISMATCH');assert.equal(h.downloads,n)
 writeFileSync(h.statePath,latest);expect(await h.package(c,a,p),200);expectDuplicate(await h.call('check',{},args2))
})
test('updated trusted reference advances business anchor and cannot be rolled back',async t=>{
 const h=await harness(t),old=readFileSync(h.statePath),next=structuredClone(reference);next.revision++
 await h.business().provision(next,{expectedReferenceSha256:h.version.referenceSha256});assert.equal(h.seq(),2)
 const latest=readFileSync(h.statePath);writeFileSync(h.statePath,old)
 expect(await h.call('check'),409,'ANCHOR_MISMATCH')
 writeFileSync(h.statePath,latest);assert.equal(h.decode().reference.revision,2)
})
test('reference revision keeps all anchored reservations',async t=>{
 const h=await harness(t);await h.flow()
 const next=structuredClone(reference);next.revision++
 await h.business().provision(next,{expectedReferenceSha256:h.version.referenceSha256})
 assert.equal(h.seq(),3);assert.equal(h.decode().reservations.length,1)
 // Origin remains pinned to old business reference in the fixture, but duplicate business evidence still blocks independently.
 const r=await h.call('check',{},args2);expectDuplicate(r)
})
test('deleting state directory cannot re-provision a reserved business stream',async t=>{
 const h=await harness(t);await h.flow();rmSync(h.stateDir,{recursive:true})
 expect(await h.call('check',{},args2),503,'BUSINESS_REFERENCE_MISSING')
 await assert.rejects(h.business().provision(reference,{expectedReferenceSha256:null}),{code:'ANCHOR_MISMATCH'})
 assert.equal(h.seq(),2)
})
test('tampering with encrypted tenant state or using wrong context secret is denied',async t=>{
 const h=await harness(t),raw=readFileSync(h.statePath),enc=JSON.parse(raw.toString())
 const bytes=Buffer.from(enc.payload,'base64');bytes[0]^=1;enc.payload=bytes.toString('base64');json(h.statePath,enc)
 expect(await h.call('check'),503,'BUSINESS_STATE_TAMPERED');writeFileSync(h.statePath,raw)
 h.env.MILA_PETRAPLAN_CONTEXT_KEY=rnd();expect(await h.call('check'),503,'BUSINESS_STATE_TAMPERED');assert.equal(h.downloads,0)
})
test('business anchor outage blocks all checks before document downloads',async t=>{
 const h=await harness(t);h.disable();expect(await h.call('check'),503,'ANCHOR_UNAVAILABLE');assert.equal(h.downloads,0)
 h.enable();assert.equal(h.seq(0),0)
})
test('final tenant anchor read blocks successful packet when it loses contact after document transaction',async t=>{
 const h=await harness(t),{c,a,p}=await h.flow()
 let reads=0;const actual=durableBusinessAnchorFromEnv(h.env)
 h.business=()=>makeBusinessStore({root:h.contextRoot,keyHex:h.ctxKey,requireAnchor:true,anchor:{
  read:(...v)=>{if(++reads>1)throw Object.assign(Error('ANCHOR_UNAVAILABLE'),{code:'ANCHOR_UNAVAILABLE'});return actual.read(...v)},
  advance:(...v)=>actual.advance(...v)
 }})
 const r=await h.package(c,a,p);expect(r,503,'ANCHOR_UNAVAILABLE');assert.equal(Object.hasOwn(r,'packetText'),false)
 assert.equal(h.seq(0),4);assert.equal(h.seq(),2)
 h.business=()=>durableLocalBusinessFromEnv(h.env);expect(await h.package(c,a,p),200)
})
test('business anchor advances but local commit interrupted, next case stays blocked',async t=>{
 const h=await harness(t),c=await h.check(),a=await h.approve(c);expect(a,200)
 const actual=durableBusinessAnchorFromEnv(h.env)
 h.business=()=>makeBusinessStore({root:h.contextRoot,keyHex:h.ctxKey,requireAnchor:true,anchor:{
  read:(...v)=>actual.read(...v),
  advance:(...v)=>{assert.equal(actual.advance(...v),true);throw Object.assign(Error('ANCHOR_UNAVAILABLE'),{code:'ANCHOR_UNAVAILABLE'})}
 }})
 expect(await h.prepare(c,a),503,'ANCHOR_UNAVAILABLE')
 assert.equal(h.seq(),2);assert.equal(h.seq(0),3)
 h.business=()=>durableLocalBusinessFromEnv(h.env)
 expect(await h.call('check',{},args2),409,'ANCHOR_MISMATCH')
})
test('document anchor fails after committed business reservation: no automatic release or second reservation',async t=>{
 const h=await harness(t),c=await h.check(),a=await h.approve(c);expect(a,200)
 const actual=durableBusinessAnchorFromEnv(h.env)
 // Real business CAS succeeds; then fail service access before document anchor CAS.
 h.business=()=>makeBusinessStore({root:h.contextRoot,keyHex:h.ctxKey,requireAnchor:true,anchor:{
  read:(...v)=>actual.read(...v),
  advance:(...v)=>{const ok=actual.advance(...v);h.disable();return ok}
 }})
 expect(await h.prepare(c,a),503,'ANCHOR_UNAVAILABLE')
 h.enable();h.business=()=>durableLocalBusinessFromEnv(h.env)
 assert.equal(h.seq(),2);assert.equal(h.seq(0),3);assert.equal(h.decode().reservations.length,1)
 expectDuplicate(await h.call('check',{},args2))
 expect(await h.prepare(c,a),409,'BUSINESS_DUPLICATE_RESERVATION')
})
test('simultaneous rollback below independently retained business witness is denied after client restart',async t=>{
 const h=await harness(t),old=readFileSync(h.statePath),oldDb=join(h.home,'backup.sqlite')
 copyFileSync(h.db,oldDb);await h.flow()
 const later=h.receipt(h.specs[3]);assert.equal(later.checkpoint.sequence,2);json(h.specs[3].minimumReceiptPath,later)
 writeFileSync(h.statePath,old);copyFileSync(oldDb,h.db);chmodSync(h.db,0o600)
 expect(await h.call('check',{},args2),503,'ANCHOR_TRANSITION_DENIED')
})
test('legacy state cannot be silently adopted into empty new business anchor',async t=>{
 const h=await harness(t,{legacy:true});assert.equal(h.seq(),0)
 expect(await h.call('check'),503,'BUSINESS_LEGACY_STATE_DENIED')
 await assert.rejects(h.business().provision(reference,{expectedReferenceSha256:null}),{code:'BUSINESS_LEGACY_STATE_DENIED'})
})
test('configuration v1 cannot supply mandatory business anchor; mixed keys and missing scope rejected',async t=>{
 const h=await harness(t),cfg=h.cfg
 const {businessStreams,...v1}=cfg;json(h.configPath,{...v1,version:1});expect(await h.call('check'),503,'ANCHOR_CONFIG_INVALID')
 const newCfg=structuredClone(cfg);newCfg.businessStreams[0].checkpointKeyHex=newCfg.streams[0].checkpointKeyHex;json(h.configPath,newCfg)
 expect(await h.call('check'),503,'ANCHOR_CONFIG_INVALID')
 const incomplete=structuredClone(cfg);incomplete.businessStreams.shift();json(h.configPath,incomplete)
 expect(await h.call('check'),503,'ANCHOR_CONFIG_INVALID')
})
test('mandatory business witness cannot come from document stream or be omitted',async t=>{
 const h=await harness(t),old=h.cfg.businessStreams[0].minimumReceiptPath
 h.cfg.businessStreams[0].minimumReceiptPath=h.cfg.streams[0].minimumReceiptPath;json(h.configPath,h.cfg)
 expect(await h.call('check'),503,'ANCHOR_WITNESS_INVALID')
 h.cfg.businessStreams[0].minimumReceiptPath=old;json(h.configPath,h.cfg);unlinkSync(old)
 expect(await h.call('check'),503,'ANCHOR_CONFIG_INVALID')
})
test('identical business keys in separate tenant scope are independent, actual reservation and audit streams',async t=>{
 const h=await harness(t);await h.flow()
 const second={...structuredClone(reference),scope:otherBusinessScope}
 await h.business().provision(second,{expectedReferenceSha256:null})
 const proofId=randomUUID(),approvalId=randomUUID(),result=simulatedPass(original)
 await h.business().transact(otherBusinessScope,async tx=>{
  const b=await tx.assess({client:h.dbClient,proofId,reportBytes:result.evidence.reportBytes,technicalStatus:result.status,inputSha256:result.inputSha256,reportSha256:result.reportSha256})
  assert.equal(b.summary.status,'MATCHED',JSON.stringify(b.summary))
  const r={summary:b.summary,proofId,caseId:otherScope.caseId,documentId:otherScope.documentId,approvalId,proofEventHash:rnd(),approvalEventHash:rnd()}
  await tx.reserve(r);tx.assertReservation(r)
  assert.throws(()=>tx.assertReservation({...r,approvalId:randomUUID()}),{code:'BUSINESS_RESERVATION_MISSING'})
  assert.throws(()=>tx.assertReservation({...r,approvalEventHash:rnd()}),{code:'BUSINESS_RESERVATION_MISSING'})
 })
 assert.equal(h.seq(),2);assert.equal(h.seq(4),2);assert.notEqual(h.receipt(h.specs[3]).checkpoint.head,h.receipt(h.specs[4]).checkpoint.head)
})
test('business event namespace rejects cross-scope, ordinary and document transitions or skipping genesis',()=>{
 const key=randomBytes(32),base={entries:[],head:ZERO},q=businessScopeHash(businessScope)
 for(const [name,type,id,valid] of [[businessTenant,'PETRAPLAN_BUSINESS_REFERENCE_PROVISIONED',q,true],
 [businessTenant,'PETRAPLAN_BUSINESS_REFERENCE_PROVISIONED','foreign',false],
 [businessTenant,'PETRAPLAN_BUSINESS_RESERVATION_CREATED',q,false],
 [businessTenant,'PETRAPLAN_APPROVED',q,false],[businessTenant,'QUESTION_CREATED',q,false],
 [tenant,'PETRAPLAN_BUSINESS_REFERENCE_PROVISIONED',q,false],['ordinary','PETRAPLAN_BUSINESS_REFERENCE_PROVISIONED',q,false]]){
  const body={sequence:1,previous:ZERO,type,questionId:id,revision:1,recordSha256:H},event={...body,sha256:digest(body)}
  assert.equal(validExtension(signBridgeCheckpoint(base,name,key),signBridgeCheckpoint({entries:[event],head:event.sha256},name,key),event),valid)
 }
})
test('validation binds every historical reservation and complete current state',async t=>{
 const h=await harness(t);await h.flow();const state=h.decode()
 for(const change of [s=>{s.reservations[0].approvalId=randomUUID()},s=>{s.reference.revision++},s=>{s.events.pop()},s=>{s.reservations=[]},s=>{s.events[0].data.stateSha256=rnd()}]){
  const altered=structuredClone(state);change(altered);assert.throws(()=>verifyBusinessHistory(altered),{code:'BUSINESS_STATE_TAMPERED'})
 }
})
test('new invoice number but reused order is blocked even with different original bytes',async t=>{
 const h=await harness(t);await h.flow()
 const changed=Buffer.from(original.toString().replace('E2E-INV-CII','E2E-INV-NEW'))
 await h.control.provision(scope2,changed);h.blob=new Blob([changed])
 const r=await h.call('check',{},args2);expect(r,200);assert.equal(r.effectiveStatus,'BLOCKED')
 assert.ok(r.business.codes.includes('ORDER_ALREADY_REFERENCED'))
 assert.ok(!r.business.codes.includes('POSSIBLE_DUPLICATE_BYTES'));assert.ok(!r.business.codes.includes('POSSIBLE_DUPLICATE_NUMBER'))
})
test('same invoice number but another trusted order is blocked independently of order or bytes',async t=>{
 const h=await harness(t);await h.flow()
 const changed=Buffer.from(original.toString().replace('E2E-PO-CII','E2E-PO-UBL'))
 await h.control.provision(scope2,changed);h.blob=new Blob([changed])
 const r=await h.call('check',{},args2);expect(r,200);assert.equal(r.effectiveStatus,'BLOCKED')
 assert.ok(r.business.codes.includes('POSSIBLE_DUPLICATE_NUMBER'))
 assert.ok(!r.business.codes.includes('ORDER_ALREADY_REFERENCED'));assert.ok(!r.business.codes.includes('POSSIBLE_DUPLICATE_BYTES'))
})
test('different invoice and different verified order can still complete the anchored workflow',async t=>{
 const h=await harness(t);await h.flow()
 const changed=Buffer.from(original.toString().replace('E2E-INV-CII','E2E-INV-NEW').replace('E2E-PO-CII','E2E-PO-UBL'))
 await h.control.provision(scope2,changed);h.blob=new Blob([changed])
 const {c,a,p}=await h.flow(args2);expect(await h.package(c,a,p,args2),200)
 assert.equal(h.seq(),3);assert.equal(h.seq(0),4);assert.equal(h.seq(1),4);assert.equal(h.decode().reservations.length,2)
})
test('strict factory rejects nested data roots and a missing explicit anchor',async t=>{
 const h=await harness(t);assert.throws(()=>durableLocalBusinessFromEnv({...h.env,MILA_PETRAPLAN_CONTEXT_ROOT:join(h.ledgerRoot,'nested')}),{code:'BUSINESS_STORE_NOT_CONFIGURED'})
 assert.throws(()=>makeBusinessStore({root:h.contextRoot,keyHex:h.ctxKey,requireAnchor:true}),{code:'ANCHOR_NOT_CONFIGURED'})
})
