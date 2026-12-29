import {test} from 'node:test'
import assert from 'node:assert/strict'
import {createHash,randomBytes} from 'node:crypto'
import {mkdtemp,mkdir,writeFile,readFile,chmod,unlink,symlink,link,rm} from 'node:fs/promises'
import {tmpdir} from 'node:os'
import {join} from 'node:path'
import {openBridgeAudit} from '../lib/mila-core/bridge-audit-sqlite.mjs'
import {signBridgeCheckpoint} from '../lib/mila-core/bridge-checkpoint.mjs'
import {makeLocalCustomerBridgeHandler} from '../lib/mila-core/bridge-customer-handler.mjs'
import {parseCustomerExport,loadCustomerFileSources} from '../lib/mila-core/bridge-file-sources.mjs'
import {DatabaseSync} from 'node:sqlite'

const ids={clientId:'tenant-a',caseId:'case-1',documentId:'doc-1'}
const scope={actorId:'owner',...ids}
const json='{"CustomerID":"0012"}\n',csv='Kundennummer\r\n"0012"\r\n'
const ref=raw=>createHash('sha256').update(raw).digest('hex')

async function fixture(t){
 const home=await mkdtemp(join(tmpdir(),'bridge-customer-v10-'))
 t.after(()=>rm(home,{recursive:true,force:true}))
 const root=join(home,'sources'),db=join(home,'audit.db')
 await mkdir(root,{mode:0o700})
 let dir=root
 for(const value of Object.values(scope)){dir=join(dir,value);await mkdir(dir,{mode:0o700})}
 const sap=join(dir,'sap.json'),excel=join(dir,'excel.csv')
 const write=(path,data)=>writeFile(path,data,{mode:0o600})
 await write(sap,json);await write(excel,csv)
 const key=randomBytes(32)
 let cp=signBridgeCheckpoint({entries:[],head:'0'.repeat(64)},ids.clientId,key)
 let anchorDenied=false,enabled=true,rev=1,allowed=true,hook=null
 const permissions=[]
 const anchor={read:tenant=>(assert.equal(tenant,ids.clientId),structuredClone(cp)),compareAndSet(tenant,old,next){assert.equal(tenant,ids.clientId);if(anchorDenied||old.mac!==cp?.mac)return false;cp=structuredClone(next);return true}}
 const options={enabled:()=>enabled,tenantId:ids.clientId,sourceRoot:root,auditPath:db,checkpointKey:key,anchor,
  authenticate:async req=>({user:req.headers.get('x-test-actor')?{id:req.headers.get('x-test-actor')}:null}), // mock identity ONLY in test
  resolveScope:async({principalId,clientId,caseId,documentId})=>
   ['owner','reviewer','reviewer2','guest'].includes(principalId)&&clientId===ids.clientId&&caseId===ids.caseId&&documentId===ids.documentId?{...scope,revision:rev}:null,
  authorizePrincipal:async p=>{permissions.push(p);if(hook)await hook(p);return allowed&&(p.operation==='request'?p.principalId==='owner':['reviewer','reviewer2'].includes(p.principalId))}
 }
 let handler=makeLocalCustomerBridgeHandler(options)
 async function post(action,extras={},actor=action==='request'?'owner':'reviewer'){
  const req=new Request('http://local.invalid/bridge',{method:'POST',headers:{'Content-Type':'application/json',...(actor?{'x-test-actor':actor}:{})},body:JSON.stringify({action,...ids,...extras})})
  const result=await handler(req),body=await result.json()
  assert.equal(body.releaseAllowed,false);assert.equal(body.handoffReady,false);assert.equal(body.execution,'not_executed')
  assert.equal(result.headers.get('cache-control'),'no-store, max-age=0')
  return {status:result.status,body}
 }
 const question=async()=>{const r=await post('request');assert.equal(r.status,200,JSON.stringify(r.body));return r.body.question}
 const decide=(q,extra={},actor)=>post('decide',{questionId:q.id,choice:'continue_review',reason:'Compare independently exported identifier',connectorId:'sap',...extra},actor)
 const act=(q,actor)=>post('act',{questionId:q.id},actor)
 const snapshot=()=>{const a=openBridgeAudit(db,ids.clientId,{key,anchor});try{return a.snapshot()}finally{a.close()}}
 const state=(q,phase)=>{const a=openBridgeAudit(db,ids.clientId,{key,anchor});try{return a.getState(q.id,phase)}finally{a.close()}}
 return {home,root,db,dir,sap,excel,write,options,post,question,decide,act,snapshot,state,permissions,
  restart(){handler=makeLocalCustomerBridgeHandler(options)},getCheckpoint:()=>structuredClone(cp),setCheckpoint:v=>cp=v,
  denyAnchor:()=>anchorDenied=true,enableAnchor:()=>anchorDenied=false,disable:()=>enabled=false,
  setRevision:v=>rev=v,setAllowed:v=>allowed=v,setHook:f=>hook=f}
}
test('real private SAP JSON and Excel CSV -> exact-byte provenance -> human decision -> internal task; survives handler restart',async t=>{
 const f=await fixture(t),q=await f.question()
 assert.equal(q.status,'MATCH_CANDIDATE');assert.equal(q.identityVerified,undefined);assert.equal(q.releaseAllowed,false)
 assert.deepEqual(q.observations.map(x=>x.value),['0012','0012'])
 assert.deepEqual(q.observations.map(x=>x.provenance.sourceArtifact.sha256),[ref(csv),ref(json)])
 f.restart();const d=await f.decide(q);assert.equal(d.status,200);assert.equal(d.body.decision.reviewerId,'reviewer');assert.equal(d.body.decision.identityVerified,false)
 f.restart();const a=await f.act(q);assert.equal(a.status,200);assert.equal(a.body.task.type,'INTERNAL_REVIEW');assert.equal(a.body.task.decisionSha256,d.body.decision.decisionSha256)
 f.restart();const completed=f.state(q,'completed')
 assert.equal(completed.id,a.body.task.id)
 assert.deepEqual(completed.reviewDecision.question.observations,q.observations)
 assert.equal(completed.reviewDecision.reason,d.body.decision.reason)
 assert.equal(completed.reviewDecision.decisionSha256,d.body.decision.decisionSha256)
 assert.deepEqual(f.snapshot().entries.map(e=>e.type),['QUESTION_CREATED','DECISION_RECORDED','INTERNAL_REVIEW_CREATED'])
 assert.equal(f.getCheckpoint().sequence,3)
 assert.equal((await f.act(q)).status,404)
 assert.equal(await readFile(f.sap,'utf8'),json);assert.equal(await readFile(f.excel,'utf8'),csv)
})
test('actual mismatch remains conflict; no automatic identity decision or release',async t=>{
 const f=await fixture(t);await f.write(f.excel,'Kundennummer\n0013\n')
 const q=await f.question();assert.equal(q.status,'CONFLICT');assert.notEqual(q.observations[0].value,q.observations[1].value)
 const d=await f.decide(q);assert.equal(d.body.decision.identityVerified,false);assert.equal(d.body.decision.releaseAllowed,false)
 const a=await f.act(q);assert.equal(a.body.task.type,'INTERNAL_REVIEW');assert.equal(a.body.task.releaseAllowed,false)
})
test('no login or unauthorized action cannot create audit or read export',async t=>{
 const f=await fixture(t);await unlink(f.sap)
 assert.equal((await f.post('request',{},null)).status,401)
 assert.equal((await f.post('request',{},'guest')).status,403)
 await assert.rejects(readFile(f.db),/ENOENT/)
})
test('kill switch fails closed before authentication',async t=>{const f=await fixture(t);f.disable();assert.equal((await f.post('request')).body.code,'LOCAL_BRIDGE_DISABLED');assert.equal(f.permissions.length,0)})
test('foreign tenant, case and path traversal denied',async t=>{
 const f=await fixture(t)
 assert.equal((await f.post('request',{clientId:'foreign'})).status,403)
 assert.equal((await f.post('request',{caseId:'wrong'})).status,403)
 assert.equal((await f.post('request',{documentId:'../doc-1'})).status,400)
})
test('caller cannot supply sources, record, envelope, reviewer, path, revision, or release claim',async t=>{
 const f=await fixture(t)
 for(const extra of [{sources:[]},{record:{}},{envelope:{}},{actorId:'owner'},{revision:1},{path:f.sap},{releaseAllowed:true}])assert.equal((await f.post('request',extra)).status,400)
 const q=await f.question()
 assert.equal((await f.decide(q,{reviewerId:'owner'})).status,400)
 assert.equal((await f.decide(q,{choice:'continue_review',connectorId:'other'})).status,400)
 assert.equal((await f.decide(q,{reason:' '})).status,400)
})
test('different allowed reviewer cannot consume decision',async t=>{
 const f=await fixture(t),q=await f.question()
 assert.equal((await f.decide(q)).status,200)
 assert.equal((await f.act(q,'reviewer2')).status,403)
 assert.equal((await f.act(q)).status,200)
})
test('revoked reviewer permission blocks act and leaves audit unchanged',async t=>{
 const f=await fixture(t),q=await f.question();await f.decide(q);f.setAllowed(false)
 assert.equal((await f.act(q)).status,403)
 assert.equal(f.snapshot().entries.length,2)
})
test('different source bytes with same customer ID invalidate question permanently',async t=>{
 const f=await fixture(t),q=await f.question();await f.write(f.sap,'{ "CustomerID": "0012" }\n')
 const denied=await f.decide(q);assert.equal(denied.body.code,'STALE_QUESTION')
 assert.equal(f.state(q,'invalidated').code,'STALE_QUESTION');assert.deepEqual(f.state(q,'invalidated').invalidatedRecord.observations,q.observations)
 await f.write(f.sap,json);f.restart();assert.equal((await f.decide(q)).status,404)
 assert.equal(f.snapshot().entries.at(-1).type,'SOURCE_INVALIDATED')
})
test('source change after decision invalidates old approval even if original restored',async t=>{
 const f=await fixture(t),q=await f.question();await f.decide(q)
 await f.write(f.excel,'Kundennummer\n9999\n')
 assert.equal((await f.act(q)).body.code,'STALE_DECISION')
 await f.write(f.excel,csv);f.restart()
 assert.equal((await f.act(q)).status,404);assert.equal(f.state(q,'invalidated').code,'STALE_DECISION')
})
test('changed source between first and second reconciliation is caught during decide',async t=>{
 const f=await fixture(t),q=await f.question()
 let calls=0
 f.setHook(async p=>{if(p.operation==='decide'&&++calls===8)await f.write(f.sap,'{"CustomerID":"0013"}')})
 const d=await f.decide(q)
 assert.equal(d.status,409,JSON.stringify(d.body));assert.equal(d.body.code,'STALE_QUESTION')
 assert.equal(f.state(q,'invalidated').code,'STALE_QUESTION')
})
test('assignment revision changes invalidate and block old decision',async t=>{
 const f=await fixture(t),q=await f.question();await f.decide(q);f.setRevision(2)
 assert.equal((await f.act(q)).body.code,'SCOPE_CHANGED')
 assert.equal(f.state(q,'invalidated').code,'SCOPE_CHANGED')
 f.setRevision(1);assert.equal((await f.act(q)).status,404)
})
test('source removed during decision lifecycle; restored export does not reactivate',async t=>{
 const f=await fixture(t),q=await f.question();await unlink(f.excel)
 assert.equal((await f.decide(q)).body.code,'SOURCE_UNAVAILABLE')
 await f.write(f.excel,csv);assert.equal((await f.decide(q)).status,404)
})
test('malformed export is refused before question creation',async t=>{
 const f=await fixture(t);await f.write(f.excel,'Kundennummer\n0012\n0013\n')
 assert.equal((await f.post('request')).body.code,'SOURCE_FORMAT_INVALID')
 assert.equal(f.snapshot().entries.length,0)
})
test('oversized source blocked',async t=>{const f=await fixture(t);await f.write(f.sap,'x'.repeat(16385));assert.equal((await f.post('request')).body.code,'SOURCE_SIZE_INVALID')})
test('symlink export rejected',async t=>{const f=await fixture(t);const target=join(f.home,'target');await f.write(target,json);await unlink(f.sap);await symlink(target,f.sap);assert.equal((await f.post('request')).status,409)})
test('hard-linked source rejected',async t=>{const f=await fixture(t);await link(f.sap,join(f.home,'hard'));assert.equal((await f.post('request')).body.code,'SOURCE_FILE_UNSAFE')})
test('public-readable export rejected',async t=>{const f=await fixture(t);await chmod(f.sap,0o644);assert.equal((await f.post('request')).body.code,'SOURCE_FILE_UNSAFE')})
test('public-readable source directory rejected',async t=>{const f=await fixture(t);await chmod(f.dir,0o755);assert.equal((await f.post('request')).body.code,'SOURCE_DIRECTORY_UNSAFE')})
test('malformed and unsupported source encodings rejected, preserving textual leading zeros',()=>{
 assert.equal(parseCustomerExport('sap',Buffer.from(json)).CustomerID,'0012')
 assert.equal(parseCustomerExport('excel',Buffer.from('\uFEFF'+csv)).Kundennummer,'0012')
 for(const v of ['{"CustomerID":12}','{"CustomerID":"1","CustomerID":"2"}','{"CustomerID":"0012","Extra":"x"}','{"CustomerID":"-0012"}'])assert.throws(()=>parseCustomerExport('sap',Buffer.from(v)),/SOURCE_FORMAT_INVALID/)
 for(const v of ['Kundennummer\n0001,0002','Kundennummer\n=1+2','Kundennummer\n','Kundennummer\n0012\n0012','wrong\n0012'])assert.throws(()=>parseCustomerExport('excel',Buffer.from(v)),/SOURCE_FORMAT_INVALID/)
 assert.throws(()=>parseCustomerExport('excel',Buffer.from([255,254,1])),/SOURCE_FORMAT_INVALID/)
})
test('missing checkpoint denies before source handling',async t=>{const f=await fixture(t);f.setCheckpoint(null);await unlink(f.sap);assert.equal((await f.post('request')).body.code,'CHECKPOINT_GATE_DENIED')})
test('anchor update refusal does not leave a question',async t=>{
 const f=await fixture(t);f.denyAnchor();assert.equal((await f.post('request')).body.code,'ANCHOR_UPDATE_DENIED')
 f.enableAnchor();assert.equal(f.snapshot().entries.length,0)
})
test('stale checkpoint blocks after restart',async t=>{
 const f=await fixture(t),old=f.getCheckpoint(),q=await f.question();f.setCheckpoint(old);f.restart()
 assert.equal((await f.decide(q)).body.code,'CHECKPOINT_GATE_DENIED')
})
test('tampered persisted question denied',async t=>{
 const f=await fixture(t),q=await f.question(),db=new DatabaseSync(f.db)
 db.prepare('UPDATE bridge_state SET record=? WHERE id=?').run(JSON.stringify({...q,releaseAllowed:true}),q.id);db.close()
 assert.equal((await f.decide(q)).body.code,'STATE_INTEGRITY_FAILURE')
})
test('parallel requests to consume same decision create only one task',async t=>{
 const f=await fixture(t),q=await f.question();await f.decide(q)
 const results=await Promise.all([f.act(q),f.act(q)])
 assert.equal(results.filter(x=>x.status===200).length,1)
 assert.equal(f.snapshot().entries.filter(e=>e.type==='INTERNAL_REVIEW_CREATED').length,1)
})
test('explicit rejection cannot become task',async t=>{
 const f=await fixture(t),q=await f.question()
 assert.equal((await f.decide(q,{choice:'reject',connectorId:null})).status,200)
 assert.equal((await f.act(q)).body.code,'DECISION_REJECTED')
})
test('reads refuse scope revision change across export adapters',async t=>{
 const f=await fixture(t);let i=0
 await assert.rejects(loadCustomerFileSources({root:f.root,scope,authorize:async s=>({...s,revision:++i})}),/SCOPE_CHANGED/)
})
test('mandatory independent checkpoint configuration cannot be omitted',async t=>{
 const f=await fixture(t);assert.throws(()=>makeLocalCustomerBridgeHandler({...f.options,anchor:undefined}),/BRIDGE_CONFIG_INVALID/)
})
test('raw export byte hashes differ across equivalent normalized IDs',async t=>{
 const f=await fixture(t)
 const authorize=async s=>({...s,revision:1})
 const x=await loadCustomerFileSources({root:f.root,scope,authorize});await f.write(f.sap,'{ "CustomerID": "0012" }')
 const y=await loadCustomerFileSources({root:f.root,scope,authorize})
 assert.equal(x[0].record.CustomerID,y[0].record.CustomerID);assert.notEqual(x[0].record.sourceArtifact.sha256,y[0].record.sourceArtifact.sha256)
 assert.notEqual(x[0].envelope.sourceSha256,y[0].envelope.sourceSha256)
})
test('legacy anchored question cannot be consumed by the new source workflow',async t=>{
 const f=await fixture(t),q={id:'11111111-2222-4333-8444-555555555555',scope,revision:1,observations:[]}
 const db=openBridgeAudit(f.db,ids.clientId,{key:f.options.checkpointKey,anchor:f.options.anchor})
 db.append('QUESTION_CREATED',q);db.close()
 assert.equal((await f.decide(q)).body.code,'SOURCE_WORKFLOW_RECHECK_REQUIRED')
 assert.equal(f.snapshot().entries.length,1)
})
