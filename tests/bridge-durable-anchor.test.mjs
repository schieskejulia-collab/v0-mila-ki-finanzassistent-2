import {test} from 'node:test'
import assert from 'node:assert/strict'
import {generateKeyPairSync,randomBytes} from 'node:crypto'
import {spawn,spawnSync} from 'node:child_process'
import {mkdtempSync,mkdirSync,writeFileSync,readFileSync,copyFileSync,chmodSync,unlinkSync,symlinkSync,existsSync,rmSync,renameSync} from 'node:fs'
import {tmpdir} from 'node:os'
import {join} from 'node:path'
import {fileURLToPath} from 'node:url'
import {DatabaseSync} from 'node:sqlite'
import {openBridgeAudit} from '../lib/mila-core/bridge-audit-sqlite.mjs'
import {signBridgeCheckpoint} from '../lib/mila-core/bridge-checkpoint.mjs'
import {createBridgeAnchorClient} from '../lib/mila-core/bridge-anchor-client.mjs'
import {makeDurableLocalCustomerBridgeHandler} from '../lib/mila-core/bridge-customer-handler.mjs'
import {ZERO,digest,makeAnchorRequest,validateAnchorResponse,verifyAnchorReceipt,receiptHash} from '../lib/mila-core/bridge-anchor-protocol.mjs'

const service=fileURLToPath(new URL('../tools/bridge-anchor-service.mjs',import.meta.url))
const ids={clientId:'tenant-a',caseId:'case-a',documentId:'doc-a'}
const tenant=ids.clientId
const scope={actorId:'owner',...ids}
const record={id:'q',scope,revision:1}
const H=()=>randomBytes(32).toString('hex')
const zero={entries:[],head:ZERO}
const env={LANG:'C.UTF-8',PATH:'/usr/bin:/bin'}

function fixture(t){
 const home=mkdtempSync(join(tmpdir(),'ma11-'))
 const protectedDir=join(home,'vault'),configDir=join(home,'config'),appDir=join(home,'app')
 for(const d of [protectedDir,configDir,appDir])mkdirSync(d,{mode:0o700})
 const dbPath=join(protectedDir,'bridge-anchor.sqlite'),configPath=join(configDir,'anchor.json'),auditPath=join(appDir,'audit.db')
 const {privateKey,publicKey}=generateKeyPairSync('ed25519'),key=randomBytes(32),accessKey=randomBytes(32),otherKey=randomBytes(32),otherAccess=randomBytes(32)
 const config={version:1,anchorDirectory:protectedDir,signingPrivateKeyPem:privateKey.export({format:'pem',type:'pkcs8'}),tenants:[
  {tenant,checkpointKeyHex:key.toString('hex'),accessKeyHex:accessKey.toString('hex')},
  {tenant:'tenant-b',checkpointKeyHex:otherKey.toString('hex'),accessKeyHex:otherAccess.toString('hex')}
 ]}
 function writeConfig(){writeFileSync(configPath,JSON.stringify(config),{mode:0o600})}
 writeConfig()
 const provision=()=>spawnSync(process.execPath,[service,'provision',configPath],{env,encoding:'utf8',timeout:12000})
 async function check(){
  const p=spawnSync(process.execPath,[service,'check',configPath],{env,encoding:'utf8',timeout:12000})
  if(p.status!==0)throw Error('anchor startup denied '+p.status+' '+p.stderr)
  assert.match(p.stdout,/ANCHOR_READY/)
 }
 const disable=()=>renameSync(configPath,configPath+'.disabled')
 const enable=()=>renameSync(configPath+'.disabled',configPath)
 t.after(()=>rmSync(home,{recursive:true,force:true}))
 const clientOptions={tenantId:tenant,serviceConfigPath:configPath,accessKey,pinnedPublicKey:publicKey}
 const client=createBridgeAnchorClient(clientOptions)
 const open=(anchor=client)=>openBridgeAudit(auditPath,tenant,{key,anchor})
 const signed=(snapshot=zero,forTenant=tenant,k=key)=>signBridgeCheckpoint(snapshot,forTenant,k)
 function transition(prev=zero,recordValue=record,k=key,forTenant=tenant){
  const eventBody={sequence:prev.entries.length+1,previous:prev.head,type:'QUESTION_CREATED',questionId:recordValue.id,revision:recordValue.revision,recordSha256:digest(recordValue)}
  const event={...eventBody,sha256:digest(eventBody)}
  const snapshot={entries:[...prev.entries,event],head:event.sha256}
  return {previous:signed(prev,forTenant,k),next:signed(snapshot,forTenant,k),event,snapshot}
 }
 const raw=(r)=>{const a=spawnSync(process.execPath,[service,'rpc',configPath],{input:JSON.stringify(r),encoding:'utf8',env,timeout:10000});assert.equal(a.status,0);return JSON.parse(a.stdout)}
 const request=(operation,details={},tnt=tenant,ak=accessKey)=>makeAnchorRequest({tenant:tnt,operation,nonce:H(),...details},ak)
 return {home,protectedDir,appDir,dbPath,configPath,auditPath,config,writeConfig,provision,check,disable,enable,client,clientOptions,privateKey,publicKey,key,accessKey,otherKey,otherAccess,open,signed,transition,raw,request}
}
async function live(t){const f=fixture(t),r=f.provision();assert.equal(r.status,0,r.stderr);await f.check();return f}
const failStart=f=>assert.rejects(f.check(),/startup denied/)
function mutate(path,sql){const db=new DatabaseSync(path);try{db.exec(sql)}finally{db.close()}}

test('explicit genesis, separate service invocations, signed receipts persist across process exits',async t=>{
 const f=await live(t)
 assert.equal(f.client.read(tenant).sequence,0)
 const a=f.open();a.append('QUESTION_CREATED',record);a.close()
 const first=f.client.readReceipt(tenant),firstHash=receiptHash(first)
 assert.ok(verifyAnchorReceipt(first,tenant,f.publicKey));assert.equal(first.checkpoint.sequence,1)
 await f.check()
 assert.equal(receiptHash(f.client.readReceipt(tenant)),firstHash)
 const b=f.open();b.append('DECISION_RECORDED',{questionId:'q',scope,revision:1,choice:'continue_review'});assert.equal(b.getState('q','decided').choice,'continue_review');b.close()
 const second=f.client.readReceipt(tenant);assert.equal(second.checkpoint.sequence,2);assert.equal(second.previousReceiptSha256,firstHash)
})
test('actual file-connector handler uses durable service, human decision and internal review across process exits',async t=>{
 const f=await live(t),root=join(f.appDir,'sources');mkdirSync(root,{mode:0o700})
 let dir=root;for(const value of Object.values(scope)){dir=join(dir,value);mkdirSync(dir,{mode:0o700})}
 writeFileSync(join(dir,'sap.json'),'{"CustomerID":"0012"}',{mode:0o600})
 writeFileSync(join(dir,'excel.csv'),'Kundennummer\n0012\n',{mode:0o600})
 const options={enabled:()=>true,tenantId:tenant,sourceRoot:root,auditPath:f.auditPath,checkpointKey:f.key,anchorService:f.clientOptions,
  authenticate:async req=>({user:{id:req.headers.get('x-test-actor')}}),
  resolveScope:async()=>({...scope,revision:1}),
  authorizePrincipal:async p=>p.operation==='request'?p.principalId==='owner':p.principalId==='reviewer'}
 const post=async(action,extras={},user=action==='request'?'owner':'reviewer')=>{
  const result=await makeDurableLocalCustomerBridgeHandler(options)(new Request('http://local.invalid/bridge',{method:'POST',headers:{'Content-Type':'application/json','x-test-actor':user},body:JSON.stringify({action,...ids,...extras})}))
  const body=await result.json();assert.equal(body.releaseAllowed,false);assert.equal(body.execution,'not_executed');return {status:result.status,body}
 }
 const r=await post('request');assert.equal(r.status,200,JSON.stringify(r.body));const q=r.body.question
 assert.equal(q.status,'MATCH_CANDIDATE');assert.equal(f.client.read(tenant).sequence,1)
 await f.check()
 const d=await post('decide',{questionId:q.id,choice:'continue_review',reason:'verify source',connectorId:'sap'})
 assert.equal(d.status,200,JSON.stringify(d.body));assert.equal(f.client.read(tenant).sequence,2)
 const a=await post('act',{questionId:q.id});assert.equal(a.status,200,JSON.stringify(a.body));assert.equal(a.body.task.type,'INTERNAL_REVIEW')
 assert.equal(f.client.read(tenant).sequence,3)
 f.disable()
 const denied=await post('request');assert.equal(denied.status,503);assert.equal(denied.body.code,'ANCHOR_UNAVAILABLE')
})
test('service cannot open without provisioned store; repeated provision never replaces store',async t=>{
 const f=fixture(t);await failStart(f);assert.equal(existsSync(f.dbPath),false)
 assert.equal(f.provision().status,0);const bytes=readFileSync(f.dbPath)
 assert.notEqual(f.provision().status,0);assert.deepEqual(readFileSync(f.dbPath),bytes)
})
test('no automatic recreation on deletion after provision',async t=>{
 const f=await live(t);unlinkSync(f.dbPath)
 await failStart(f);assert.equal(existsSync(f.dbPath),false)
})
test('service fails on insecure database permissions',async t=>{
 const f=await live(t);chmodSync(f.dbPath,0o644);await failStart(f)
})
test('service fails on symlinked database',async t=>{
 const f=await live(t);const moved=join(f.protectedDir,'other');copyFileSync(f.dbPath,moved);unlinkSync(f.dbPath);symlinkSync(moved,f.dbPath);await failStart(f)
})
test('service fails on public-readable key configuration',async t=>{
 const f=fixture(t);chmodSync(f.configPath,0o644);assert.notEqual(f.provision().status,0);await failStart(f)
})
test('same signing key cannot be silently replaced',async t=>{
 const f=await live(t);f.config.signingPrivateKeyPem=generateKeyPairSync('ed25519').privateKey.export({type:'pkcs8',format:'pem'});f.writeConfig();await failStart(f)
})
test('duplicate access key across tenants or purpose is rejected',t=>{
 const f=fixture(t);f.config.tenants[1].accessKeyHex=f.config.tenants[0].accessKeyHex;f.writeConfig();assert.notEqual(f.provision().status,0)
 f.config.tenants[1].accessKeyHex=f.config.tenants[1].checkpointKeyHex;f.writeConfig();assert.notEqual(f.provision().status,0)
})
test('service refuses different tenant configuration after provisioning',async t=>{
 const f=await live(t);f.config.tenants.pop();f.writeConfig();await failStart(f)
})
test('old audit backup is rejected by current independently persisted anchor, across service process exits',async t=>{
 const f=await live(t),old=join(f.appDir,'old.db'),current=join(f.appDir,'current.db')
 let a=f.open();a.append('QUESTION_CREATED',record);a.close();copyFileSync(f.auditPath,old)
 a=f.open();a.append('DECISION_RECORDED',{questionId:'q',scope,revision:1});a.close();copyFileSync(f.auditPath,current)
 await f.check()
 copyFileSync(old,f.auditPath);assert.throws(()=>f.open(),/CHECKPOINT_GATE_DENIED/)
 assert.equal(f.client.read(tenant).sequence,2)
 copyFileSync(current,f.auditPath);a=f.open();assert.equal(a.getState('q','decided').revision,1);a.close()
})
test('complete deletion of audit file cannot restart an already anchored workflow',async t=>{
 const f=await live(t);const a=f.open();a.append('QUESTION_CREATED',record);a.close();unlinkSync(f.auditPath)
 assert.throws(f.open,/CHECKPOINT_GATE_DENIED/);assert.equal(f.client.read(tenant).sequence,1)
})
test('recalculated internally consistent forged audit chain rejected by independent checkpoint',async t=>{
 const f=await live(t);let a=f.open();a.append('QUESTION_CREATED',record);a.close()
 const forged={...record,revision:2},t1=f.transition(zero,forged)
 const db=new DatabaseSync(f.auditPath)
 db.prepare('UPDATE evidence SET entry=? WHERE seq=1').run(JSON.stringify(t1.event))
 db.prepare('UPDATE meta SET head=? WHERE id=1').run(t1.event.sha256)
 db.prepare('UPDATE bridge_state SET record=? WHERE id=?').run(JSON.stringify(forged),'q');db.close()
 assert.throws(f.open,/CHECKPOINT_GATE_DENIED/)
})
test('deleted business state row is detected globally even while hash chain is intact',async t=>{
 const f=await live(t);let a=f.open();a.append('QUESTION_CREATED',record);a.close()
 mutate(f.auditPath,'DELETE FROM bridge_state');assert.throws(f.open,/STATE_INTEGRITY_FAILURE/);assert.equal(f.client.read(tenant).sequence,1)
})
test('extra business state row and changed phase are detected globally',async t=>{
 const f=await live(t);let a=f.open();a.append('QUESTION_CREATED',record);a.close()
 mutate(f.auditPath,"UPDATE bridge_state SET phase='completed'");assert.throws(f.open,/STATE_INTEGRITY_FAILURE/)
 mutate(f.auditPath,"UPDATE bridge_state SET phase='pending'; INSERT INTO bridge_state VALUES ('foreign','pending','{}')");assert.throws(f.open,/STATE_INTEGRITY_FAILURE/)
})
test('anchor database tamper of signed receipt detected on startup',async t=>{
 const f=await live(t);const a=f.open();a.append('QUESTION_CREATED',record);a.close();
 const db=new DatabaseSync(f.dbPath),row=db.prepare('SELECT receipt FROM receipts WHERE tenant=? AND seq=1').get(tenant)
 const receipt=JSON.parse(row.receipt);receipt.checkpoint.head=H();db.prepare('UPDATE receipts SET receipt=? WHERE tenant=? AND seq=1').run(JSON.stringify(receipt),tenant);db.close()
 await failStart(f)
})
test('anchor history tail deletion or changed head is detected',async t=>{
 const f=await live(t);const a=f.open();a.append('QUESTION_CREATED',record);a.close();
 mutate(f.dbPath,"DELETE FROM receipts WHERE tenant='tenant-a' AND seq=1")
 await failStart(f)
})
test('head metadata mismatch detected while service is running',async t=>{
 const f=await live(t);mutate(f.dbPath,"UPDATE heads SET receipt_sha256='invalid' WHERE tenant='tenant-a'")
 assert.throws(()=>f.client.read(tenant),/ANCHOR_TRANSITION_DENIED/)
})
test('wrong access secret or wrong pinned signing key cannot access valid service',async t=>{
 const f=await live(t)
 const invalid=createBridgeAnchorClient({...f.clientOptions,accessKey:randomBytes(32)})
 assert.throws(()=>invalid.read(tenant),/ANCHOR_RESPONSE_INVALID/)
 const wrongKey=createBridgeAnchorClient({...f.clientOptions,pinnedPublicKey:generateKeyPairSync('ed25519').publicKey})
 assert.throws(()=>wrongKey.read(tenant),/ANCHOR_RESPONSE_INVALID/)
 assert.equal(f.client.read(tenant).sequence,0)
})
test('access credentials cannot cross tenants, independent tenant unchanged',async t=>{
 const f=await live(t),other=createBridgeAnchorClient({...f.clientOptions,tenantId:'tenant-b',accessKey:f.otherAccess})
 assert.throws(()=>f.client.read('tenant-b'),/ANCHOR_TENANT_DENIED/)
 const r=f.raw(f.request('read',{},'tenant-b',f.accessKey));assert.equal(r.error,'ANCHOR_REQUEST_DENIED')
 const a=f.open();a.append('QUESTION_CREATED',record);a.close()
 assert.equal(other.read('tenant-b').sequence,0);assert.equal(f.client.read(tenant).sequence,1)
})
test('authenticated RPC rejects bad HMAC for checkpoint and wrong audit event digest',async t=>{
 const f=await live(t),tr=f.transition()
 const inspect=(request)=>{const reply=f.raw(request);assert.ok(validateAnchorResponse(reply,request,f.publicKey));assert.equal(reply.status,'denied')}
 inspect(f.request('advance',{previous:tr.previous,next:{...tr.next,mac:H()},event:tr.event}))
 inspect(f.request('advance',{previous:tr.previous,next:tr.next,event:{...tr.event,recordSha256:H()}}))
 assert.equal(f.client.read(tenant).sequence,0)
})
test('authenticated RPC rejects jump, reverse, same-sequence rewrite and unknown event kind',async t=>{
 const f=await live(t),tr=f.transition(),tr2=f.transition(tr.snapshot,{...record,id:'q2'})
 assert.equal(f.client.compareAndSet(tenant,tr.previous,tr.next,tr.event),true)
 for(const params of [
  {previous:tr.next,next:tr.previous,event:tr.event},
  {previous:tr.previous,next:tr2.next,event:tr2.event},
  {previous:tr.next,next:tr.next,event:tr.event},
  {previous:tr2.previous,next:tr2.next,event:{...tr2.event,type:'OTHER'}}
 ]){const req=f.request('advance',params),reply=f.raw(req);assert.ok(validateAnchorResponse(reply,req,f.publicKey));assert.equal(reply.status,'denied')}
 assert.equal(f.client.read(tenant).sequence,1)
})
test('replayed authorized advance is stale, not a second advancement',async t=>{
 const f=await live(t),tr=f.transition(),req=f.request('advance',{previous:tr.previous,next:tr.next,event:tr.event})
 const first=f.raw(req),second=f.raw(req);assert.equal(first.status,'ok');assert.equal(second.status,'stale')
 assert.ok(validateAnchorResponse(first,req,f.publicKey));assert.ok(validateAnchorResponse(second,req,f.publicKey));assert.equal(f.client.read(tenant).sequence,1)
})
test('two competing subprocess requests have exactly one CAS winner',async t=>{
 const f=await live(t),x=f.transition(),y=f.transition(zero,{...record,id:'q2'})
 const sends=[x,y].map(tr=>new Promise((resolve,reject)=>{
  const req=f.request('advance',{previous:tr.previous,next:tr.next,event:tr.event})
  const p=spawn(process.execPath,[service,'rpc',f.configPath],{env,stdio:['pipe','pipe','ignore']});let out=''
  p.stdout.on('data',d=>out+=d.toString());p.on('error',reject);p.on('exit',code=>{try{assert.equal(code,0);const r=JSON.parse(out);assert.ok(validateAnchorResponse(r,req,f.publicKey));resolve(r)}catch(e){reject(e)}});p.stdin.end(JSON.stringify(req))
 }))
 const results=await Promise.all(sends);assert.deepEqual(results.map(r=>r.status).sort(),['ok','stale']);assert.equal(f.client.read(tenant).sequence,1)
})
test('nonce-bound signed response cannot be replayed as a new read',async t=>{
 const f=await live(t),r1=f.request('read'),r2=f.request('read'),reply=f.raw(r1)
 assert.ok(validateAnchorResponse(reply,r1,f.publicKey))
 assert.equal(validateAnchorResponse(reply,r2,f.publicKey),false)
 assert.equal(validateAnchorResponse({...reply,receipt:{...reply.receipt,signature:'x'}},r1,f.publicKey),false)
})
test('anchor unavailable blocks existing local audit operations and does not fall back',async t=>{
 const f=await live(t),a=f.open();a.append('QUESTION_CREATED',record);f.disable()
 assert.throws(()=>a.append('DECISION_RECORDED',{questionId:'q',scope,revision:1}),/ANCHOR_UNAVAILABLE/)
 assert.throws(()=>a.snapshot(),/ANCHOR_UNAVAILABLE/);a.close();f.enable();await f.check()
 const b=f.open();assert.equal(b.snapshot().entries.length,1);b.close()
})
test('interruption after anchor commit but before local audit commit blocks; never resets newer anchor',async t=>{
 const f=await live(t)
 const a=f.open({read:t=>f.client.read(t),compareAndSet(t,p,n,e){assert.equal(f.client.compareAndSet(t,p,n,e),true);throw Error('SIMULATED_CRASH_AFTER_ANCHOR_COMMIT')}})
 assert.throws(()=>a.append('QUESTION_CREATED',record),/SIMULATED_CRASH/)
 a.close();await f.check()
 assert.equal(f.client.read(tenant).sequence,1)
 assert.throws(f.open,/CHECKPOINT_GATE_DENIED/)
})
test('fresh adapter pin and token required, in-memory anchor cannot substitute',t=>{
 const f=fixture(t)
 assert.throws(()=>createBridgeAnchorClient({...f.clientOptions,accessKey:Buffer.alloc(1)}),/CONFIG_INVALID/)
 assert.throws(()=>makeDurableLocalCustomerBridgeHandler({tenantId:tenant,anchorService:f.clientOptions,anchor:{}}),/CONFIG_INVALID/)
})
test('independently saved signed witness detects simultaneous rollback of both databases after client restart',async t=>{
 const f=await live(t),oldAudit=join(f.appDir,'old-audit.db'),oldAnchor=join(f.protectedDir,'old-anchor.db')
 let a=f.open();a.append('QUESTION_CREATED',record);a.close()
 copyFileSync(f.auditPath,oldAudit);copyFileSync(f.dbPath,oldAnchor)
 a=f.open();a.append('DECISION_RECORDED',{questionId:'q',scope,revision:1});a.close()
 const witness=f.client.readReceipt(tenant);assert.equal(witness.checkpoint.sequence,2)
 // Simulate restoring a consistent pair of old backups. Only the witness
 // remains outside that rollback set.
 copyFileSync(oldAudit,f.auditPath);copyFileSync(oldAnchor,f.dbPath)
 const forgetful=createBridgeAnchorClient(f.clientOptions)
 const old=f.open(forgetful);assert.equal(old.snapshot().entries.length,1);old.close()
 const pinned=createBridgeAnchorClient({...f.clientOptions,minimumReceipt:witness})
 assert.throws(()=>f.open(pinned),/ANCHOR_TRANSITION_DENIED/)
 assert.throws(()=>f.open(f.client),/ANCHOR_TRANSITION_DENIED/)
})
test('older independent witness allows valid extension but detects a different signed fork',async t=>{
 const f=await live(t),a=f.open();a.append('QUESTION_CREATED',record);a.close()
 const witness=f.client.readReceipt(tenant)
 const pinned=createBridgeAnchorClient({...f.clientOptions,minimumReceipt:witness})
 const b=f.open(pinned);b.append('DECISION_RECORDED',{questionId:'q',scope,revision:1});b.close();assert.equal(pinned.read(tenant).sequence,2)
 assert.throws(()=>createBridgeAnchorClient({...f.clientOptions,minimumReceipt:{...witness,signature:'forged'}}),/WITNESS_INVALID/)
 const wrongFloor=f.request('read',{witness:{sequence:1,receiptSha256:H()}})
 const reply=f.raw(wrongFloor);assert.ok(validateAnchorResponse(reply,wrongFloor,f.publicKey));assert.equal(reply.status,'denied')
})
test('signed witness capture and offline verification CLI cannot overwrite evidence',async t=>{
 const f=await live(t),tool=fileURLToPath(new URL('../tools/bridge-anchor-witness.mjs',import.meta.url))
 const a=f.open();a.append('QUESTION_CREATED',record);a.close()
 const path=join(f.home,'witness.json'),cfg=join(f.appDir,'client.json'),publicPath=join(f.home,'anchor-public.pem')
 writeFileSync(publicPath,f.publicKey.export({format:'pem',type:'spki'}),{mode:0o644})
 writeFileSync(cfg,JSON.stringify({version:1,tenantId:tenant,serviceConfigPath:f.configPath,accessKeyHex:f.accessKey.toString('hex'),pinnedPublicKeyPem:f.publicKey.export({format:'pem',type:'spki'}),minimumReceiptPath:null}),{mode:0o600})
 const run=command=>spawnSync(process.execPath,command==='verify'?[tool,command,publicPath,tenant,path]:[tool,command,cfg,path],{env,encoding:'utf8',timeout:12000})
 let r=run('capture');assert.equal(r.status,0,r.stderr);assert.equal(JSON.parse(r.stdout).sequence,1)
 const original=readFileSync(path);r=run('verify');assert.equal(r.status,0,r.stderr)
 assert.deepEqual(JSON.parse(r.stdout),{signatureValid:true,latestVerified:false,sequence:1,receiptSha256:receiptHash(JSON.parse(original.toString()))})
 assert.notEqual(run('capture').status,0);assert.deepEqual(readFileSync(path),original)
 f.disable();unlinkSync(cfg);assert.equal(run('verify').status,0)
 const forged=JSON.parse(original);forged.checkpoint.sequence=2;writeFileSync(path,JSON.stringify(forged))
 assert.notEqual(run('verify').status,0)
})
test('oversize and unauthenticated service requests cannot mutate checkpoint',async t=>{
 const f=await live(t)
 const tooLarge=spawnSync(process.execPath,[service,'rpc',f.configPath],{env,input:'X'.repeat(16385),encoding:'utf8',timeout:12000})
 assert.notEqual(tooLarge.status,0)
 const tr=f.transition(),req=f.request('advance',{previous:tr.previous,next:tr.next,event:tr.event})
 const invalid=f.raw({...req,mac:H()});assert.equal(invalid.error,'ANCHOR_REQUEST_DENIED')
 assert.equal(f.client.read(tenant).sequence,0)
})
test('client refuses a private signing key in place of its public pin',t=>{
 const f=fixture(t)
 assert.throws(()=>createBridgeAnchorClient({...f.clientOptions,pinnedPublicKey:f.privateKey}),/CONFIG_INVALID/)
 assert.throws(()=>createBridgeAnchorClient({...f.clientOptions,pinnedPublicKey:f.privateKey.export({format:'pem',type:'pkcs8'})}),/CONFIG_INVALID/)
})
