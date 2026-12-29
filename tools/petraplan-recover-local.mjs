#!/usr/bin/env node
// Offline-only entry point: never called from a web request. The operator must
// stop all app workers, retain the independent current signed witness, inspect,
// and explicitly confirm the exact plan digest to apply.
import {constants as C} from 'node:fs'
import {open,lstat,realpath} from 'node:fs/promises'
import {isAbsolute,resolve,dirname} from 'node:path'
import {recoverableLocalBusinessFromEnv} from '../lib/mila-core/petraplan-business-store.mjs'
import {recoverableLocalLedgerFromEnv} from '../lib/mila-core/petraplan-review.mjs'
import {hex} from '../lib/mila-core/bridge-anchor-protocol.mjs'
function deny(code){throw Object.assign(Error(code),{code})}
async function scopeFile(path){
 if(typeof path!=='string'||!isAbsolute(path)||resolve(path)!==path)deny('RECOVERY_SCOPE_FILE_INVALID')
 const dir=dirname(path),ds=await lstat(dir)
 if(!ds.isDirectory()||ds.uid!==process.getuid()||(ds.mode&0o077)!==0||await realpath(dir)!==dir)deny('RECOVERY_SCOPE_FILE_INVALID')
 const fd=await open(path,C.O_RDONLY|C.O_NOFOLLOW|C.O_NONBLOCK)
 try{
  const s=await fd.stat()
  if(!s.isFile()||s.nlink!==1||s.uid!==process.getuid()||(s.mode&0o077)!==0||s.size<1||s.size>4096)deny('RECOVERY_SCOPE_FILE_INVALID')
  const b=Buffer.alloc(4097);let n=0
  while(n<b.length){const {bytesRead}=await fd.read(b,n,b.length-n,null);if(!bytesRead)break;n+=bytesRead}
  if(n<1||n>4096||n!==s.size)deny('RECOVERY_SCOPE_FILE_INVALID')
  return JSON.parse(new TextDecoder('utf-8',{fatal:true}).decode(b.subarray(0,n)))
 }finally{await fd.close()}
}
try{
 const [action,kind,path,confirmation,...tail]=process.argv.slice(2)
 const normal=['inspect','apply'].includes(action),resolution=['inspect-abort','abort','inspect-gate','clear-gate'].includes(action)
 const apply=['apply','abort','clear-gate'].includes(action),verify=action==='verify-capsule'
 if((!normal&&!resolution&&!verify)||!['business','document'].includes(kind)||confirmation!=='--confirmed-offline-maintenance')deny('RECOVERY_CONFIRMATION_REQUIRED')
 const quarantineRoot=resolution||verify?tail[0]:undefined,planSha256=apply?tail[resolution?1:0]:verify?tail[1]:undefined,expectedCapsuleSha256=verify?tail[2]:undefined
 if(tail.length!==(verify?3:Number(resolution)+Number(apply))||((apply||verify)&&!hex(planSha256))||(verify&&!hex(expectedCapsuleSha256)))deny('RECOVERY_CONFIRMATION_REQUIRED')
 const scope=await scopeFile(path)
 const store=kind==='business'?recoverableLocalBusinessFromEnv():recoverableLocalLedgerFromEnv()
 const result=await store.recover(scope,{action,maintenanceConfirmed:true,expectedPlanSha256:planSha256,quarantineRoot,expectedCapsuleSha256})
 process.stdout.write(JSON.stringify(result,null,2)+'\n')
 if(result.status.startsWith('HOLD_')||result.status==='WITNESS_REQUIRED')process.exitCode=2
}catch(e){
 const code=typeof e?.code==='string'&&/^(RECOVERY|ANCHOR|BUSINESS|LEDGER|ARCHIVE)_[A-Z_]+$/.test(e.code)?e.code:'RECOVERY_DENIED'
 process.stderr.write(JSON.stringify({status:'DENIED',code,releaseAllowed:false,execution:'not_executed'})+'\n')
 process.exitCode=1
}
