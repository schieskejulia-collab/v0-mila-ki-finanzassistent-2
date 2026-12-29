import {createHash,randomUUID} from 'node:crypto'
import {constants as C} from 'node:fs'
import {open,lstat,realpath,readdir,readFile,readlink,rename,unlink} from 'node:fs/promises'
import {join,isAbsolute,resolve,relative,sep} from 'node:path'
import {digest,exact,hex,receiptHash} from './bridge-anchor-protocol.mjs'

const fail=code=>{throw Object.assign(Error(code),{code})}
const hash=bytes=>bytes===null?null:createHash('sha256').update(bytes).digest('hex')
export const PENDING_NAME='pending.json'
const GATE='recovery.lock'
const ADMIN='maintenance.lock'
const LOCK_LIMIT=4096
async function exists(path){try{await lstat(path);return true}catch(e){if(e.code==='ENOENT')return false;throw e}}
async function readPrivate(path,max){
 let fd
 try{fd=await open(path,C.O_RDONLY|C.O_NOFOLLOW|C.O_NONBLOCK)}catch(e){if(e.code==='ENOENT')return null;throw e}
 try{
  const s=await fd.stat()
  if(!s.isFile()||s.nlink!==1||s.uid!==process.getuid()||(s.mode&0o077)!==0||s.size<1||s.size>max)fail('RECOVERY_FILE_INVALID')
  const b=Buffer.alloc(s.size+1);let n=0
  while(n<b.length){const {bytesRead}=await fd.read(b,n,b.length-n,null);if(!bytesRead)break;n+=bytesRead}
  if(n!==s.size)fail('RECOVERY_FILE_INVALID')
  return b.subarray(0,n)
 }finally{await fd.close()}
}
async function privateDir(path){
 const s=await lstat(path)
 if(!s.isDirectory()||s.isSymbolicLink()||s.uid!==process.getuid()||(s.mode&0o077)!==0||await realpath(path)!==path)fail('RECOVERY_DIRECTORY_INVALID')
}
export async function syncRecoveryDir(dir){
 const fd=await open(dir,C.O_RDONLY|C.O_DIRECTORY|C.O_NOFOLLOW)
 try{await fd.sync()}finally{await fd.close()}
}
async function writeExclusive(path,bytes){
 const fd=await open(path,C.O_WRONLY|C.O_CREAT|C.O_EXCL|C.O_NOFOLLOW,0o600)
 try{await fd.writeFile(bytes);await fd.sync()}finally{await fd.close()}
}
async function procStart(pid){
 let line
 try{line=await readFile('/proc/'+pid+'/stat','utf8')}catch(e){if(e.code==='ENOENT'||e.code==='ESRCH')return null;throw e}
 const end=line.lastIndexOf(')'),fields=line.slice(end+2).trim().split(/\s+/)
 if(end<0||!/^\d+$/.test(fields[19]??''))fail('RECOVERY_LOCK_UNKNOWN')
 return fields[19]
}
async function identity(){
 const bootId=(await readFile('/proc/sys/kernel/random/boot_id','utf8')).trim()
 const pidNamespace=await readlink('/proc/self/ns/pid')
 const start=await procStart(process.pid)
 if(!start||!bootId||!pidNamespace)fail('RECOVERY_LOCK_UNKNOWN')
 return {bootId,pidNamespace,start}
}
async function lockBytes(){
 const i=await identity()
 return Buffer.from(JSON.stringify({version:1,pid:process.pid,...i,token:randomUUID()}))
}
async function lockedState(raw){
 if(raw===null)return 'absent'
 try{
  const m=JSON.parse(raw.toString('utf8')),i=await identity()
  if(!exact(m,['version','pid','bootId','pidNamespace','start','token'])||m.version!==1||!Number.isSafeInteger(m.pid)||m.pid<1||
   typeof m.start!=='string'||!/^\d+$/.test(m.start)||typeof m.token!=='string'||
   m.bootId!==i.bootId||m.pidNamespace!==i.pidNamespace)return 'unknown'
  const start=await procStart(m.pid)
  return start===null||start!==m.start?'dead':'live'
 }catch{return 'unknown'}
}
// New runtime only. A recovery gate never permits a new normal transaction.
export async function acquireRecoverableLock(dir,name,busyCode){
 const lock=join(dir,name),bytes=await lockBytes()
 try{await writeExclusive(lock,bytes)}catch(e){if(e.code==='EEXIST')fail(busyCode);throw e}
 try{
  await syncRecoveryDir(dir)
  if(await exists(join(dir,GATE))||await exists(join(dir,ADMIN))||await exists(join(dir,PENDING_NAME))||
     (await readdir(dir)).some(n=>n.startsWith('tmp-')))fail('RECOVERY_REQUIRED')
 }catch(e){await unlink(lock);await syncRecoveryDir(dir);throw e}
 return lock
}
// Pending is encrypted and fsynced BEFORE requesting the external CAS. Never
// delete it on ambiguous failure. If even the stage write is interrupted, the
// unparseable candidate intentionally blocks normal use and automatic recovery.
export async function stageRecoverable(dir,bytes){
 const path=join(dir,PENDING_NAME)
 try{await writeExclusive(path,bytes)}catch(e){if(e.code==='EEXIST')fail('RECOVERY_REQUIRED');throw e}
 await syncRecoveryDir(dir)
 return path
}
const prefix=(old,next)=>next.length===old.length+1&&old.every((e,i)=>e.eventHash===next[i].eventHash)
const eventsOf=state=>state?.events??[]
const plan=(fields)=>Object.freeze({...fields,planSha256:digest(fields),releaseAllowed:false,execution:'not_executed'})

// A resolution capsule is immutable-by-convention and full-byte checked,
// not a new signed business event. Keep copies on a separately controlled
// medium; actual physical independence and storage durability are operational.
const contains=(a,b)=>{const r=relative(a,b);return r===''||(!r.startsWith('..'+sep)&&r!=='..'&&!isAbsolute(r))}
async function checkQuarantine(path,root,anchor){
 if(typeof path!=='string'||!isAbsolute(path)||resolve(path)!==path||
    [root,process.cwd()].some(p=>contains(p,path)||contains(path,p))||
    anchor.recoveryQuarantineAllowed?.(path)!==true)fail('RECOVERY_QUARANTINE_PATH_INVALID')
 await privateDir(path)
}
const b64=b=>b===null?null:b.toString('base64')
async function preserveCapsule(dir,result,receipt,raw,staged,lock,gate){
 if(!receipt||receiptHash(receipt)!==result.anchorReceiptSha256)fail('RECOVERY_EVIDENCE_INVALID')
 const name='resolution-'+result.planSha256+'.json'
 const bytes=Buffer.from(JSON.stringify({version:1,plan:result,signedAnchorReceipt:receipt,
   currentCiphertext:b64(raw),pendingCiphertext:b64(staged),normalLock:b64(lock),recoveryGate:b64(gate)})+'\n')
 const path=join(dir,name)
 try{await writeExclusive(path,bytes)}catch(e){if(e.code!=='EEXIST')throw e}
 // A complete identical capsule can be reused after a failed attempt. A
 // partial/tampered/existing different file never permits removing evidence.
 const saved=await readPrivate(path,bytes.length)
 if(saved===null||!saved.equals(bytes))fail('RECOVERY_CAPSULE_CONFLICT')
 const fd=await open(path,C.O_RDONLY|C.O_NOFOLLOW|C.O_NONBLOCK)
 try{await fd.sync()}finally{await fd.close()}
 await syncRecoveryDir(dir)
 return {name,sha256:hash(bytes),bytes}
}

// Verify an explicitly named historical capsule and its independently
// retained fingerprint. Proves contents, NOT whether deletion actually ran,
// NOT the latest anchor head, NOT physical independence.
async function verifyCapsule({root,scope,scopeHash,kind,maxBytes,decode,anchor,quarantineRoot,expectedPlanSha256,expectedCapsuleSha256}){
 if(!hex(expectedPlanSha256)||!hex(expectedCapsuleSha256)||typeof anchor.verifyHistoricalRecoveryReceipt!=='function')fail('RECOVERY_CONFIRMATION_REQUIRED')
 await checkQuarantine(quarantineRoot,root,anchor)
 const name='resolution-'+expectedPlanSha256+'.json'
 const bytes=await readPrivate(join(quarantineRoot,name),Math.ceil(maxBytes*8/3)+65536)
 if(!bytes||hash(bytes)!==expectedCapsuleSha256)fail('RECOVERY_CAPSULE_INVALID')
 try{
  const c=JSON.parse(new TextDecoder('utf-8',{fatal:true}).decode(bytes))
  if(!exact(c,['version','plan','signedAnchorReceipt','currentCiphertext','pendingCiphertext','normalLock','recoveryGate'])||c.version!==1)fail('RECOVERY_CAPSULE_INVALID')
  const {planSha256,releaseAllowed,execution,...p}=c.plan
  const gateMode=p.resolutionMode==='clear-dead-gate'
  if(!exact(p,['version','kind','scopeHash','lockStatus','lockSha256','currentSha256','pendingSha256','anchorSequence','anchorReceiptSha256','witnessMatches','resolutionMode','quarantineRootSha256',...(gateMode?['gateStatus','gateSha256']:[]),'status'])||
     p.version!==2||p.kind!==kind||p.scopeHash!==scopeHash||!['absent','dead'].includes(p.lockStatus)||!hex(p.quarantineRootSha256)||
     p.witnessMatches!==true||releaseAllowed!==false||execution!=='not_executed'||planSha256!==expectedPlanSha256||digest(p)!==planSha256||
     (gateMode?(p.status!=='CLEAR_DEAD_GATE'||p.gateStatus!=='dead'):p.resolutionMode!=='abort-uncommitted'||p.status!=='ABORT_UNCOMMITTED'))fail('RECOVERY_CAPSULE_INVALID')
  function unpack(v,h,max){
   if(v===null&&h===null)return null
   if(typeof v!=='string'||!hex(h))fail('RECOVERY_CAPSULE_INVALID')
   const b=Buffer.from(v,'base64')
   if(b.length<1||b.length>max||b.toString('base64')!==v||hash(b)!==h)fail('RECOVERY_CAPSULE_INVALID')
   return b
  }
  const raw=unpack(c.currentCiphertext,p.currentSha256,maxBytes),staged=unpack(c.pendingCiphertext,p.pendingSha256,maxBytes)
  const lock=unpack(c.normalLock,p.lockSha256,LOCK_LIMIT),gate=unpack(c.recoveryGate,gateMode?p.gateSha256:null,LOCK_LIMIT)
  if((p.lockStatus==='absent')!==(lock===null)||gateMode!==(gate!==null)||(!gateMode&&staged===null))fail('RECOVERY_CAPSULE_INVALID')
  const old=eventsOf(decode(raw)),next=staged===null?null:eventsOf(decode(staged))
  if(staged!==null&&!prefix(old,next))fail('RECOVERY_CAPSULE_INVALID')
  const r=c.signedAnchorReceipt
  if(!r||receiptHash(r)!==p.anchorReceiptSha256||r.checkpoint.sequence!==p.anchorSequence)fail('RECOVERY_CAPSULE_INVALID')
  const match=anchor.verifyHistoricalRecoveryReceipt(scopeHash,old,next,scope,r)
  if(match!=='current'&&!(gateMode&&match==='pending'))fail('RECOVERY_CAPSULE_INVALID')
  return {status:'CAPSULE_VERIFIED',planSha256,capsuleSha256:expectedCapsuleSha256,signatureValid:true,snapshotHashesValid:true,latestVerified:false,resolutionExecutionVerified:false,releaseAllowed:false,execution:'not_executed'}
 }catch{fail('RECOVERY_CAPSULE_INVALID')}
}

// Offline exact-head repair or explicitly selected, evidence-preserving
// cancellation. Never replay a business action or remove an anchored reservation.
export async function recoverAnchoredStore({root,dir,scope,scopeHash,kind,lockName,currentName,maxBytes,decode,anchor,verifyCandidate,action='inspect',maintenanceConfirmed=false,expectedPlanSha256,quarantineRoot,expectedCapsuleSha256}){
 if(action==='verify-capsule'){
  if(maintenanceConfirmed!==true)fail('RECOVERY_CONFIRMATION_REQUIRED')
  return verifyCapsule({root,scope,scopeHash,kind,maxBytes,decode,anchor,quarantineRoot,expectedPlanSha256,expectedCapsuleSha256})
 }
 const normalMode=['inspect','apply'].includes(action),abortMode=['inspect-abort','abort'].includes(action),gateMode=['inspect-gate','clear-gate'].includes(action)
 const applying=['apply','abort','clear-gate'].includes(action)
 if(maintenanceConfirmed!==true||(!normalMode&&!abortMode&&!gateMode)||
    (applying&&!hex(expectedPlanSha256))||typeof anchor?.recoveryMatch!=='function')fail('RECOVERY_CONFIRMATION_REQUIRED')
 if(!normalMode)await checkQuarantine(quarantineRoot,root,anchor)
 else if(quarantineRoot!==undefined)fail('RECOVERY_CONFIRMATION_REQUIRED')
 await privateDir(root);await privateDir(dir)
 const gate=join(dir,GATE),admin=join(dir,ADMIN),normal=join(dir,lockName),current=join(dir,currentName),pending=join(dir,PENDING_NAME)
 const guard=gateMode?admin:gate
 const guardBytes=await lockBytes()
 try{await writeExclusive(guard,guardBytes)}catch(e){if(e.code==='EEXIST')fail('RECOVERY_BUSY');throw e}
 try{
  await syncRecoveryDir(dir)
  if(!gateMode&&await exists(admin))fail('RECOVERY_BUSY')
  const lock=await readPrivate(normal,LOCK_LIMIT),lockStatus=await lockedState(lock)
  const gateRaw=gateMode?await readPrivate(gate,LOCK_LIMIT):null,gateStatus=gateMode?await lockedState(gateRaw):null
  const fields={version:normalMode?1:2,kind,scopeHash,lockStatus,lockSha256:hash(lock),currentSha256:null,pendingSha256:null,anchorSequence:null,anchorReceiptSha256:null,witnessMatches:false,
    ...(!normalMode?{resolutionMode:abortMode?'abort-uncommitted':'clear-dead-gate',quarantineRootSha256:digest(quarantineRoot)}:{}),
    ...(gateMode?{gateStatus,gateSha256:hash(gateRaw)}:{})}
  const hold=status=>{if(applying)fail(status==='HOLD_LIVE_LOCK'||status==='HOLD_UNKNOWN_LOCK'?'RECOVERY_LOCK_NOT_DEAD':'RECOVERY_HOLD');return plan({...fields,status})}
  if(lockStatus==='live'||lockStatus==='unknown')return hold(lockStatus==='live'?'HOLD_LIVE_LOCK':'HOLD_UNKNOWN_LOCK')
  if(gateMode&&gateStatus!=='dead')return hold(gateStatus==='live'?'HOLD_GATE_LIVE':gateStatus==='absent'?'HOLD_GATE_ABSENT':'HOLD_GATE_UNKNOWN')
  const names=await readdir(dir)
  if(names.some(n=>![GATE,...(gateMode?[ADMIN]:[]),lockName,currentName,PENDING_NAME].includes(n)))return hold('HOLD_UNRECOGNIZED_FILES')
  let raw,staged,old,next
  try{
   raw=await readPrivate(current,maxBytes);staged=await readPrivate(pending,maxBytes)
   old=decode(raw);next=staged===null?null:decode(staged)
  }catch{return hold('HOLD_INVALID_SNAPSHOT')}
  fields.currentSha256=hash(raw);fields.pendingSha256=hash(staged)
  const oldEvents=eventsOf(old),nextEvents=next===null?null:eventsOf(next)
  if(staged!==null&&(!nextEvents||!prefix(oldEvents,nextEvents)))return hold('HOLD_NOT_ONE_EXTENSION')
  const observed=await anchor.recoveryMatch(scopeHash,oldEvents,nextEvents,scope)
  fields.anchorSequence=observed.sequence;fields.anchorReceiptSha256=observed.receiptSha256;fields.witnessMatches=observed.witnessMatches
  let status=observed.matched==='pending'?'PROMOTE_COMMITTED':
    observed.matched==='current'?(staged!==null?'HOLD_UNCOMMITTED':lockStatus==='dead'?'CLEAR_STALE_LOCK':'CLEAN'):'HOLD_DIVERGENT'
  if(abortMode)status=status==='HOLD_UNCOMMITTED'?'ABORT_UNCOMMITTED':status==='PROMOTE_COMMITTED'?'HOLD_ALREADY_COMMITTED':status==='HOLD_DIVERGENT'?status:'HOLD_NOTHING_TO_ABORT'
  if(gateMode&&observed.matched!==null)status='CLEAR_DEAD_GATE'
  if(['PROMOTE_COMMITTED','CLEAR_STALE_LOCK','ABORT_UNCOMMITTED','CLEAR_DEAD_GATE'].includes(status)&&!observed.witnessMatches)status='WITNESS_REQUIRED'
  if((status==='PROMOTE_COMMITTED'||status==='CLEAR_DEAD_GATE'&&observed.matched==='pending')&&verifyCandidate){
   try{await verifyCandidate(next)}catch{status='HOLD_EVIDENCE_INVALID'}
  }
  const result=plan({...fields,status})
  if(!applying)return result
  const allowed=normalMode?['PROMOTE_COMMITTED','CLEAR_STALE_LOCK']:abortMode?['ABORT_UNCOMMITTED']:['CLEAR_DEAD_GATE']
  if(!allowed.includes(status))fail('RECOVERY_HOLD')
  if(result.planSha256!==expectedPlanSha256)fail('RECOVERY_PLAN_CHANGED')
  const checkBytes=async()=>{
   if(hash(await readPrivate(guard,LOCK_LIMIT))!==hash(guardBytes)||
      hash(await readPrivate(current,maxBytes))!==fields.currentSha256||hash(await readPrivate(pending,maxBytes))!==fields.pendingSha256||
      hash(await readPrivate(normal,LOCK_LIMIT))!==fields.lockSha256||
      (lockStatus==='dead'&&await lockedState(lock)!=='dead')||
      (gateMode&&(hash(await readPrivate(gate,LOCK_LIMIT))!==fields.gateSha256||await lockedState(gateRaw)!=='dead'))||
      (!gateMode&&await exists(admin)))fail('RECOVERY_PLAN_CHANGED')
  }
  const checkHead=async()=>{
   const again=await anchor.recoveryMatch(scopeHash,oldEvents,nextEvents,scope)
   if(again.matched!==observed.matched||again.receiptSha256!==observed.receiptSha256||!again.witnessMatches)fail('RECOVERY_PLAN_CHANGED')
   return again
  }
  await checkBytes();const again=await checkHead()
  let evidence=null
  if(!normalMode){
   // Evidence must exist and be fsynced BEFORE removing a single byte.
   // If the operator interrupts this action, the old gate/pending or its
   // independently preserved exact copy survives. Recheck after the write.
   await checkQuarantine(quarantineRoot,root,anchor)
   evidence=await preserveCapsule(quarantineRoot,result,again.receipt,raw,staged,lock,gateRaw)
   await checkBytes();await checkHead()
   const saved=await readPrivate(join(quarantineRoot,evidence.name),evidence.bytes.length)
   if(!saved||!saved.equals(evidence.bytes))fail('RECOVERY_CAPSULE_CONFLICT')
  }
  if(status==='PROMOTE_COMMITTED'){await rename(pending,current);await syncRecoveryDir(dir)}
  if(status==='ABORT_UNCOMMITTED'){await unlink(pending);await syncRecoveryDir(dir)}
  if(status==='CLEAR_DEAD_GATE'){await unlink(gate);await syncRecoveryDir(dir)}
  // Gate clearing never clears a second lock or alters either state.
  if(!gateMode&&lockStatus==='dead'){await unlink(normal);await syncRecoveryDir(dir)}
  return {...result,status:normalMode?'RECOVERED':abortMode?'ABORTED_UNCOMMITTED':'GATE_CLEARED',
    restored:status==='PROMOTE_COMMITTED',staleLockCleared:!gateMode&&lockStatus==='dead',
    ...(evidence?{capsuleName:evidence.name,capsuleSha256:evidence.sha256,anchoredStateChanged:false,executedBusinessAction:false}: {})}
 }finally{
  // Never remove a guard that no longer belongs to this process.
  const currentGuard=await readPrivate(guard,LOCK_LIMIT)
  if(!currentGuard||!currentGuard.equals(guardBytes))fail('RECOVERY_GUARD_CHANGED')
  await unlink(guard);await syncRecoveryDir(dir)
 }
}
