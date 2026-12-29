import {test,after} from 'node:test'
import assert from 'node:assert/strict'
import {mkdtempSync,mkdirSync,writeFileSync,readFileSync,copyFileSync,renameSync,unlinkSync,rmSync,chmodSync,readdirSync} from 'node:fs'
import {tmpdir} from 'node:os'
import {join,resolve} from 'node:path'
import {generateKeyPairSync,randomBytes} from 'node:crypto'
import {spawnSync,execFileSync} from 'node:child_process'
import {fileURLToPath} from 'node:url'
import {DatabaseSync} from 'node:sqlite'
import {fixture,scope,reference,setupOrigin,disposePki} from './origin-test-support.mjs'
import {setupControl,setupArchive} from './control-test-support.mjs'
import {petraPlanAnchorStream,durablePetraPlanAnchorFromEnv} from '../lib/mila-core/petraplan-durable-anchor.mjs'
import {proofScopeHash,makeProofLedger} from '../lib/mila-core/petraplan-proof-ledger.mjs'
import {makePetraPlanReviewHandler,durableLocalLedgerFromEnv} from '../lib/mila-core/petraplan-review.mjs'
import {makeBusinessStore} from '../lib/mila-core/petraplan-business-store.mjs'
import {createBridgeAnchorClient} from '../lib/mila-core/bridge-anchor-client.mjs'
import {signBridgeCheckpoint} from '../lib/mila-core/bridge-checkpoint.mjs'
import {ZERO,digest,verifyAnchorReceipt,validExtension} from '../lib/mila-core/bridge-anchor-protocol.mjs'
import {sha256} from '../lib/mila-core/petraplan-local-runner.mjs'
after(disposePki)
const original=await fixture('synthetic-cii.xml')
const {actorId,...args}=scope
const tenant=petraPlanAnchorStream(scope)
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
async function harness(t){
 const home=mkdtempSync(join(tmpdir(),'pp12-'));t.after(()=>rmSync(home,{recursive:true,force:true}))
 const dir=name=>{const p=join(home,name);mkdirSync(p,{mode:0o700});return p}
 const ledgerRoot=dir('ledger'),contextRoot=dir('context'),vault=dir('vault'),serviceDir=dir('service'),appDir=dir('app'),witnessDir=dir('witness')
 const archive=await setupArchive(home),cms=await setupOrigin(home),control=await setupControl(home,cms)
 const ledgerKey=rnd(),ctxKey=rnd(),checkpointKeyHex=rnd(),accessKeyHex=rnd()
 const {privateKey,publicKey}=generateKeyPairSync('ed25519'),pem=publicKey.export({format:'pem',type:'spki'}).toString()
 const serviceConfigPath=join(serviceDir,'config.json'),configPath=join(appDir,'config.json'),minimumReceiptPath=join(witnessDir,'minimum.json'),db=join(vault,'bridge-anchor.sqlite')
 const serviceConfig={version:1,anchorDirectory:vault,signingPrivateKeyPem:privateKey.export({format:'pem',type:'pkcs8'}).toString(),tenants:[{tenant,checkpointKeyHex,accessKeyHex}]}
 json(serviceConfigPath,serviceConfig)
 const provision=spawnSync(process.execPath,[service,'provision',serviceConfigPath],{encoding:'utf8',timeout:12000})
 assert.equal(provision.status,0,provision.stderr)
 const clientOptions={tenantId:tenant,serviceConfigPath,accessKey:Buffer.from(accessKeyHex,'hex'),pinnedPublicKey:publicKey}
 const client=createBridgeAnchorClient(clientOptions)
 const genesis=client.readReceipt(tenant);assert.equal(genesis.checkpoint.sequence,0)
 json(minimumReceiptPath,genesis)
 const cfg={version:1,serviceConfigPath,pinnedPublicKeyPem:pem,streams:[{scope,checkpointKeyHex,accessKeyHex,minimumReceiptPath}]}
 json(configPath,cfg)
 const env={MILA_PETRAPLAN_LEDGER_ROOT:ledgerRoot,MILA_PETRAPLAN_LEDGER_KEY:ledgerKey,MILA_PETRAPLAN_CONTEXT_KEY:ctxKey,
  MILA_PETRAPLAN_ARCHIVE_ROOT:archive.root,MILA_PETRAPLAN_ARCHIVE_KEY:archive.keyHex,MILA_PETRAPLAN_ARCHIVE_KEY_ID:archive.keyId,
  MILA_PETRAPLAN_ANCHOR_CONFIG:configPath,MILA_PETRAPLAN_TENANT_KEYS:'1'}
 const business=()=>makeBusinessStore({root:contextRoot,keyHex:ctxKey})
 await business().provision(reference,{expectedReferenceSha256:null})
 await control.provision(scope,original)
 const fileUrl=actorId+'/'+scope.clientId+'/12345678-1234-1234-1234-123456789abc-sample.xml'
 const rows={clients:[{id:scope.clientId,user_id:actorId}],mila_intake_cases:[{id:scope.caseId,user_id:actorId,client_id:scope.clientId}],
  documents:[{id:scope.documentId,user_id:actorId,client_id:scope.clientId,case_id:scope.caseId,file_url:fileUrl,assignment_revision:'1',file_name:'sample.xml'}],
  mila_memory_entities:[{id:'test-contact',user_id:actorId,client_id:scope.clientId,entity_type:'contact',name:reference.suppliers[0].name,active:true},
   {id:'test-project',user_id:actorId,client_id:scope.clientId,entity_type:'project',name:reference.orders[0].projectName,active:true}]}
 const dbClient={from(table){return{select(){const filters={};const q={eq(k,v){filters[k]=v;return q},async maybeSingle(){return{error:null,data:rows[table]?.find(r=>Object.entries(filters).every(([k,v])=>r[k]===v))??null}}};return q}}}}
 const h={home,db,archive,control,rows,env,cfg,configPath,serviceConfigPath,minimumReceiptPath,client,clientOptions,publicKey,genesis,ledgerRoot,ledgerKey,blob:new Blob([original]),actor:actorId,inspect:simulatedPass,downloads:0,ledger:()=>durableLocalLedgerFromEnv(env)}
 h.disable=()=>renameSync(serviceConfigPath,serviceConfigPath+'.disabled')
 h.enable=()=>renameSync(serviceConfigPath+'.disabled',serviceConfigPath)
 h.receipt=()=>createBridgeAnchorClient(clientOptions).readReceipt(tenant)
 h.seq=()=>h.receipt().checkpoint.sequence
 h.journalDir=join(ledgerRoot,proofScopeHash(scope));h.journal=join(h.journalDir,'journal.json')
 h.download=async()=>{h.downloads++;return h.blob}
 h.handler=()=>makePetraPlanReviewHandler({enabled:()=>true,authenticate:async()=>({client:dbClient,user:{id:h.actor},error:null}),ledger:()=>h.ledger(),business,origin:control.createStore,requireOrigin:true,downloadObject:()=>h.download(),inspect:b=>h.inspect(b)})
 h.call=async(action,extras={},sc=args)=>{
  const response=await h.handler()(new Request('http://localhost/api/mila/petraplan/review',{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify({action,...sc,...extras})}))
  const b=await response.json();assert.equal(b.releaseAllowed,false);assert.equal(b.handoffReady,false);assert.equal(b.execution,'not_executed')
  return {status:response.status,...b}
 }
 h.check=async()=>{const c=await h.call('check');expect(c,200);assert.equal(c.effectiveStatus,'READY_FOR_REVIEW',JSON.stringify(c));return c}
 h.approve=c=>h.call('approve',{...ref(c),...affirmative})
 h.prepare=(c,a)=>h.call('prepare',{...ref(c),approvalId:a.approvalId})
 h.package=(c,a,p)=>h.call('package',{...ref(c),approvalId:a.approvalId,packetId:p.packetId,packetSha256:p.packetSha256})
 h.flow=async()=>{const c=await h.check(),a=await h.approve(c);expect(a,200);const p=await h.prepare(c,a);expect(p,200);return {c,a,p}}
 return h
}
test('actual strict environment factory, encrypted proof through human approval, packet and signed audit anchor',async t=>{
 const h=await harness(t),c=await h.check();assert.equal(h.seq(),2);assert.equal(c.auditPersisted,true)
 assert.equal(JSON.parse(readFileSync(h.journal,'utf8')).version,3)
 const a=await h.approve(c);expect(a,200);assert.equal(h.seq(),3)
 const p=await h.prepare(c,a);expect(p,200);assert.equal(h.seq(),4)
 const r=await h.package(c,a,p);expect(r,200);assert.equal(h.seq(),4)
 assert.deepEqual(Buffer.from(JSON.parse(r.packetText).originalBase64,'base64'),original)
 assert.deepEqual(readdirSync(h.journalDir),['journal.json'])
 const receipt=h.receipt();assert.ok(verifyAnchorReceipt(receipt,tenant,h.publicKey))
 const db=new DatabaseSync(h.db);const all=db.prepare('SELECT receipt FROM receipts WHERE tenant=? ORDER BY seq').all(tenant);db.close()
 assert.equal(all.length,5);assert.ok(!JSON.stringify(all).includes('Musterlieferant'));assert.ok(!JSON.stringify(all).includes('E2E-PO-CII'))
})
test('restored valid old approval journal cannot prepare or download',async t=>{
 const h=await harness(t),c=await h.check(),a=await h.approve(c);expect(a,200);const old=readFileSync(h.journal)
 const p=await h.prepare(c,a);expect(p,200);writeFileSync(h.journal,old)
 expect(await h.prepare(c,a),409,'ANCHOR_MISMATCH');expect(await h.package(c,a,p),409,'ANCHOR_MISMATCH');assert.equal(h.seq(),4)
})
test('restored older valid check cannot grant old approval',async t=>{
 const h=await harness(t),c=await h.check(),old=readFileSync(h.journal);expect(await h.approve(c),200);writeFileSync(h.journal,old)
 expect(await h.approve(c),409,'ANCHOR_MISMATCH')
})
test('old approval identifiers fail after legitimate new check',async t=>{
 const h=await harness(t),c=await h.check(),a=await h.approve(c);expect(a,200);await h.check()
 expect(await h.prepare(c,a),409,'STALE_PROOF');assert.equal(h.seq(),5)
})
test('deleted journal and directory cannot restart a non-genesis stream',async t=>{
 const h=await harness(t);await h.check();rmSync(h.journalDir,{recursive:true})
 expect(await h.call('check'),409,'ANCHOR_MISMATCH');assert.equal(h.seq(),2)
})
test('missing anchor config fails before invoice download or approval',async t=>{
 const h=await harness(t),c=await h.check();delete h.env.MILA_PETRAPLAN_ANCHOR_CONFIG;const n=h.downloads
 expect(await h.approve(c),503,'ANCHOR_NOT_CONFIGURED');assert.equal(h.downloads,n)
})
test('anchor process unavailable blocks view, approval and packet',async t=>{
 const h=await harness(t),{c,a,p}=await h.flow();h.disable()
 expect(await h.call('view',ref(c)),503,'ANCHOR_UNAVAILABLE')
 expect(await h.package(c,a,p),503,'ANCHOR_UNAVAILABLE')
 h.enable();expect(await h.package(c,a,p),200);assert.equal(h.seq(),4)
})
test('unavailable anchor during inspector prevents successful new proof and never retries a failed advance',async t=>{
 const h=await harness(t);h.inspect=bytes=>{const result=simulatedPass(bytes);h.disable();return result}
 expect(await h.call('check'),503,'ANCHOR_UNAVAILABLE')
 h.enable();h.inspect=simulatedPass;assert.equal(h.seq(),1)
 // Check was started; no successful proof or approval was stored.
 const c=await h.check();assert.equal(h.seq(),3);expect(await h.approve(c),200)
})
test('anchor unavailable at final read-only return gate with no packet disclosure',async t=>{
 const h=await harness(t),{c,a,p}=await h.flow();const download=h.download;let n=0
 h.download=async()=>{const b=await download();if(++n===1)h.disable();return b}
 const r=await h.package(c,a,p);expect(r,503,'ANCHOR_UNAVAILABLE');assert.equal(Object.hasOwn(r,'packetText'),false)
 h.enable();assert.equal(h.seq(),4)
})
test('archive ciphertext tampering after approval invalidates anchored proof permanently',async t=>{
 const h=await harness(t),c=await h.check(),a=await h.approve(c);expect(a,200)
 const path=h.archive.path(scope,c.archive),raw=readFileSync(path),changed=Buffer.from(raw);changed[changed.length-1]^=1;writeFileSync(path,changed)
 expect(await h.prepare(c,a),503,'ARCHIVE_HASH_MISMATCH');assert.equal(h.seq(),4)
 writeFileSync(path,raw);expect(await h.prepare(c,a),409,'NO_CURRENT_PROOF')
})
test('missing packet archive prevents successful packet retrieval and invalidates history',async t=>{
 const h=await harness(t),{c,a,p}=await h.flow();unlinkSync(h.archive.path(scope,p.archive))
 expect(await h.package(c,a,p),503,'ARCHIVE_MISSING');assert.equal(h.seq(),5)
})
test('authorized but unprovisioned scope cannot register a new anchor implicitly',async t=>{
 const h=await harness(t),other={...args,caseId:'case-2',documentId:'doc-2'}
 h.rows.mila_intake_cases.push({id:other.caseId,clientId:other.clientId,client_id:other.clientId,user_id:actorId})
 h.rows.documents.push({...h.rows.documents[0],id:other.documentId,case_id:other.caseId})
 const n=h.downloads;expect(await h.call('check',{},other),503,'ANCHOR_SCOPE_NOT_PROVISIONED');assert.equal(h.downloads,n);assert.equal(h.seq(),0)
})
test('foreign caller denied before opening strict ledger',async t=>{
 const h=await harness(t);h.actor='other-actor';h.disable()
 expect(await h.call('check'),404,'DOCUMENT_NOT_IN_SCOPE');assert.equal(h.downloads,0)
})
test('private config, distinct key purpose and mandatory signed witness',async t=>{
 const h=await harness(t);chmodSync(h.configPath,0o644);expect(await h.call('check'),503,'ANCHOR_CONFIG_INVALID')
 chmodSync(h.configPath,0o600)
 const old=h.cfg.streams[0].checkpointKeyHex;h.cfg.streams[0].checkpointKeyHex=h.ledgerKey;json(h.configPath,h.cfg)
 expect(await h.call('check'),503,'ANCHOR_CONFIG_INVALID')
 h.cfg.streams[0].checkpointKeyHex=old;json(h.configPath,h.cfg);unlinkSync(h.minimumReceiptPath)
 expect(await h.call('check'),503,'ANCHOR_CONFIG_INVALID')
})
test('wrong checkpoint key rejected against authentic remote head',async t=>{
 const h=await harness(t);h.cfg.streams[0].checkpointKeyHex=rnd();json(h.configPath,h.cfg)
 expect(await h.call('check'),409,'ANCHOR_MISMATCH')
})
test('restoring both old databases blocked by independently retained later signed receipt after restart',async t=>{
 const h=await harness(t),c=await h.check(),oldJournal=readFileSync(h.journal),oldDb=join(h.home,'backup.sqlite')
 copyFileSync(h.db,oldDb);expect(await h.approve(c),200);const later=h.receipt();assert.equal(later.checkpoint.sequence,3);json(h.minimumReceiptPath,later)
 writeFileSync(h.journal,oldJournal);copyFileSync(oldDb,h.db);chmodSync(h.db,0o600)
 expect(await h.approve(c),503,'ANCHOR_TRANSITION_DENIED')
})
test('legacy journal cannot be silently adopted into empty new anchor',async t=>{
 const h=await harness(t);const old=makeProofLedger({root:h.ledgerRoot,keyHex:h.ledgerKey,encryptJournal:true,tenantKeys:true})
 await old.transact(scope,x=>x.begin(),{create:true});expect(await h.call('check'),409,'ANCHOR_MISMATCH');assert.equal(h.seq(),0)
})
test('reserved invoice streams reject customer events and vice versa, wrong scope and revision rejected',()=>{
 const key=randomBytes(32),base={entries:[],head:ZERO}
 for(const [name,type,q,rev,valid] of [[tenant,'PETRAPLAN_APPROVED',proofScopeHash(scope),1,true],[tenant,'QUESTION_CREATED','q',1,false],[tenant,'PETRAPLAN_APPROVED','wrong',1,false],[tenant,'PETRAPLAN_APPROVED',proofScopeHash(scope),2,false],['ordinary','PETRAPLAN_APPROVED',proofScopeHash(scope),1,false],['ordinary','QUESTION_CREATED','q',1,true]]){
  const body={sequence:1,previous:ZERO,type,questionId:q,revision:rev,recordSha256:H},event={...body,sha256:digest(body)}
  assert.equal(validExtension(signBridgeCheckpoint(base,name,key),signBridgeCheckpoint({entries:[event],head:event.sha256},name,key),event),valid)
 }
})
test('final read gate refuses success even if a generic anchor goes down after callback',async t=>{
 const h=await harness(t)
 let reads=0;const anchor={read(){if(++reads>1)throw Error('ANCHOR_UNAVAILABLE');return null},advance(){throw Error('not expected')}}
 const ledger=makeProofLedger({root:h.ledgerRoot,keyHex:h.ledgerKey,anchor,requireAnchor:true})
 await assert.rejects(ledger.transact(scope,()=>({private:'never returned'}),{create:true}),/ANCHOR_UNAVAILABLE/)
})

test('real anchor commit followed by simulated local rename interruption leaves sticky mismatch',async t=>{
 const h=await harness(t),remote=durablePetraPlanAnchorFromEnv(h.env)
 const broken={read:(...a)=>remote.read(...a),advance:(...a)=>{
  assert.equal(remote.advance(...a),true)
  throw Object.assign(Error('ANCHOR_UNAVAILABLE'),{code:'ANCHOR_UNAVAILABLE'})
 }}
 const ledger=makeProofLedger({root:h.ledgerRoot,keyHex:h.ledgerKey,anchor:broken,requireAnchor:true,encryptJournal:true,tenantKeys:true})
 await assert.rejects(ledger.transact(scope,x=>x.begin(),{create:true}),{code:'ANCHOR_UNAVAILABLE'})
 assert.equal(h.seq(),1)
 expect(await h.call('check'),409,'ANCHOR_MISMATCH')
})
test('failed inspector records durable CHECK_FAILED and does not restore prior approval',async t=>{
 const h=await harness(t),c=await h.check(),a=await h.approve(c);expect(a,200)
 h.inspect=()=>{throw Error('synthetic failure')}
 expect(await h.call('check'),503,'REVIEW_FAILED');assert.equal(h.seq(),5)
 expect(await h.prepare(c,a),409,'NO_CURRENT_PROOF')
})
test('assignment revision changes invalidate the current anchored approval',async t=>{
 const h=await harness(t),c=await h.check(),a=await h.approve(c);expect(a,200)
 h.rows.documents[0].assignment_revision='2'
 expect(await h.prepare(c,a),409,'SCOPE_CHANGED');assert.equal(h.seq(),4)
 h.rows.documents[0].assignment_revision='1'
 expect(await h.prepare(c,a),409,'NO_CURRENT_PROOF')
})
test('wrong access secret and wrong public pin both block before document retrieval',async t=>{
 const h=await harness(t),old=h.cfg.streams[0].accessKeyHex
 h.cfg.streams[0].accessKeyHex=rnd();json(h.configPath,h.cfg)
 expect(await h.call('check'),503,'ANCHOR_RESPONSE_INVALID')
 h.cfg.streams[0].accessKeyHex=old
 h.cfg.pinnedPublicKeyPem=generateKeyPairSync('ed25519').publicKey.export({format:'pem',type:'spki'}).toString();json(h.configPath,h.cfg)
 expect(await h.call('check'),503,'ANCHOR_WITNESS_INVALID')
 assert.equal(h.downloads,0)
})
