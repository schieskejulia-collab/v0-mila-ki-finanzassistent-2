import {test,after} from 'node:test'
import assert from 'node:assert/strict'
import {mkdtempSync,mkdirSync,writeFileSync,readFileSync,copyFileSync,renameSync,unlinkSync,symlinkSync,existsSync,rmSync,chmodSync,readdirSync,readlinkSync} from 'node:fs'
import {tmpdir} from 'node:os'
import {join,resolve} from 'node:path'
import {generateKeyPairSync,randomBytes,randomUUID,hkdfSync,createDecipheriv} from 'node:crypto'
import {spawnSync,execFileSync} from 'node:child_process'
import {fileURLToPath} from 'node:url'
import {DatabaseSync} from 'node:sqlite'
import {fixture,scope,reference,setupOrigin,disposePki} from './origin-test-support.mjs'
import {setupControl,setupArchive} from './control-test-support.mjs'
import {petraPlanAnchorStream,durableBusinessAnchorFromEnv,durablePetraPlanAnchorFromEnv} from '../lib/mila-core/petraplan-durable-anchor.mjs'
import {proofScopeHash,makeProofLedger} from '../lib/mila-core/petraplan-proof-ledger.mjs'
import {makePetraPlanReviewHandler,recoverableLocalLedgerFromEnv} from '../lib/mila-core/petraplan-review.mjs'
import {businessScopeHash,petraPlanBusinessAnchorStream,verifyBusinessHistory} from '../lib/mila-core/petraplan-business-commitment.mjs'
import {makeBusinessStore,recoverableLocalBusinessFromEnv} from '../lib/mila-core/petraplan-business-store.mjs'
import {createBridgeAnchorClient} from '../lib/mila-core/bridge-anchor-client.mjs'
import {signBridgeCheckpoint} from '../lib/mila-core/bridge-checkpoint.mjs'
import {ZERO,digest,verifyAnchorReceipt,validExtension,receiptHash} from '../lib/mila-core/bridge-anchor-protocol.mjs'
import {sha256} from '../lib/mila-core/petraplan-local-runner.mjs'
import {localArchiveFromEnv} from '../lib/mila-core/petraplan-archive.mjs'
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
 const home=mkdtempSync(join(tmpdir(),'pp14-'));t.after(()=>rmSync(home,{recursive:true,force:true}))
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
 const business=()=>recoverableLocalBusinessFromEnv(env)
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
  blob:new Blob([original]),actor:actorId,inspect:simulatedPass,downloads:0,ledger:()=>recoverableLocalLedgerFromEnv(env)}
 h.docDir=join(ledgerRoot,proofScopeHash(scope));h.journal=join(h.docDir,'journal.json');h.docPending=join(h.docDir,'pending.json');h.docLock=join(h.docDir,'write.lock')
 h.stateDir=join(contextRoot,businessScopeHash(businessScope));h.statePath=join(h.stateDir,'state.json');h.businessPending=join(h.stateDir,'pending.json');h.businessLock=join(h.stateDir,'tenant.lock')
 h.decode=()=>{ // Test-only verification of the private ciphertext, using ephemeral fixture key.
  const rec=JSON.parse(readFileSync(h.statePath,'utf8')),hash=businessScopeHash(businessScope)
  const key=Buffer.from(hkdfSync('sha256',Buffer.from(ctxKey,'hex'),Buffer.from(hash,'hex'),Buffer.from('mila-petraplan-business-v2:encryption'),32))
  const dec=createDecipheriv('aes-256-gcm',key,Buffer.from(rec.iv,'hex'));dec.setAAD(Buffer.from('mila-petraplan-business-v2:'+hash));dec.setAuthTag(Buffer.from(rec.tag,'hex'))
  return JSON.parse(Buffer.concat([dec.update(Buffer.from(rec.payload,'base64')),dec.final()]).toString())
 }
 h.disable=()=>renameSync(serviceConfigPath,serviceConfigPath+'.disabled')
 h.enable=()=>renameSync(serviceConfigPath+'.disabled',serviceConfigPath)
 h.seq=(i=3)=>receipt(specs[i]).checkpoint.sequence
 h.blobs=new Map();h.download=async path=>{h.downloads++;return h.blobs.get(path)??h.blob}
 h.handler=()=>makePetraPlanReviewHandler({enabled:()=>true,authenticate:async()=>({client:dbClient,user:{id:h.actor},error:null}),ledger:()=>h.ledger(),business:()=>h.business(),origin:control.createStore,requireOrigin:true,downloadObject:path=>h.download(path),inspect:b=>h.inspect(b)})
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
 h.witness=(i)=>{const r=receipt(specs[i]);json(specs[i].minimumReceiptPath,r);return r}
 h.recoverDoc=(options={})=>recoverableLocalLedgerFromEnv(env).recover(scope,{maintenanceConfirmed:true,...options})
 h.recoverBiz=(options={})=>recoverableLocalBusinessFromEnv(env).recover(businessScope,{maintenanceConfirmed:true,...options})
 h.wrapLedger=(advance)=>()=>{const anchor=durablePetraPlanAnchorFromEnv(env);return makeProofLedger({
  root:ledgerRoot,keyHex:ledgerKey,archive:localArchiveFromEnv(env),requireArchive:true,archiveOnly:true,encryptJournal:true,tenantKeys:true,
  requireBusiness:true,requireOrigin:true,anchor:{...anchor,advance:(...args)=>advance(anchor,...args)},requireAnchor:true,recoverable:true})}
 h.wrapBusiness=(advance)=>()=>{const anchor=durableBusinessAnchorFromEnv(env);return makeBusinessStore({
  root:contextRoot,keyHex:ctxKey,anchor:{...anchor,advance:(...args)=>advance(anchor,...args)},requireAnchor:true,recoverable:true})}
 h.restoreFactories=()=>{h.ledger=()=>recoverableLocalLedgerFromEnv(env);h.business=()=>recoverableLocalBusinessFromEnv(env)}
 return h
}
const outage=()=>{throw Object.assign(Error('ANCHOR_UNAVAILABLE'),{code:'ANCHOR_UNAVAILABLE'})}
const committedThenFail=(real,...args)=>{assert.equal(real.advance(...args),true);return outage()}
const byType=type=>(real,...args)=>args[3].type===type?committedThenFail(real,...args):real.advance(...args)
const ready=async(recover)=>{const p=await recover();assert.equal(p.status,'PROMOTE_COMMITTED',JSON.stringify(p));assert.equal(p.witnessMatches,true);return p}
const apply=(recover,p)=>recover({action:'apply',expectedPlanSha256:p.planSha256})
const checkNoRelease=p=>{assert.equal(p.releaseAllowed,false);assert.equal(p.execution,'not_executed')}
const hold=async(recover,status)=>{const p=await recover();assert.equal(p.status,status,JSON.stringify(p));checkNoRelease(p);await assert.rejects(apply(recover,p),{code:'RECOVERY_HOLD'});return p}

test('actual V0.14 strict route factories complete normal anchored encrypted workflow with no pending files',async t=>{
 const h=await harness(t),{c,a,p}=await h.flow();expect(await h.package(c,a,p),200)
 assert.equal(h.seq(),2);assert.equal(h.seq(0),4)
 assert.deepEqual(readdirSync(h.docDir),['journal.json']);assert.deepEqual(readdirSync(h.stateDir),['state.json'])
 assert.equal((await h.recoverDoc()).status,'CLEAN');assert.equal((await h.recoverBiz()).status,'CLEAN')
})
test('committed CHECK_STARTED retained on ambiguous response; exact independently retained witness and confirmed plan required',async t=>{
 const h=await harness(t);h.ledger=h.wrapLedger(committedThenFail)
 expect(await h.call('check'),503,'ANCHOR_UNAVAILABLE');assert.equal(h.seq(0),1)
 assert.equal(existsSync(h.docPending),true);assert.equal(existsSync(h.journal),false)
 assert.equal(JSON.parse(readFileSync(h.docPending,'utf8')).version,3)
 h.restoreFactories();expect(await h.call('check'),503,'RECOVERY_REQUIRED')
 await hold(h.recoverDoc,'WITNESS_REQUIRED')
 h.witness(0);const p=await ready(h.recoverDoc)
 await assert.rejects(h.recoverDoc({action:'apply',expectedPlanSha256:rnd()}),{code:'RECOVERY_PLAN_CHANGED'})
 await assert.rejects(h.recoverDoc({maintenanceConfirmed:false}),{code:'RECOVERY_CONFIRMATION_REQUIRED'})
 const bytes=readFileSync(h.docPending),r=await apply(h.recoverDoc,p);checkNoRelease(r);assert.equal(r.status,'RECOVERED')
 assert.equal(r.restored,true);assert.deepEqual(readFileSync(h.journal),bytes)
 assert.equal(h.seq(0),1);assert.equal(existsSync(h.docPending),false)
 await h.check();assert.equal(h.seq(0),3)
})
test('proved committed reservation recovers without clearing duplicate keys or fabricating a document packet',async t=>{
 const h=await harness(t),c=await h.check(),a=await h.approve(c);expect(a,200)
 h.business=h.wrapBusiness(committedThenFail)
 expect(await h.prepare(c,a),503,'ANCHOR_UNAVAILABLE');assert.equal(h.seq(),2);assert.equal(h.seq(0),3)
 const old=readFileSync(h.statePath),candidate=readFileSync(h.businessPending)
 assert.notDeepEqual(candidate,old);assert.equal(JSON.parse(candidate.toString()).version,2)
 h.restoreFactories()
 expect(await h.call('check',{},args2),503,'RECOVERY_REQUIRED')
 h.witness(3);const p=await ready(h.recoverBiz);const r=await apply(h.recoverBiz,p);checkNoRelease(r)
 assert.deepEqual(readFileSync(h.statePath),candidate);assert.equal(h.seq(),2);assert.equal(h.decode().reservations.length,1)
 const duplicate=await h.call('check',{},args2);expect(duplicate,200);assert.equal(duplicate.effectiveStatus,'BLOCKED')
 assert.ok(duplicate.business.codes.includes('ORDER_ALREADY_REFERENCED'))
 expect(await h.prepare(c,a),409,'BUSINESS_DUPLICATE_RESERVATION')
 assert.equal(h.seq(0),3)
})
test('committed prepared packet recovers exact approval, archived packet and reservation without another write',async t=>{
 const h=await harness(t),c=await h.check(),a=await h.approve(c);expect(a,200)
 h.ledger=h.wrapLedger(byType('HANDOFF_PREPARED'))
 expect(await h.prepare(c,a),503,'ANCHOR_UNAVAILABLE');assert.equal(h.seq(),2);assert.equal(h.seq(0),4)
 h.restoreFactories();expect(await h.prepare(c,a),503,'RECOVERY_REQUIRED')
 h.witness(0);const p=await ready(h.recoverDoc);await apply(h.recoverDoc,p)
 const event=await h.ledger().transact(scope,tx=>tx.current())
 assert.equal(event.type,'HANDOFF_PREPARED');assert.equal(event.data.approvalId,a.approvalId)
 const packet=await h.package(c,a,event.data);expect(packet,200)
 assert.deepEqual(Buffer.from(JSON.parse(packet.packetText).originalBase64,'base64'),original)
 assert.equal(h.seq(),2);assert.equal(h.seq(0),4)
})
test('proof archive missing or changed after a committed candidate prevents recovery',async t=>{
 const h=await harness(t);h.ledger=h.wrapLedger(byType('CHECK_RECORDED'))
 expect(await h.call('check'),503,'ANCHOR_UNAVAILABLE')
 assert.equal(h.seq(0),2)
 const current=readFileSync(h.journal),pending=readFileSync(h.docPending),dir=join(h.archive.root,proofScopeHash(scope))
 const p=join(dir,readdirSync(dir).find(n=>n.startsWith('proof-')))
 unlinkSync(p);h.restoreFactories();h.witness(0)
 await hold(h.recoverDoc,'HOLD_EVIDENCE_INVALID')
 assert.deepEqual(readFileSync(h.journal),current);assert.deepEqual(readFileSync(h.docPending),pending)
})
test('candidate staged before CAS, old state still exact: hold and never restore old approval automatically',async t=>{
 const h=await harness(t),c=await h.check()
 const old=readFileSync(h.journal);h.ledger=h.wrapLedger(()=>outage())
 expect(await h.approve(c),503,'ANCHOR_UNAVAILABLE');assert.equal(h.seq(0),2)
 h.restoreFactories();h.witness(0);await hold(h.recoverDoc,'HOLD_UNCOMMITTED')
 assert.deepEqual(readFileSync(h.journal),old);assert.equal(existsSync(h.docPending),true)
 expect(await h.approve(c),503,'RECOVERY_REQUIRED')
})
test('ciphertext alteration or symlink pending held, no overwrite even with fresh witness',async t=>{
 const h=await harness(t);h.ledger=h.wrapLedger(committedThenFail);expect(await h.call('check'),503,'ANCHOR_UNAVAILABLE')
 h.restoreFactories();h.witness(0)
 const originalPending=readFileSync(h.docPending),env=JSON.parse(originalPending.toString()),bytes=Buffer.from(env.payload,'base64');bytes[0]^=1;env.payload=bytes.toString('base64');json(h.docPending,env)
 await hold(h.recoverDoc,'HOLD_INVALID_SNAPSHOT');assert.equal(existsSync(h.journal),false)
 const target=join(h.home,'other.json');writeFileSync(target,originalPending,{mode:0o600});unlinkSync(h.docPending);symlinkSync(target,h.docPending)
 await hold(h.recoverDoc,'HOLD_INVALID_SNAPSHOT');assert.deepEqual(readFileSync(target),originalPending)
})
test('valid older candidate from a prior stage is not a one-event continuation',async t=>{
 const h=await harness(t),c=await h.check(),old=readFileSync(h.journal);expect(await h.approve(c),200)
 writeFileSync(h.docPending,old,{mode:0o600});h.witness(0)
 await hold(h.recoverDoc,'HOLD_NOT_ONE_EXTENSION')
})
test('fresh witness denies simultaneous rollback of live anchor below the known candidate',async t=>{
 const h=await harness(t),c=await h.check(),oldDb=join(h.home,'old.sqlite')
 copyFileSync(h.db,oldDb);h.ledger=h.wrapLedger(committedThenFail);expect(await h.approve(c),503,'ANCHOR_UNAVAILABLE')
 const pending=readFileSync(h.docPending);h.restoreFactories();h.witness(0)
 copyFileSync(oldDb,h.db);chmodSync(h.db,0o600)
 await assert.rejects(h.recoverDoc(),{code:'ANCHOR_TRANSITION_DENIED'})
 assert.deepEqual(readFileSync(h.docPending),pending)
})
test('missing committed candidate is a divergent hold, never reconstructed or reset from anchor hash',async t=>{
 const h=await harness(t);h.ledger=h.wrapLedger(committedThenFail);expect(await h.call('check'),503,'ANCHOR_UNAVAILABLE')
 h.restoreFactories();h.witness(0);unlinkSync(h.docPending)
 await hold(h.recoverDoc,'HOLD_DIVERGENT')
 assert.equal(existsSync(h.journal),false)
})
const childModule=new URL('../lib/mila-core/petraplan-proof-ledger.mjs',import.meta.url).href
const anchorModule=new URL('../lib/mila-core/petraplan-durable-anchor.mjs',import.meta.url).href
const archiveModule=new URL('../lib/mila-core/petraplan-archive.mjs',import.meta.url).href
const businessModule=new URL('../lib/mila-core/petraplan-business-store.mjs',import.meta.url).href
function killDocument(h,where){
 const code=`
 import {makeProofLedger} from ${JSON.stringify(childModule)};
 import {durablePetraPlanAnchorFromEnv} from ${JSON.stringify(anchorModule)};
 import {localArchiveFromEnv} from ${JSON.stringify(archiveModule)};
 const env=process.env,scope=${JSON.stringify(scope)},real=durablePetraPlanAnchorFromEnv(env);
 const kill=()=>process.kill(process.pid,'SIGKILL');
 const anchor={...real,advance:(...v)=>{if(${JSON.stringify(where)}==='before-cas')kill();const result=real.advance(...v);if(result&&${JSON.stringify(where)}==='after-cas')kill();return result}};
 const ledger=makeProofLedger({root:env.MILA_PETRAPLAN_LEDGER_ROOT,keyHex:env.MILA_PETRAPLAN_LEDGER_KEY,archive:localArchiveFromEnv(env),
 requireArchive:true,archiveOnly:true,encryptJournal:true,tenantKeys:true,requireAnchor:true,anchor,recoverable:true});
 await ledger.transact(scope,async tx=>{await tx.begin();kill()},{create:true});
 `
 const r=spawnSync(process.execPath,['--input-type=module','-e',code],{env:{...process.env,...h.env},timeout:15000,encoding:'utf8'})
 assert.equal(r.signal,'SIGKILL',r.stderr)
}
test('real SIGKILL after external CAS leaves durable pending and dead lock; recovery promotes without writing new event',async t=>{
 const h=await harness(t);killDocument(h,'after-cas')
 assert.equal(h.seq(0),1);assert.equal(existsSync(h.docPending),true);assert.equal(existsSync(h.docLock),true)
 expect(await h.call('check'),429,'LEDGER_BUSY')
 h.witness(0);const p=await ready(h.recoverDoc);assert.equal(p.lockStatus,'dead')
 const r=await apply(h.recoverDoc,p);assert.equal(r.staleLockCleared,true)
 assert.equal(existsSync(h.docLock),false);assert.equal(h.seq(0),1);await h.check()
})
test('real SIGKILL after successful local rename leaves only dead lock, exact state unchanged by cleanup',async t=>{
 const h=await harness(t);killDocument(h,'after-rename');const bytes=readFileSync(h.journal)
 assert.equal(existsSync(h.docPending),false);assert.equal(existsSync(h.docLock),true)
 h.witness(0);const p=await h.recoverDoc();assert.equal(p.status,'CLEAR_STALE_LOCK');assert.equal(p.lockStatus,'dead')
 const r=await apply(h.recoverDoc,p);assert.equal(r.restored,false);assert.equal(r.staleLockCleared,true)
 assert.deepEqual(readFileSync(h.journal),bytes);assert.equal(h.seq(0),1)
})
test('real SIGKILL during anchored business reference update recovers exact revision and old reservations',async t=>{
 const h=await harness(t);await h.flow()
 const next=structuredClone(reference);next.revision++
 const code=`
 import {makeBusinessStore} from ${JSON.stringify(businessModule)};
 import {durableBusinessAnchorFromEnv} from ${JSON.stringify(anchorModule)};
 const env=process.env,real=durableBusinessAnchorFromEnv(env);
 const anchor={...real,advance:(...v)=>{const result=real.advance(...v);if(result)process.kill(process.pid,'SIGKILL');return result}};
 const store=makeBusinessStore({root:env.MILA_PETRAPLAN_CONTEXT_ROOT,keyHex:env.MILA_PETRAPLAN_CONTEXT_KEY,anchor,requireAnchor:true,recoverable:true});
 await store.provision(${JSON.stringify(next)},{expectedReferenceSha256:${JSON.stringify(h.version.referenceSha256)}});
 `
 const r=spawnSync(process.execPath,['--input-type=module','-e',code],{env:{...process.env,...h.env},timeout:15000,encoding:'utf8'})
 assert.equal(r.signal,'SIGKILL',r.stderr);assert.equal(h.seq(),3);assert.equal(existsSync(h.businessLock),true)
 h.witness(3);const p=await ready(h.recoverBiz);assert.equal(p.lockStatus,'dead');await apply(h.recoverBiz,p)
 const state=h.decode();assert.equal(state.reference.revision,2);assert.equal(state.reservations.length,1);assert.equal(h.seq(),3)
})
test('live process lock is never removed by recovery, and legacy unknown lock is held',async t=>{
 const h=await harness(t);await h.check()
 let enter,release;const entered=new Promise(r=>enter=r),wait=new Promise(r=>release=r)
 const task=h.ledger().transact(scope,async()=>{enter();await wait})
 await entered
 try{const p=await h.recoverDoc();assert.equal(p.status,'HOLD_LIVE_LOCK');await assert.rejects(apply(h.recoverDoc,p),{code:'RECOVERY_LOCK_NOT_DEAD'});assert.equal(existsSync(h.docLock),true)}
 finally{release();await task}
 writeFileSync(h.docLock,'previous-version-unknown-lock\n',{mode:0o600})
 const p=await h.recoverDoc();assert.equal(p.status,'HOLD_UNKNOWN_LOCK');await assert.rejects(apply(h.recoverDoc,p),{code:'RECOVERY_LOCK_NOT_DEAD'})
 assert.equal(existsSync(h.docLock),true)
})
test('exclusive recovery gate and unknown historical temp prevent normal writes or automatic repair',async t=>{
 const h=await harness(t);await h.check()
 const gate=join(h.docDir,'recovery.lock');writeFileSync(gate,'occupied',{mode:0o600})
 expect(await h.call('check'),503,'RECOVERY_REQUIRED');await assert.rejects(h.recoverDoc(),{code:'RECOVERY_BUSY'})
 unlinkSync(gate);const tmp=join(h.docDir,'tmp-older');writeFileSync(tmp,'unknown',{mode:0o600})
 expect(await h.call('check'),503,'RECOVERY_REQUIRED');await hold(h.recoverDoc,'HOLD_UNRECOGNIZED_FILES')
})
test('offline CLI requires explicit confirmation, exact plan hash, uses real factories and never reveals plaintext',async t=>{
 const h=await harness(t);h.ledger=h.wrapLedger(committedThenFail);expect(await h.call('check'),503,'ANCHOR_UNAVAILABLE');h.witness(0)
 const scopePath=join(h.home,'scope.json');json(scopePath,scope)
 const cli=fileURLToPath(new URL('../tools/petraplan-recover-local.mjs',import.meta.url))
 const run=(...args)=>spawnSync(process.execPath,[cli,...args],{env:{...process.env,...h.env},encoding:'utf8',timeout:15000})
 assert.equal(run('inspect','document',scopePath).status,1)
 const check=run('inspect','document',scopePath,'--confirmed-offline-maintenance');assert.equal(check.status,0,check.stderr)
 const p=JSON.parse(check.stdout);assert.equal(p.status,'PROMOTE_COMMITTED');assert.ok(!check.stdout.includes(scope.actorId));assert.ok(!check.stdout.includes(h.ledgerKey))
 assert.equal(run('apply','document',scopePath,'--confirmed-offline-maintenance',rnd()).status,1)
 const result=run('apply','document',scopePath,'--confirmed-offline-maintenance',p.planSha256)
 assert.equal(result.status,0,result.stderr);assert.equal(JSON.parse(result.stdout).status,'RECOVERED');assert.equal(h.seq(0),1)
})
test('witness set captures all five signed streams without replacing independent minimum receipts or claiming atomicity',async t=>{
 const h=await harness(t);await h.flow()
 const cli=fileURLToPath(new URL('../tools/petraplan-witness-set.mjs',import.meta.url))
 const run=(...args)=>spawnSync(process.execPath,[cli,...args],{env:{...process.env,...h.env},encoding:'utf8',timeout:30000})
 const target=join(h.home,'witness-copy'),min=h.specs.map(s=>readFileSync(s.minimumReceiptPath))
 assert.equal(run('capture',target).status,1);assert.equal(run('capture',join(h.contextRoot,'not-independent'),'--confirmed-offline-maintenance').status,1)
 const capture=run('capture',target,'--confirmed-offline-maintenance');assert.equal(capture.status,0,capture.stderr)
 const result=JSON.parse(capture.stdout);assert.equal(result.streams,5);assert.equal(result.atomicSnapshot,false);assert.equal(result.releaseAllowed,false)
 const verify=run('verify',target);assert.equal(verify.status,0,verify.stderr);const verified=JSON.parse(verify.stdout)
 assert.equal(verified.signatureValid,true);assert.equal(verified.latestVerified,false);assert.equal(verified.setSha256,result.setSha256)
 assert.equal(run('capture',target,'--confirmed-offline-maintenance').status,1)
 assert.deepEqual(h.specs.map(s=>readFileSync(s.minimumReceiptPath)),min)
 const manifest=JSON.parse(readFileSync(join(target,'manifest.json')))
 assert.equal(manifest.entries.find(e=>e.tenant===tenant).sequence,h.seq(0))
 assert.equal(manifest.entries.find(e=>e.tenant===businessTenant).sequence,h.seq())
 const extra=join(target,'unexpected');json(extra,{})
 assert.equal(run('verify',target).status,1);unlinkSync(extra)
 const receiptPath=join(target,tenant+'.json'),originalReceipt=readFileSync(receiptPath)
 copyFileSync(join(target,businessTenant+'.json'),receiptPath)
 assert.equal(run('verify',target).status,1);writeFileSync(receiptPath,originalReceipt)
 manifest.entries.pop();json(join(target,'manifest.json'),manifest)
 assert.equal(run('verify',target).status,1)
})
test('offline witness verification rejects a saved receipt set below a newly retained signed floor',async t=>{
 const h=await harness(t)
 const {capturePetraPlanWitnessSet,verifyPetraPlanWitnessSet}=await import('../lib/mila-core/petraplan-durable-anchor.mjs')
 const target=join(h.home,'witness-copy')
 capturePetraPlanWitnessSet(h.env,{destination:target,maintenanceConfirmed:true})
 await h.check();h.witness(0)
 assert.throws(()=>verifyPetraPlanWitnessSet(h.env,{destination:target}),{code:'RECOVERY_WITNESS_SET_INVALID'})
})

const quarantine=h=>{const p=join(h.home,'quarantine');mkdirSync(p,{mode:0o700});return p}
const resolutionOptions=(action,q,p)=>({action,quarantineRoot:q,...(p?{expectedPlanSha256:p.planSha256}:{})})
const abortInspect=(recover,q)=>recover(resolutionOptions('inspect-abort',q))
const abortApply=(recover,q,p)=>recover(resolutionOptions('abort',q,p))
function capsule(q,r){
 const path=join(q,r.capsuleName),bytes=readFileSync(path)
 assert.equal(sha256(bytes),r.capsuleSha256);return {path,bytes,value:JSON.parse(bytes)}
}
const verifyCapsule=(recover,q,p,r)=>recover({...resolutionOptions('verify-capsule',q,p),expectedCapsuleSha256:r.capsuleSha256})
test('V0.15 CLI aborts only uncommitted approval with exact current witness, explicit plan, and verifiable encrypted capsule',async t=>{
 const h=await harness(t),c=await h.check(),q=quarantine(h)
 h.ledger=h.wrapLedger(()=>outage());expect(await h.approve(c),503,'ANCHOR_UNAVAILABLE')
 h.restoreFactories();assert.equal((await abortInspect(h.recoverDoc,q)).status,'WITNESS_REQUIRED')
 h.witness(0);const old=readFileSync(h.journal),pending=readFileSync(h.docPending)
 const scopePath=join(h.home,'scope.json');json(scopePath,scope)
 const cli=fileURLToPath(new URL('../tools/petraplan-recover-local.mjs',import.meta.url))
 const run=(action,...tail)=>spawnSync(process.execPath,[cli,action,'document',scopePath,'--confirmed-offline-maintenance',...tail],{env:{...process.env,...h.env},encoding:'utf8',timeout:15000})
 const inspect=run('inspect-abort',q);assert.equal(inspect.status,0,inspect.stderr)
 const p=JSON.parse(inspect.stdout);assert.equal(p.status,'ABORT_UNCOMMITTED')
 assert.equal(run('abort',q,rnd()).status,1);assert.deepEqual(readFileSync(h.docPending),pending)
 const result=run('abort',q,p.planSha256);assert.equal(result.status,0,result.stderr)
 const r=JSON.parse(result.stdout);assert.equal(r.status,'ABORTED_UNCOMMITTED');checkNoRelease(r)
 assert.equal(r.anchoredStateChanged,false);assert.equal(h.seq(0),2);assert.equal(existsSync(h.docPending),false)
 assert.deepEqual(readFileSync(h.journal),old)
 const saved=capsule(q,r);assert.deepEqual(Buffer.from(saved.value.pendingCiphertext,'base64'),pending)
 assert.deepEqual(Buffer.from(saved.value.currentCiphertext,'base64'),old)
 assert.equal(verifyAnchorReceipt(saved.value.signedAnchorReceipt,tenant,h.publicKey),true)
 assert.equal(receiptHash(saved.value.signedAnchorReceipt),p.anchorReceiptSha256)
 assert.equal((await h.ledger().transact(scope,tx=>tx.current())).type,'CHECK_RECORDED')
 // A later explicit human approval is a NEW action, not recovery replay.
 expect(await h.approve(c),200);assert.equal(h.seq(0),3)
 h.disable();const v=run('verify-capsule',q,p.planSha256,r.capsuleSha256)
 assert.equal(v.status,0,v.stderr);const verified=JSON.parse(v.stdout)
 assert.equal(verified.signatureValid,true);assert.equal(verified.latestVerified,false);assert.equal(verified.resolutionExecutionVerified,false)
 assert.ok(!result.stdout.includes(h.ledgerKey));assert.ok(!result.stdout.includes(scope.actorId))
 writeFileSync(saved.path,Buffer.concat([saved.bytes,Buffer.from(' ')]))
 assert.equal(run('verify-capsule',q,p.planSha256,r.capsuleSha256).status,1)
 h.enable()
})
test('V0.15 cancels uncommitted business reference revision without losing an existing anchored reservation',async t=>{
 const h=await harness(t),q=quarantine(h);await h.flow()
 const current=readFileSync(h.statePath),reference2=structuredClone(reference);reference2.revision++
 await assert.rejects(h.wrapBusiness(()=>outage())().provision(reference2,{expectedReferenceSha256:h.version.referenceSha256}),{code:'ANCHOR_UNAVAILABLE'})
 h.witness(3);const p=await abortInspect(h.recoverBiz,q);assert.equal(p.status,'ABORT_UNCOMMITTED')
 const r=await abortApply(h.recoverBiz,q,p);checkNoRelease(r);assert.equal(h.seq(),2)
 assert.deepEqual(readFileSync(h.statePath),current);assert.equal(h.decode().reference.revision,1);assert.equal(h.decode().reservations.length,1)
 const v=await verifyCapsule(h.recoverBiz,q,p,r);assert.equal(v.signatureValid,true)
 const duplicate=await h.call('check',{},args2);expect(duplicate,200);assert.equal(duplicate.effectiveStatus,'BLOCKED')
})
test('V0.15 never quarantines a committed business reservation, even when operator requests abort',async t=>{
 const h=await harness(t),q=quarantine(h),c=await h.check(),a=await h.approve(c)
 h.business=h.wrapBusiness(committedThenFail);expect(await h.prepare(c,a),503,'ANCHOR_UNAVAILABLE')
 h.restoreFactories();h.witness(3);const bytes=readFileSync(h.businessPending)
 const p=await abortInspect(h.recoverBiz,q);assert.equal(p.status,'HOLD_ALREADY_COMMITTED')
 await assert.rejects(abortApply(h.recoverBiz,q,p),{code:'RECOVERY_HOLD'})
 assert.deepEqual(readFileSync(h.businessPending),bytes);assert.deepEqual(readdirSync(q),[])
 const recovery=await ready(h.recoverBiz);await apply(h.recoverBiz,recovery);assert.equal(h.decode().reservations.length,1)
})
test('V0.15 aborting only uncommitted packet does not undo separate committed business reservation or allow old approval replay',async t=>{
 const h=await harness(t),q=quarantine(h),c=await h.check(),a=await h.approve(c);expect(a,200)
 h.ledger=h.wrapLedger((real,...args)=>args[3].type==='HANDOFF_PREPARED'?outage():real.advance(...args))
 expect(await h.prepare(c,a),503,'ANCHOR_UNAVAILABLE');assert.equal(h.seq(),2);assert.equal(h.seq(0),3)
 h.restoreFactories();h.witness(0);const p=await abortInspect(h.recoverDoc,q);assert.equal(p.status,'ABORT_UNCOMMITTED')
 const state=readFileSync(h.statePath);await abortApply(h.recoverDoc,q,p)
 assert.deepEqual(readFileSync(h.statePath),state);assert.equal(h.decode().reservations.length,1);assert.equal(h.seq(),2);assert.equal(h.seq(0),3)
 expect(await h.prepare(c,a),409,'BUSINESS_DUPLICATE_RESERVATION')
})
test('V0.15 an existing mismatched resolution capsule and an unsafe destination both preserve pending and current',async t=>{
 const h=await harness(t),q=quarantine(h),c=await h.check()
 h.ledger=h.wrapLedger(()=>outage());expect(await h.approve(c),503,'ANCHOR_UNAVAILABLE');h.restoreFactories();h.witness(0)
 const pending=readFileSync(h.docPending),current=readFileSync(h.journal)
 for(const path of [h.contextRoot,h.archive.root,join(h.home,'witness'),h.home])await assert.rejects(abortInspect(h.recoverDoc,path),{code:'RECOVERY_QUARANTINE_PATH_INVALID'})
 const alias=join(h.home,'alias');symlinkSync(q,alias);await assert.rejects(abortInspect(h.recoverDoc,alias),{code:'RECOVERY_DIRECTORY_INVALID'})
 const p=await abortInspect(h.recoverDoc,q),target=join(q,'resolution-'+p.planSha256+'.json');json(target,{unrelated:true})
 await assert.rejects(abortApply(h.recoverDoc,q,p),{code:'RECOVERY_CAPSULE_CONFLICT'})
 assert.deepEqual(readFileSync(h.docPending),pending);assert.deepEqual(readFileSync(h.journal),current);assert.deepEqual(JSON.parse(readFileSync(target)),{unrelated:true})
})
test('V0.15 stale abort plan after the anchor actually commits is denied without removing pending',async t=>{
 const h=await harness(t),q=quarantine(h),c=await h.check();let later
 h.ledger=h.wrapLedger((real,...args)=>{later=()=>real.advance(...args);return outage()})
 expect(await h.approve(c),503,'ANCHOR_UNAVAILABLE');h.restoreFactories();h.witness(0)
 const p=await abortInspect(h.recoverDoc,q);assert.equal(p.status,'ABORT_UNCOMMITTED')
 assert.equal(later(),true);h.witness(0);assert.equal(h.seq(0),3)
 await assert.rejects(abortApply(h.recoverDoc,q,p),{code:'RECOVERY_HOLD'})
 assert.equal(existsSync(h.docPending),true);assert.deepEqual(readdirSync(q),[])
})
test('V0.15 real SIGKILL before CAS leaves dead normal lock, exact old witness permits safe abort and new check only explicitly',async t=>{
 const h=await harness(t),q=quarantine(h);killDocument(h,'before-cas')
 assert.equal(h.seq(0),0);assert.equal(existsSync(h.docLock),true);assert.equal(existsSync(h.docPending),true)
 const p=await abortInspect(h.recoverDoc,q);assert.equal(p.status,'ABORT_UNCOMMITTED');assert.equal(p.lockStatus,'dead')
 const r=await abortApply(h.recoverDoc,q,p);assert.equal(r.staleLockCleared,true);checkNoRelease(r)
 assert.equal(existsSync(h.docLock),false);assert.equal(existsSync(h.docPending),false);assert.equal(existsSync(h.journal),false);assert.equal(h.seq(0),0)
 assert.equal((await verifyCapsule(h.recoverDoc,q,p,r)).signatureValid,true)
 await h.check();assert.equal(h.seq(0),2)
})
test('V0.15 actual recovery interruption after capsule fsync preserves pending; clear dead gate then reuse identical capsule',async t=>{
 const h=await harness(t),q=quarantine(h),c=await h.check()
 h.ledger=h.wrapLedger(()=>outage());expect(await h.approve(c),503,'ANCHOR_UNAVAILABLE');h.restoreFactories();h.witness(0)
 const p=await abortInspect(h.recoverDoc,q),old=readFileSync(h.journal),staged=readFileSync(h.docPending)
 const code=`
 import {makeProofLedger} from ${JSON.stringify(childModule)};
 import {durablePetraPlanAnchorFromEnv} from ${JSON.stringify(anchorModule)};
 import {localArchiveFromEnv} from ${JSON.stringify(archiveModule)};
 const env=process.env,scope=${JSON.stringify(scope)},real=durablePetraPlanAnchorFromEnv(env);
 let reads=0;
 const anchor={...real,recoveryMatch:(...args)=>{const v=real.recoveryMatch(...args);if(++reads===3)process.kill(process.pid,'SIGKILL');return v}};
 const ledger=makeProofLedger({root:env.MILA_PETRAPLAN_LEDGER_ROOT,keyHex:env.MILA_PETRAPLAN_LEDGER_KEY,archive:localArchiveFromEnv(env),
 requireBusiness:true,requireOrigin:true,requireArchive:true,archiveOnly:true,encryptJournal:true,tenantKeys:true,requireAnchor:true,anchor,recoverable:true});
 await ledger.recover(scope,${JSON.stringify({...resolutionOptions('abort',q,p),maintenanceConfirmed:true})});
 `
 const child=spawnSync(process.execPath,['--input-type=module','-e',code],{env:{...process.env,...h.env},timeout:15000,encoding:'utf8'})
 assert.equal(child.signal,'SIGKILL',child.stderr)
 const savedPath=join(q,'resolution-'+p.planSha256+'.json'),saved=readFileSync(savedPath)
 const gate=join(h.docDir,'recovery.lock'),gateBytes=readFileSync(gate)
 assert.deepEqual(readFileSync(h.docPending),staged);assert.deepEqual(readFileSync(h.journal),old)
 expect(await h.approve(c),503,'RECOVERY_REQUIRED')
 const inspect=await h.recoverDoc(resolutionOptions('inspect-gate',q));assert.equal(inspect.status,'CLEAR_DEAD_GATE')
 const clear=await h.recoverDoc(resolutionOptions('clear-gate',q,inspect));assert.equal(clear.status,'GATE_CLEARED');checkNoRelease(clear)
 assert.equal(existsSync(gate),false);assert.deepEqual(Buffer.from(capsule(q,clear).value.recoveryGate,'base64'),gateBytes)
 assert.equal((await verifyCapsule(h.recoverDoc,q,inspect,clear)).signatureValid,true)
 assert.deepEqual(readFileSync(h.docPending),staged);assert.deepEqual(readFileSync(h.journal),old)
 const replan=await abortInspect(h.recoverDoc,q);assert.equal(replan.planSha256,p.planSha256)
 const r=await abortApply(h.recoverDoc,q,replan);assert.deepEqual(readFileSync(savedPath),saved);assert.equal(r.capsuleSha256,sha256(saved))
 assert.equal(h.seq(0),2);assert.equal(existsSync(h.docPending),false)
})
test('V0.15 live, foreign-boot and unstructured gates cannot be cleared; administrative lock blocks both paths',async t=>{
 const h=await harness(t),q=quarantine(h);await h.check();h.witness(0)
 const gate=join(h.docDir,'recovery.lock'),admin=join(h.docDir,'maintenance.lock')
 const fields=readFileSync('/proc/self/stat','utf8');const start=fields.slice(fields.lastIndexOf(')')+2).trim().split(/\s+/)[19]
 const lock={version:1,pid:process.pid,bootId:readFileSync('/proc/sys/kernel/random/boot_id','utf8').trim(),pidNamespace:readlinkSync('/proc/self/ns/pid'),start,token:randomUUID()}
 json(gate,lock);let p=await h.recoverDoc(resolutionOptions('inspect-gate',q));assert.equal(p.status,'HOLD_GATE_LIVE')
 await assert.rejects(h.recoverDoc(resolutionOptions('clear-gate',q,p)),{code:'RECOVERY_HOLD'})
 json(gate,{...lock,bootId:randomUUID()});p=await h.recoverDoc(resolutionOptions('inspect-gate',q));assert.equal(p.status,'HOLD_GATE_UNKNOWN')
 json(gate,{old:'legacy'});p=await h.recoverDoc(resolutionOptions('inspect-gate',q));assert.equal(p.status,'HOLD_GATE_UNKNOWN')
 unlinkSync(gate);json(admin,lock)
 expect(await h.call('check'),503,'RECOVERY_REQUIRED');await assert.rejects(h.recoverDoc(),{code:'RECOVERY_BUSY'})
 await assert.rejects(h.recoverDoc(resolutionOptions('inspect-gate',q)),{code:'RECOVERY_BUSY'})
 assert.deepEqual(readdirSync(q),[]);assert.equal(existsSync(admin),true)
})

const replacementXml=({preceding='E2E-INV-CII',number='E2E-INV-CII-R1',amount='119.00'}={})=>{
 let xml=original.toString('utf8').replace('<ram:ID>E2E-INV-CII</ram:ID>','<ram:ID>'+number+'</ram:ID>')
 if(preceding!==null)xml=xml.replace('</ram:ApplicableHeaderTradeSettlement>','<ram:InvoiceReferencedDocument><ram:IssuerAssignedID>'+preceding+'</ram:IssuerAssignedID></ram:InvoiceReferencedDocument></ram:ApplicableHeaderTradeSettlement>')
 if(amount!=='119.00')xml=xml.replaceAll('>100.00<','>200.00<').replaceAll('>19.00<','>38.00<').replaceAll('>119.00<','>'+amount+'<')
 return Buffer.from(xml)
}
function targetBytes(h,bytes){h.blobs.set(h.rows.documents[1].file_url,new Blob([bytes]))}
function resolutionArgs(flow,mode='cancel',reason='WITHDRAWN',replacement=mode==='replace'?{caseId:args2.caseId,documentId:args2.documentId}:null){
 const {c,a,p}=flow
 return {...ref(c),approvalId:a.approvalId,packetId:p.packetId,packetSha256:p.packetSha256,mode,reason,replacement}
}
const resolutionConfirm=(h,body,p)=>h.call('resolution_confirm',{...body,planSha256:p.planSha256,confirmed:true})
test('V0.16 internal cancellation requires an exact confirmed plan; keeps original packet, reservation and audit and denies all new use',async t=>{
 const h=await harness(t),old=await h.flow(),body=resolutionArgs(old)
 const originalJournal=readFileSync(h.journal),oldArchive=h.archive.path(scope,old.p.archive),archiveBytes=readFileSync(oldArchive)
 const p=await h.call('resolution_plan',body);expect(p,200);assert.equal(h.seq(),2);assert.equal(h.seq(0),4)
 expect(await h.call('resolution_confirm',{...body,planSha256:p.planSha256,confirmed:false}),400,'INVALID_REQUEST')
 expect(await resolutionConfirm(h,body,{planSha256:rnd()}),409,'RESOLUTION_PLAN_CHANGED')
 const r=await resolutionConfirm(h,body,p);expect(r,200);assert.equal(r.originalRetired,true);assert.equal(r.externalCancellationExecuted,false)
 assert.equal(h.seq(),3);assert.equal(h.seq(0),4);assert.deepEqual(readFileSync(h.journal),originalJournal);assert.deepEqual(readFileSync(oldArchive),archiveBytes)
 const state=h.decode();assert.equal(state.schema,3);assert.equal(state.reservations.length,1);assert.equal(state.changes.length,1);assert.equal(verifyBusinessHistory(state),true)
 expect(await h.package(old.c,old.a,old.p),409,'BUSINESS_RESERVATION_RETIRED')
 expect(await h.call('check'),409,'BUSINESS_RESERVATION_RETIRED');expect(await resolutionConfirm(h,body,p),409,'BUSINESS_RESERVATION_RETIRED')
 const status=await h.call('resolution_status');expect(status,200);assert.equal(status.resolutionStatus,'INTERNAL_CANCELLED')
 const duplicate=await h.call('check',{},args2);expect(duplicate,200);assert.equal(duplicate.effectiveStatus,'BLOCKED')
 assert.ok(duplicate.business.codes.includes('ORDER_ALREADY_REFERENCED'))
})
test('V0.16 replacement with exact referenced invoice and selected bytes needs new check, signed source, approval and one reservation; old history immutable',async t=>{
 const h=await harness(t),old=await h.flow(),bytes=replacementXml()
 targetBytes(h,bytes);await h.control.provision(scope2,bytes)
 const blocked=await h.call('check',{},args2);expect(blocked,200);assert.equal(blocked.effectiveStatus,'BLOCKED')
 const body=resolutionArgs(old,'replace','WRONG_DETAILS'),plan=await h.call('resolution_plan',body);expect(plan,200);assert.equal(plan.target.inputSha256,sha256(bytes))
 expect(await resolutionConfirm(h,body,plan),200)
 assert.equal((await h.call('resolution_status',{},args2)).resolutionStatus,'REPLACEMENT_REVIEW_REQUIRED')
 const before=await h.call('approve',{...ref(blocked),...affirmative},args2);expect(before,409,'BUSINESS_BLOCKED')
 const fresh=await h.check(args2);assert.equal(fresh.business.resolutionPlanSha256,plan.planSha256)
 expect(await h.call('prepare',{...ref(fresh),approvalId:old.a.approvalId},args2),409,'APPROVAL_REQUIRED')
 const a=await h.approve(fresh,args2);expect(a,200)
 const p=await h.prepare(fresh,a,args2);expect(p,200);const packet=await h.package(fresh,a,p,args2);expect(packet,200)
 assert.deepEqual(Buffer.from(JSON.parse(packet.packetText).originalBase64,'base64'),bytes)
 const state=h.decode();assert.equal(state.reservations.length,2);assert.equal(state.changes.length,1);assert.equal(state.reservations[0].orderKey,state.reservations[1].orderKey)
 assert.notEqual(state.reservations[0].invoiceKey,state.reservations[1].invoiceKey);assert.equal(verifyBusinessHistory(state),true)
 assert.equal(h.seq(),4);assert.equal((await h.call('resolution_status',{},args2)).resolutionStatus,'REPLACEMENT_RESERVED')
 expect(await h.package(old.c,old.a,old.p),409,'BUSINESS_RESERVATION_RETIRED')
 const again=await h.call('check',{},args2);expect(again,200);assert.equal(again.effectiveStatus,'BLOCKED')
 const tampered=structuredClone(state);tampered.changes[0].plan.target.inputSha256=rnd();assert.throws(()=>verifyBusinessHistory(tampered),{code:'BUSINESS_STATE_TAMPERED'})
 const removed=structuredClone(state);removed.reservations.shift();assert.throws(()=>verifyBusinessHistory(removed),{code:'BUSINESS_STATE_TAMPERED'})
})
test('V0.16 replacement with selected bytes but wrong preceding invoice reference remains blocked',async t=>{
 const h=await harness(t),old=await h.flow(),bytes=replacementXml({preceding:'OTHER-INVOICE'})
 targetBytes(h,bytes);await h.control.provision(scope2,bytes)
 const body=resolutionArgs(old,'replace','WRONG_DETAILS'),p=await h.call('resolution_plan',body);expect(p,200);expect(await resolutionConfirm(h,body,p),200)
 const c=await h.call('check',{},args2);expect(c,200);assert.equal(c.effectiveStatus,'BLOCKED');assert.ok(c.business.codes.includes('CORRECTION_BINDING_CONFLICT'))
 expect(await h.approve(c,args2),409,'BUSINESS_BLOCKED');assert.equal(h.decode().reservations.length,1)
})
test('V0.16 selected replacement changed after preview or after decision cannot be substituted',async t=>{
 const h=await harness(t),old=await h.flow(),bytes=replacementXml()
 targetBytes(h,bytes)
 const body=resolutionArgs(old,'replace','WRONG_DETAILS'),p=await h.call('resolution_plan',body);expect(p,200)
 const newer=replacementXml({number:'DIFFERENT-NEW-NUMBER'});targetBytes(h,newer)
 expect(await resolutionConfirm(h,body,p),409,'RESOLUTION_PLAN_CHANGED');assert.equal(h.decode().schema,2)
 targetBytes(h,bytes);expect(await resolutionConfirm(h,body,p),200)
 targetBytes(h,newer);await h.control.provision(scope2,newer)
 const c=await h.call('check',{},args2);expect(c,200);assert.ok(c.business.codes.includes('CORRECTION_BINDING_CONFLICT'));assert.equal(c.effectiveStatus,'BLOCKED')
})
test('V0.16 foreign target and wrong original packet hash are denied before any decision',async t=>{
 const h=await harness(t),old=await h.flow()
 const body=resolutionArgs(old,'replace','WRONG_DETAILS',{caseId:otherScope.caseId,documentId:otherScope.documentId})
 expect(await h.call('resolution_plan',body),404,'DOCUMENT_NOT_IN_SCOPE')
 expect(await h.call('resolution_plan',{...resolutionArgs(old),packetSha256:rnd()}),409,'STALE_PACKAGE')
 assert.equal(h.seq(),2);assert.equal(h.decode().schema,2)
})
test('V0.16 new reference revision invalidates prior plan; amount-changing correction requires new verified reference and fresh signed evidence',async t=>{
 const h=await harness(t),old=await h.flow(),bytes=replacementXml({amount:'238.00'})
 targetBytes(h,bytes)
 const body=resolutionArgs(old,'replace','WRONG_AMOUNT'),before=await h.call('resolution_plan',body);expect(before,200)
 const next=structuredClone(reference);next.revision++;next.orders.find(o=>o.id==='E2E-PO-CII').amount='238'
 const rev=await h.business().provision(next,{expectedReferenceSha256:h.version.referenceSha256})
 expect(await resolutionConfirm(h,body,before),409,'RESOLUTION_PLAN_CHANGED')
 const p=await h.call('resolution_plan',body);expect(p,200);expect(await resolutionConfirm(h,body,p),200)
 await h.control.provision(scope2,bytes,{refHash:rev.referenceSha256})
 const c=await h.check(args2);assert.equal(c.business.amount,'238')
 const a=await h.approve(c,args2);expect(a,200);const prepared=await h.prepare(c,a,args2);expect(prepared,200)
 assert.deepEqual(h.decode().reservations.map(r=>r.amount),['119','238'])
})
test('V0.16 committed cancellation with interrupted response is recovered via exact witness; no replay and old packet stays retired',async t=>{
 const h=await harness(t),old=await h.flow(),body=resolutionArgs(old)
 const p=await h.call('resolution_plan',body);expect(p,200);h.business=h.wrapBusiness(committedThenFail)
 expect(await resolutionConfirm(h,body,p),503,'ANCHOR_UNAVAILABLE')
 assert.equal(h.seq(),3);assert.equal(h.decode().schema,2);h.restoreFactories();expect(await h.call('resolution_status'),503,'RECOVERY_REQUIRED')
 h.witness(3);const recovery=await ready(h.recoverBiz);await apply(h.recoverBiz,recovery)
 assert.equal(h.decode().changes.length,1);assert.equal(h.seq(),3);assert.equal((await h.call('resolution_status')).resolutionStatus,'INTERNAL_CANCELLED')
 expect(await h.package(old.c,old.a,old.p),409,'BUSINESS_RESERVATION_RETIRED')
})
test('V0.16 uncommitted cancellation is not a decision; V0.15 abort keeps original reservation and original packet intact',async t=>{
 const h=await harness(t),old=await h.flow(),body=resolutionArgs(old),q=quarantine(h)
 const p=await h.call('resolution_plan',body);expect(p,200);h.business=h.wrapBusiness(()=>outage())
 expect(await resolutionConfirm(h,body,p),503,'ANCHOR_UNAVAILABLE');assert.equal(h.seq(),2);h.restoreFactories();h.witness(3)
 const ap=await abortInspect(h.recoverBiz,q);assert.equal(ap.status,'ABORT_UNCOMMITTED')
 await abortApply(h.recoverBiz,q,ap);assert.equal(h.decode().schema,2);assert.equal(h.decode().reservations.length,1)
 assert.equal((await h.call('resolution_status')).resolutionStatus,'NONE');expect(await h.package(old.c,old.a,old.p),200)
})
test('V0.16 replacement remains blocked if its original sealed packet is missing after the decision',async t=>{
 const h=await harness(t),old=await h.flow(),bytes=replacementXml()
 targetBytes(h,bytes);await h.control.provision(scope2,bytes)
 const body=resolutionArgs(old,'replace','WRONG_DETAILS'),p=await h.call('resolution_plan',body);expect(p,200);expect(await resolutionConfirm(h,body,p),200)
 const archivePath=h.archive.path(scope,old.p.archive),saved=readFileSync(archivePath)
 unlinkSync(archivePath)
 expect(await h.call('check',{},args2),503,'RESOLUTION_SOURCE_UNAVAILABLE')
 assert.equal(h.seq(1),0);assert.equal(h.seq(),3);assert.equal(h.decode().reservations.length,1)
 writeFileSync(archivePath,saved,{mode:0o600})
 await h.check(args2)
})
test('V0.16 replacement must not reuse invoice number even with a matching predecessor, correct scope and independent source',async t=>{
 const h=await harness(t),old=await h.flow(),bytes=replacementXml({number:'E2E-INV-CII'})
 targetBytes(h,bytes);await h.control.provision(scope2,bytes)
 const body=resolutionArgs(old,'replace','WRONG_DETAILS'),p=await h.call('resolution_plan',body);expect(p,200);expect(await resolutionConfirm(h,body,p),200)
 const c=await h.call('check',{},args2);expect(c,200);assert.equal(c.effectiveStatus,'BLOCKED')
 assert.ok(c.business.codes.includes('POSSIBLE_DUPLICATE_NUMBER'));assert.ok(c.business.codes.includes('CORRECTION_BINDING_CONFLICT'))
})
test('V0.16 independent replacement origin is required and concurrent operator confirmations cannot create two decisions',async t=>{
 const h=await harness(t),old=await h.flow(),bytes=replacementXml()
 targetBytes(h,bytes) // existing scope2 receipt is still bound to the old bytes
 const body=resolutionArgs(old,'replace','WRONG_DETAILS'),p=await h.call('resolution_plan',body);expect(p,200)
 const results=await Promise.all([resolutionConfirm(h,body,p),resolutionConfirm(h,body,p)])
 assert.equal(results.filter(r=>r.status===200).length,1);assert.equal(h.seq(),3)
 assert.equal(h.decode().changes.length,1)
 const c=await h.call('check',{},args2);expect(c,200);assert.equal(c.business.status,'MATCHED');assert.equal(c.effectiveStatus,'BLOCKED')
 assert.equal(c.origin.status,'BLOCKED');expect(await h.approve(c,args2),409,'ORIGIN_BLOCKED')
})

test('pilot acceptance: real KoSIT CII on fixed synthetic bytes, signed synthetic origin, anchored check, review resume, approval, packet and duplicate stop',async t=>{
 const h=await harness(t)
 const {inspectLocalInvoice}=await import('../lib/mila-core/petraplan-local-runner.mjs')
 assert.ok(process.env.TEST_PETRAPLAN_RESOURCES,'explicit verified resources')
 // Fixed bundled synthetic fixture, not an operational worker or untrusted intake.
 h.inspect=async b=>{
  assert.deepEqual(Buffer.from(b),original)
  return inspectLocalInvoice(b,{engineRoot,resources:resolve(process.env.TEST_PETRAPLAN_RESOURCES),python,captureEvidence:true})
 }
 const c=await h.check()
 assert.equal(c.review.technicalAccepted,true)
 assert.equal(c.review.resourceVerification,true)
 assert.equal(c.origin.status,'MATCHED')
 const s=await h.call('status');expect(s,200);assert.equal(s.proofId,c.proofId)
 const a=await h.approve(s);expect(a,200)
 const approved=await h.call('status');expect(approved,200);assert.equal(approved.approvalId,a.approvalId)
 const p=await h.prepare(s,approved);expect(p,200)
 const prepared=await h.call('status');expect(prepared,200);assert.equal(prepared.packetSha256,p.packetSha256)
 const downloaded=await h.package(prepared,prepared,prepared);expect(downloaded,200)
 assert.deepEqual(Buffer.from(JSON.parse(downloaded.packetText).originalBase64,'base64'),original)
 assert.equal(h.seq(0),4)
 const duplicate=await h.call('check',{},args2);expect(duplicate,200);assert.equal(duplicate.effectiveStatus,'BLOCKED')
 assert.ok(duplicate.business.codes.includes('ORDER_ALREADY_REFERENCED'))
 assert.equal((await h.recoverDoc()).status,'CLEAN')
})
