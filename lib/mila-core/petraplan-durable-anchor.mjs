import {createPublicKey} from 'node:crypto'
import {constants,openSync,closeSync,fstatSync,readSync,mkdirSync,fsyncSync,writeFileSync,readdirSync} from 'node:fs'
import {dirname,isAbsolute,resolve,relative,sep} from 'node:path'
import {proofScopeHash,ledgerError} from './petraplan-proof-ledger.mjs'
import {signBridgeCheckpoint} from './bridge-checkpoint.mjs'
import {createBridgeAnchorClient} from './bridge-anchor-client.mjs'
import {assertPrivateAnchorDirectory,assertPrivateAnchorFile} from './bridge-anchor-store.mjs'
import {businessScopeHash,BUSINESS_EVENT_TYPES,BUSINESS_EVENT_LIMIT} from './petraplan-business-commitment.mjs'
import {ZERO,digest,exact,hex,sameCheckpoint,receiptHash,verifyAnchorReceipt} from './bridge-anchor-protocol.mjs'

const fail=code=>{throw ledgerError(code)}
const types=new Set(['CHECK_STARTED','CHECK_FAILED','CHECK_RECORDED','APPROVED','HANDOFF_PREPARED','INVALIDATED'])
const maxEvents=2000
const head=events=>({seq:events.length,hash:events.at(-1)?.eventHash??null})
const sameHead=(a,b)=>exact(a,['seq','hash'])&&a.seq===b.seq&&a.hash===b.hash
export const petraPlanAnchorStream=scope=>'pp-'+proofScopeHash(scope)

// Commit only opaque event digests. The signed remote checkpoint is a binding
// to the complete local history, not an attestation of invoice correctness.
function commitment(events,scopeHash,kind){
 const allowed=kind==='business'?BUSINESS_EVENT_TYPES:types,limit=kind==='business'?BUSINESS_EVENT_LIMIT:maxEvents,prefix=kind==='business'?'PETRAPLAN_BUSINESS_':'PETRAPLAN_'
 if(!Array.isArray(events)||events.length>limit||!hex(scopeHash))fail('ANCHOR_LEDGER_INVALID')
 let previous=ZERO,oldPrev=null
 const entries=[]
 for(const [i,e] of events.entries()){
  if(!exact(e,['seq','prev','type','at','data','eventHash'])||e.seq!==i+1||e.prev!==oldPrev||!allowed.has(e.type)||!hex(e.eventHash)||
     digest({seq:e.seq,prev:e.prev,type:e.type,at:e.at,data:e.data})!==e.eventHash)fail('ANCHOR_LEDGER_INVALID')
  const body={sequence:e.seq,previous,type:prefix+e.type,questionId:scopeHash,revision:1,recordSha256:e.eventHash}
  const entry={...body,sha256:digest(body)}
  entries.push(entry);previous=entry.sha256;oldPrev=e.eventHash
 }
 return {entries,head:previous}
}
function translateError(e){
 if(e?.code?.startsWith('ANCHOR_'))throw e
 const message=e?.message
 // Keep protocol errors stable without leaking file paths, keys or internal details.
 if(typeof message==='string'&&/^ANCHOR_[A-Z_]+$/.test(message))fail(message)
 fail('ANCHOR_UNAVAILABLE')
}
function guarded(fn){try{return fn()}catch(e){translateError(e)}}
export function makePetraPlanDurableAnchor(options={}){return makeDurableEventAnchor(options,'document')}
export function makePetraPlanBusinessDurableAnchor(options={}){return makeDurableEventAnchor(options,'business')}
function makeDurableEventAnchor({serviceConfigPath,streams,forbiddenKeys=[],recoveryProtectedRoots},kind){
 const scopeDigest=kind==='business'?businessScopeHash:proofScopeHash,prefix=kind==='business'?'pb-':'pp-'
 if(!Array.isArray(streams)||streams.length<1||streams.length>128)fail('ANCHOR_CONFIG_INVALID')
 const keys=new Set(forbiddenKeys.filter(hex)),byScope=new Map()
 for(const s of streams){
  const scopeHash=scopeDigest(s.scope),tenant=prefix+scopeHash
  if(byScope.has(scopeHash)||!Buffer.isBuffer(s.checkpointKey)||s.checkpointKey.length!==32||!Buffer.isBuffer(s.accessKey)||s.accessKey.length!==32||!s.minimumReceipt)fail('ANCHOR_CONFIG_INVALID')
  for(const key of [s.checkpointKey,s.accessKey]){
   const k=key.toString('hex');if(keys.has(k))fail('ANCHOR_CONFIG_INVALID');keys.add(k)
  }
  const client=guarded(()=>createBridgeAnchorClient({tenantId:tenant,serviceConfigPath,accessKey:s.accessKey,pinnedPublicKey:s.pinnedPublicKey,minimumReceipt:s.minimumReceipt}))
  byScope.set(scopeHash,{tenant,key:Buffer.from(s.checkpointKey),client,publicKey:s.pinnedPublicKey?.type==='public'?s.pinnedPublicKey:createPublicKey(s.pinnedPublicKey),minimumReceiptHash:receiptHash(s.minimumReceipt)})
 }
 function stream(scopeHash,scope){
  if(scopeDigest(scope)!==scopeHash||!byScope.has(scopeHash))fail('ANCHOR_SCOPE_NOT_PROVISIONED')
  return byScope.get(scopeHash)
 }
 const cp=(events,scopeHash,s)=>signBridgeCheckpoint(commitment(events,scopeHash,kind),s.tenant,s.key)
 return Object.freeze({
  recoveryQuarantineAllowed(path){
   return Array.isArray(recoveryProtectedRoots)&&!recoveryProtectedRoots.some(root=>inside(root,path)||inside(path,root))
  },
  read(scopeHash,events,scope){
   return guarded(()=>{
    const s=stream(scopeHash,scope),expected=cp(events,scopeHash,s)
    if(!sameCheckpoint(s.client.read(s.tenant),expected))fail('ANCHOR_MISMATCH')
    return head(events)
   })
  },
  // Exactly one nonce-bound, signed service read for BOTH candidate heads.
  // Recovery additionally demands the independently retained receipt match
  // this actual live head, rather than merely being an older valid floor.
  recoveryMatch(scopeHash,current,pending,scope){
   return guarded(()=>{
    const s=stream(scopeHash,scope),old=cp(current,scopeHash,s),next=pending===null?null:cp(pending,scopeHash,s)
    const receipt=s.client.readReceipt(s.tenant),h=receiptHash(receipt)
    return {matched:sameCheckpoint(receipt.checkpoint,old)?'current':next&&sameCheckpoint(receipt.checkpoint,next)?'pending':null,
      sequence:receipt.checkpoint.sequence,receiptSha256:h,witnessMatches:h===s.minimumReceiptHash,receipt}
   })
  },
  // Historical capsule verification never contacts the service or adjusts
  // the retained floor. A valid old signature does not establish freshness.
  verifyHistoricalRecoveryReceipt(scopeHash,current,pending,scope,receipt){
   return guarded(()=>{
    const s=stream(scopeHash,scope)
    if(!verifyAnchorReceipt(receipt,s.tenant,s.publicKey))fail('ANCHOR_WITNESS_INVALID')
    const old=cp(current,scopeHash,s),next=pending===null?null:cp(pending,scopeHash,s)
    return sameCheckpoint(receipt.checkpoint,old)?'current':next&&sameCheckpoint(receipt.checkpoint,next)?'pending':null
   })
  },
  advance(scopeHash,previous,next,event,events,scope){
   return guarded(()=>{
    const s=stream(scopeHash,scope),extended=[...events,event]
    if(!sameHead(previous,head(events))||!sameHead(next,head(extended)))fail('ANCHOR_LEDGER_INVALID')
    const before=cp(events,scopeHash,s),afterSnapshot=commitment(extended,scopeHash,kind)
    const after=signBridgeCheckpoint(afterSnapshot,s.tenant,s.key)
    return s.client.compareAndSet(s.tenant,before,after,afterSnapshot.entries.at(-1))
   })
  },
 })
}
const inside=(parent,child)=>{
 if(typeof parent!=='string'||!isAbsolute(parent)||typeof child!=='string'||!isAbsolute(child))return false
 const rel=relative(parent,child)
 return rel===''||(!rel.startsWith('..'+sep)&&rel!=='..'&&!isAbsolute(rel))
}
function safeJson(path,forbiddenRoots,limit=131072){
 if(typeof path!=='string'||!isAbsolute(path)||resolve(path)!==path||forbiddenRoots.some(root=>inside(root,path)))fail('ANCHOR_CONFIG_INVALID')
 assertPrivateAnchorDirectory(dirname(path));assertPrivateAnchorFile(path)
 const fd=openSync(path,constants.O_RDONLY|constants.O_NOFOLLOW|constants.O_NONBLOCK)
 try{
  const s=fstatSync(fd)
  if(!s.isFile()||s.nlink!==1||(s.mode&0o077)!==0||s.uid!==process.getuid()||s.size<1||s.size>limit)fail('ANCHOR_CONFIG_INVALID')
  // Bounded allocation even if the file grows between stat and read.
  const bytes=Buffer.alloc(limit+1);let n=0
  while(n<bytes.length){const count=readSyncBounded(fd,bytes,n);if(!count)break;n+=count}
  if(n<1||n>limit)fail('ANCHOR_CONFIG_INVALID')
  return JSON.parse(new TextDecoder('utf-8',{fatal:true}).decode(bytes.subarray(0,n)))
 }finally{closeSync(fd)}
}
// Kept separate to make the bounded local file read explicit.
function readSyncBounded(fd,bytes,n){return readSync(fd,bytes,n,bytes.length-n,null)}
export function durablePetraPlanAnchorFromEnv(env=process.env){
 const {serviceConfigPath,streams,forbiddenKeys,recoveryProtectedRoots}=loadAnchorConfig(env,false)
 return makePetraPlanDurableAnchor({serviceConfigPath,streams,forbiddenKeys,recoveryProtectedRoots})
}
export function durableBusinessAnchorFromEnv(env=process.env){
 const {serviceConfigPath,businessStreams,forbiddenKeys,recoveryProtectedRoots}=loadAnchorConfig(env,true)
 return makePetraPlanBusinessDurableAnchor({serviceConfigPath,streams:businessStreams,forbiddenKeys,recoveryProtectedRoots})
}
// V1 remains readable for old standalone document tests, never as the strict
// business factory. V2 checks key reuse across both namespaces in one manifest.
function loadAnchorConfig(env,requireBusiness){
 try{
  const configPath=env.MILA_PETRAPLAN_ANCHOR_CONFIG
  if(!configPath)fail('ANCHOR_NOT_CONFIGURED')
  const roots=[process.cwd(),env.MILA_PETRAPLAN_LEDGER_ROOT,env.MILA_PETRAPLAN_ARCHIVE_ROOT,env.MILA_PETRAPLAN_CONTEXT_ROOT]
  const cfg=safeJson(configPath,roots),v2=cfg?.version===2
  if(!exact(cfg,v2?['version','serviceConfigPath','pinnedPublicKeyPem','streams','businessStreams']:['version','serviceConfigPath','pinnedPublicKeyPem','streams'])||
     (!v2&&cfg.version!==1)||(requireBusiness&&!v2)||
     typeof cfg.serviceConfigPath!=='string'||!isAbsolute(cfg.serviceConfigPath)||resolve(cfg.serviceConfigPath)!==cfg.serviceConfigPath||
     roots.some(root=>inside(root,cfg.serviceConfigPath))||dirname(cfg.serviceConfigPath)===dirname(configPath)||
     typeof cfg.pinnedPublicKeyPem!=='string'||!cfg.pinnedPublicKeyPem.includes('BEGIN PUBLIC KEY')||cfg.pinnedPublicKeyPem.includes('PRIVATE KEY')||
     !Array.isArray(cfg.streams)||cfg.streams.length<1||cfg.streams.length>128||
     (v2&&(!Array.isArray(cfg.businessStreams)||cfg.businessStreams.length<1||cfg.streams.length+cfg.businessStreams.length>128)))fail('ANCHOR_CONFIG_INVALID')
  const readStream=s=>{
   if(!exact(s,['scope','checkpointKeyHex','accessKeyHex','minimumReceiptPath'])||!hex(s.checkpointKeyHex)||!hex(s.accessKeyHex))fail('ANCHOR_CONFIG_INVALID')
   return {scope:s.scope,checkpointKey:Buffer.from(s.checkpointKeyHex,'hex'),accessKey:Buffer.from(s.accessKeyHex,'hex'),
    pinnedPublicKey:cfg.pinnedPublicKeyPem,minimumReceipt:safeJson(s.minimumReceiptPath,[...roots,dirname(configPath),dirname(cfg.serviceConfigPath)],16384)}
  }
  const streams=cfg.streams.map(readStream)
  const businessStreams=v2?cfg.businessStreams.map(readStream):[]
  const docScopes=streams.map(s=>proofScopeHash(s.scope))
  const businessScopes=businessStreams.map(s=>{
   if(!exact(s.scope,['actorId','clientId']))fail('ANCHOR_CONFIG_INVALID')
   return businessScopeHash(s.scope)
  })
  if(new Set(docScopes).size!==docScopes.length||new Set(businessScopes).size!==businessScopes.length||
     (v2&&streams.some(s=>!businessScopes.includes(businessScopeHash(s.scope)))))fail('ANCHOR_CONFIG_INVALID')
  const retired=env.MILA_PETRAPLAN_ARCHIVE_RETIRED_KEYS?JSON.parse(env.MILA_PETRAPLAN_ARCHIVE_RETIRED_KEYS):[]
  const forbiddenKeys=[env.MILA_PETRAPLAN_LEDGER_KEY,env.MILA_PETRAPLAN_ARCHIVE_KEY,env.MILA_PETRAPLAN_CONTEXT_KEY,...retired.map(k=>k?.keyHex)]
  const keys=[...streams,...businessStreams].flatMap(s=>[s.checkpointKey,s.accessKey].map(k=>k.toString('hex')))
  if(new Set(keys).size!==keys.length||keys.some(k=>forbiddenKeys.includes(k)))fail('ANCHOR_CONFIG_INVALID')
  const recoveryProtectedRoots=[...roots,env.MILA_PETRAPLAN_CONTROL_ROOT,env.MILA_PETRAPLAN_ORIGIN_ROOT,
   dirname(configPath),dirname(cfg.serviceConfigPath),...[...cfg.streams,...(cfg.businessStreams??[])].map(s=>dirname(s.minimumReceiptPath))]
  return {serviceConfigPath:cfg.serviceConfigPath,streams,businessStreams,forbiddenKeys,configPath,pinnedPublicKeyPem:cfg.pinnedPublicKeyPem,recoveryProtectedRoots}
 }catch(e){if(e?.code?.startsWith('ANCHOR_'))throw e;fail('ANCHOR_CONFIG_INVALID')}
}

// Export a complete set only while all application writers are stopped.
// Two full signed sweeps catch observable changes but are NOT an atomic
// cross-stream snapshot or a physical independence guarantee.
function witnessSetConfig(env){
 const cfg=loadAnchorConfig(env,true)
 const streams=[...cfg.streams.map(s=>({...s,tenant:petraPlanAnchorStream(s.scope)})),
  ...cfg.businessStreams.map(s=>({...s,tenant:'pb-'+businessScopeHash(s.scope)}))]
 streams.sort((a,b)=>a.tenant.localeCompare(b.tenant))
 return {...cfg,all:streams}
}
function witnessDirectory(path,cfg,env,{create=false}={}){
 const roots=[process.cwd(),env.MILA_PETRAPLAN_LEDGER_ROOT,env.MILA_PETRAPLAN_CONTEXT_ROOT,env.MILA_PETRAPLAN_ARCHIVE_ROOT,dirname(cfg.configPath),dirname(cfg.serviceConfigPath)]
 if(typeof path!=='string'||!isAbsolute(path)||resolve(path)!==path||roots.some(root=>inside(root,path)||inside(path,root)))fail('RECOVERY_WITNESS_PATH_INVALID')
 assertPrivateAnchorDirectory(create?dirname(path):path)
}
function writeWitnessFile(path,value){
 const fd=openSync(path,constants.O_WRONLY|constants.O_CREAT|constants.O_EXCL|constants.O_NOFOLLOW,0o600)
 try{writeFileSync(fd,JSON.stringify(value,null,2)+'\n');fsyncSync(fd)}finally{closeSync(fd)}
}
function syncWitnessDir(path){
 const fd=openSync(path,constants.O_RDONLY|constants.O_DIRECTORY|constants.O_NOFOLLOW)
 try{fsyncSync(fd)}finally{closeSync(fd)}
}
export function capturePetraPlanWitnessSet(env=process.env,{destination,maintenanceConfirmed=false}={}){
 if(maintenanceConfirmed!==true)fail('RECOVERY_CONFIRMATION_REQUIRED')
 const cfg=witnessSetConfig(env)
 witnessDirectory(destination,cfg,env,{create:true})
 const clients=cfg.all.map(s=>({tenant:s.tenant,client:guarded(()=>createBridgeAnchorClient({tenantId:s.tenant,serviceConfigPath:cfg.serviceConfigPath,accessKey:s.accessKey,pinnedPublicKey:s.pinnedPublicKey,minimumReceipt:s.minimumReceipt}))}))
 const sweep=()=>clients.map(({tenant,client})=>({tenant,receipt:guarded(()=>client.readReceipt(tenant))}))
 const first=sweep(),second=sweep()
 if(first.some((r,i)=>receiptHash(r.receipt)!==receiptHash(second[i].receipt)))fail('RECOVERY_WITNESS_SET_CHANGED')
 const entries=second.map(o=>({tenant:o.tenant,sequence:o.receipt.checkpoint.sequence,receiptSha256:receiptHash(o.receipt)}))
 const manifest={version:1,entries,setSha256:digest(entries),observedStable:true,atomicSnapshot:false}
 // Brand new owner-only directory; manifest written last. Incomplete export
 // is never treated as a finished set. No source witness is modified.
 mkdirSync(destination,{mode:0o700})
 for(const {tenant,receipt} of second)writeWitnessFile(destination+'/'+tenant+'.json',receipt)
 writeWitnessFile(destination+'/manifest.json',manifest)
 syncWitnessDir(destination);syncWitnessDir(dirname(destination))
 return {captured:true,streams:entries.length,setSha256:manifest.setSha256,atomicSnapshot:false,releaseAllowed:false,execution:'not_executed'}
}
export function verifyPetraPlanWitnessSet(env=process.env,{destination}={}){
 const cfg=witnessSetConfig(env)
 witnessDirectory(destination,cfg,env)
 const expectedFiles=['manifest.json',...cfg.all.map(s=>s.tenant+'.json')].sort()
 const files=readdirSync(destination).sort()
 if(files.length!==expectedFiles.length||files.some((f,i)=>f!==expectedFiles[i]))fail('RECOVERY_WITNESS_SET_INVALID')
 const manifest=safeJson(destination+'/manifest.json',[],131072)
 if(!exact(manifest,['version','entries','setSha256','observedStable','atomicSnapshot'])||manifest.version!==1||
    manifest.observedStable!==true||manifest.atomicSnapshot!==false||!Array.isArray(manifest.entries)||
    manifest.entries.length!==cfg.all.length||manifest.setSha256!==digest(manifest.entries))fail('RECOVERY_WITNESS_SET_INVALID')
 const publicKey=createPublicKey(cfg.pinnedPublicKeyPem)
 for(const [i,s] of cfg.all.entries()){
  const entry=manifest.entries[i]
  if(!exact(entry,['tenant','sequence','receiptSha256'])||entry.tenant!==s.tenant||!hex(entry.receiptSha256))fail('RECOVERY_WITNESS_SET_INVALID')
  const receipt=safeJson(destination+'/'+s.tenant+'.json',[],16384)
  if(!verifyAnchorReceipt(s.minimumReceipt,s.tenant,publicKey)||!verifyAnchorReceipt(receipt,s.tenant,publicKey)||receiptHash(receipt)!==entry.receiptSha256||
      receipt.checkpoint.sequence!==entry.sequence||entry.sequence<s.minimumReceipt.checkpoint.sequence||
      (entry.sequence===s.minimumReceipt.checkpoint.sequence&&entry.receiptSha256!==receiptHash(s.minimumReceipt)))fail('RECOVERY_WITNESS_SET_INVALID')
 }
 return {signatureValid:true,streams:manifest.entries.length,setSha256:manifest.setSha256,latestVerified:false,atomicSnapshot:false,releaseAllowed:false,execution:'not_executed'}
}
