import {createHash} from 'node:crypto'
import {mkdir,open,lstat,realpath,rm} from 'node:fs/promises'
import {constants as C} from 'node:fs'
import {join,resolve} from 'node:path'
import {makeProofLedger} from './petraplan-proof-ledger.mjs'
import {makeArchiveStore} from './petraplan-archive.mjs'
const digest=x=>createHash('sha256').update(JSON.stringify(x)).digest('hex')
const fail=code=>{throw Object.assign(new Error(code),{code})}
async function privateDir(p){const s=await lstat(p);if(!s.isDirectory()||s.uid!==process.getuid()||(s.mode&63)||await realpath(p)!==p)fail('BACKUP_DIRECTORY_INVALID')}
async function copy(src,dst,max){const f=await open(src,C.O_RDONLY|C.O_NOFOLLOW|C.O_NONBLOCK);try{const s=await f.stat();if(!s.isFile()||s.nlink!==1||s.uid!==process.getuid()||(s.mode&63)||s.size<1||s.size>max)fail('BACKUP_FILE_INVALID');const b=await f.readFile();if(b.length!==s.size)fail('BACKUP_FILE_INVALID');const o=await open(dst,C.O_WRONLY|C.O_CREAT|C.O_EXCL|C.O_NOFOLLOW,0o600);try{await o.writeFile(b);await o.sync()}finally{await o.close()}}finally{await f.close()}}
// Offline, per-scope staging. Never promotes or rewrites the anchor.
export async function stageScopeBackup({scope,ledgerRoot,archiveRoot,destination,keyHex,archiveKeys,anchor}){
 if(!anchor||typeof anchor.read!=='function'||typeof anchor.advance!=='function')fail('ANCHOR_NOT_CONFIGURED')
 for(const p of [ledgerRoot,archiveRoot])await privateDir(p)
 if(resolve(destination)!==destination)fail('BACKUP_DIRECTORY_INVALID')
 const archive=makeArchiveStore({...archiveKeys,root:archiveRoot})
 const ledger=makeProofLedger({root:ledgerRoot,keyHex,archive,requireArchive:true,encryptJournal:true,anchor,requireAnchor:true})
 await mkdir(destination,{mode:0o700}) // exclusive; never overwrite
 try{
 await privateDir(destination)
 const lr=join(destination,'ledger'),ar=join(destination,'archive');await mkdir(lr,{mode:0o700});await mkdir(ar,{mode:0o700})
 await ledger.transact(scope,async tx=>{
 const snap=tx.snapshot(),id=digest(snap.scope);if(!snap.events.length)fail('BACKUP_EMPTY')
 const ld=join(lr,id),ad=join(ar,id);await mkdir(ld,{mode:0o700});await mkdir(ad,{mode:0o700})
 await copy(join(ledgerRoot,id,'journal.json'),join(ld,'journal.json'),4*1024*1024)
 const seen=new Set();for(const e of snap.events){const r=e.data?.archive;if(!r){if(['CHECK_RECORDED','HANDOFF_PREPARED'].includes(e.type))fail('ARCHIVE_PROOF_REQUIRED');continue}const name=r.kind+'-'+r.archiveId+'.milaenc';await archive.restore({scope,receipt:r});if(seen.has(name))continue;seen.add(name);await privateDir(join(archiveRoot,id));await copy(join(archiveRoot,id,name),join(ad,name),256*1024*1024)}
 })
 const stagedArchive=makeArchiveStore({...archiveKeys,root:ar});const staged=makeProofLedger({root:lr,keyHex,archive:stagedArchive,requireArchive:true,encryptJournal:true,anchor,requireAnchor:true})
 return await staged.transact(scope,async tx=>{const snap=tx.snapshot();for(const e of snap.events)if(e.data?.archive)await stagedArchive.restore({scope,receipt:e.data.archive});return {status:'STAGED_NOT_ACTIVATED',seq:snap.events.length,hash:snap.events.at(-1).eventHash}})
 }catch(e){await rm(destination,{recursive:true,force:true});throw e}
}
