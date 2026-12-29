import {DatabaseSync} from 'node:sqlite'
import {createPublicKey} from 'node:crypto'
import {constants,openSync,closeSync,lstatSync,realpathSync,fsyncSync} from 'node:fs'
import {isAbsolute,resolve,join} from 'node:path'
import {authenticateBridgeCheckpoint,signBridgeCheckpoint} from './bridge-checkpoint.mjs'
import {ZERO,MAX_SEQUENCE,exact,id,hex,validCheckpoint,sameCheckpoint,validExtension,signAnchorReceipt,verifyAnchorReceipt,receiptHash,validWitness} from './bridge-anchor-protocol.mjs'

const filename='bridge-anchor.sqlite'
export function assertPrivateAnchorDirectory(dir){
 if(typeof dir!=='string'||!isAbsolute(dir)||resolve(dir)!==dir)throw Error('ANCHOR_DIRECTORY_UNSAFE')
 const st=lstatSync(dir)
 if(!st.isDirectory()||st.isSymbolicLink()||st.uid!==process.getuid()||(st.mode&0o077)!==0||realpathSync(dir)!==dir)throw Error('ANCHOR_DIRECTORY_UNSAFE')
}
export function assertPrivateAnchorFile(path){
 const st=lstatSync(path)
 if(!st.isFile()||st.isSymbolicLink()||st.uid!==process.getuid()||(st.mode&0o077)!==0||st.nlink!==1||realpathSync(path)!==path)throw Error('ANCHOR_FILE_UNSAFE')
}
function config({directory,signingKey,tenants}){
 assertPrivateAnchorDirectory(directory)
 if(signingKey?.type!=='private'||signingKey?.asymmetricKeyType!=='ed25519'||!(tenants instanceof Map)||tenants.size<1||tenants.size>128)throw Error('ANCHOR_CONFIG_INVALID')
 const keys=new Map()
 for(const [tenant,v] of tenants){
  if(!id(tenant)||!Buffer.isBuffer(v?.checkpointKey)||v.checkpointKey.length!==32||!Buffer.isBuffer(v?.accessKey)||v.accessKey.length!==32||v.checkpointKey.equals(v.accessKey))throw Error('ANCHOR_CONFIG_INVALID')
  keys.set(tenant,{checkpointKey:Buffer.from(v.checkpointKey),accessKey:Buffer.from(v.accessKey)})
 }
 // No key reuse between tenants or between access and checkpoint purposes.
 const all=[...keys.values()].flatMap(k=>[k.checkpointKey.toString('hex'),k.accessKey.toString('hex')])
 if(new Set(all).size!==all.length)throw Error('ANCHOR_CONFIG_INVALID')
 return {directory,path:join(directory,filename),signingKey,publicKey:createPublicKey(signingKey),keys}
}
function connect(path){const db=new DatabaseSync(path);try{db.exec('PRAGMA busy_timeout=5000; PRAGMA journal_mode=DELETE; PRAGMA synchronous=FULL; PRAGMA trusted_schema=OFF');return db}catch(e){db.close();throw e}}
function transaction(db,fn){db.exec('BEGIN IMMEDIATE');try{const result=fn();db.exec('COMMIT');return result}catch(e){try{db.exec('ROLLBACK')}catch{};throw e}}
function fsyncPath(path,flags){const fd=openSync(path,flags);try{fsyncSync(fd)}finally{closeSync(fd)}}

// Explicit offline genesis, never from a network request. No overwrite or reset.
// Refuse existing path, including a partial provision after a crash.
export function provisionBridgeAnchor(options){
 const c=config(options)
 const fd=openSync(c.path,constants.O_WRONLY|constants.O_CREAT|constants.O_EXCL|constants.O_NOFOLLOW,0o600);closeSync(fd)
 const db=connect(c.path)
 try{transaction(db,()=>{
  db.exec('CREATE TABLE heads (tenant TEXT PRIMARY KEY,seq INTEGER NOT NULL,receipt_sha256 TEXT NOT NULL); CREATE TABLE receipts (tenant TEXT NOT NULL,seq INTEGER NOT NULL,receipt TEXT NOT NULL,PRIMARY KEY(tenant,seq)) WITHOUT ROWID;')
  const insert=db.prepare('INSERT INTO receipts VALUES (?,?,?)'),head=db.prepare('INSERT INTO heads VALUES (?,?,?)')
  for(const [tenant,key] of c.keys){
   const cp=signBridgeCheckpoint({entries:[],head:ZERO},tenant,key.checkpointKey)
   const receipt=signAnchorReceipt(cp,null,null,c.signingKey)
   insert.run(tenant,0,JSON.stringify(receipt));head.run(tenant,0,receiptHash(receipt))
  }
 })}finally{db.close()}
 fsyncPath(c.path,constants.O_RDONLY|constants.O_NOFOLLOW)
 fsyncPath(c.directory,constants.O_RDONLY|constants.O_DIRECTORY)
 assertPrivateAnchorFile(c.path)
}
export function openDurableBridgeAnchor(options){
 const c=config(options)
 // Missing, insecure or moved store is not auto-created.
 assertPrivateAnchorFile(c.path)
 const db=connect(c.path)
 try{
 const getHead=db.prepare('SELECT seq,receipt_sha256 FROM heads WHERE tenant=?')
 const getReceipts=db.prepare('SELECT seq,receipt FROM receipts WHERE tenant=? ORDER BY seq LIMIT ?')
 const put=db.prepare('INSERT INTO receipts VALUES (?,?,?)')
 const update=db.prepare('UPDATE heads SET seq=?,receipt_sha256=? WHERE tenant=? AND seq=? AND receipt_sha256=?')
 function checked(tenant,witness=null){
  if(!validWitness(witness))throw Error('ANCHOR_WITNESS_DENIED')
  const keys=c.keys.get(tenant);if(!keys)throw Error('ANCHOR_TENANT_DENIED')
  const head=getHead.get(tenant)
  if(!head||!Number.isSafeInteger(head.seq)||head.seq<0||head.seq>MAX_SEQUENCE||!hex(head.receipt_sha256))throw Error('ANCHOR_INTEGRITY_FAILURE')
  const rows=getReceipts.all(tenant,MAX_SEQUENCE+2)
  if(rows.length!==head.seq+1)throw Error('ANCHOR_INTEGRITY_FAILURE')
  let previous=null,current,witnessMatched=witness===null
  for(let i=0;i<rows.length;i++){
   try{current=JSON.parse(rows[i].receipt)}catch{throw Error('ANCHOR_INTEGRITY_FAILURE')}
   if(rows[i].seq!==i||!verifyAnchorReceipt(current,tenant,c.publicKey)||current.checkpoint.sequence!==i||
      current.previousReceiptSha256!==previous||!authenticateBridgeCheckpoint(current.checkpoint,tenant,keys.checkpointKey))throw Error('ANCHOR_INTEGRITY_FAILURE')
   previous=receiptHash(current)
   if(witness&&i===witness.sequence&&previous===witness.receiptSha256)witnessMatched=true
  }
  if(previous!==head.receipt_sha256)throw Error('ANCHOR_INTEGRITY_FAILURE')
  if(!witnessMatched)throw Error('ANCHOR_WITNESS_DENIED')
  return current
 }
 transaction(db,()=>{
  const existing=db.prepare('SELECT tenant FROM heads ORDER BY tenant').all().map(r=>r.tenant)
  if(existing.length!==c.keys.size||existing.some(t=>!c.keys.has(t)))throw Error('ANCHOR_CONFIG_STORE_MISMATCH')
  const orphan=db.prepare('SELECT 1 FROM receipts r LEFT JOIN heads h ON r.tenant=h.tenant WHERE h.tenant IS NULL LIMIT 1').get()
  if(orphan)throw Error('ANCHOR_INTEGRITY_FAILURE')
  for(const tenant of c.keys.keys())checked(tenant)
 })
 function advance(tenant,previous,next,event,witness=null){
  const key=c.keys.get(tenant)
  if(!key||!validCheckpoint(previous,tenant)||!validCheckpoint(next,tenant)||
     !authenticateBridgeCheckpoint(previous,tenant,key.checkpointKey)||!authenticateBridgeCheckpoint(next,tenant,key.checkpointKey)||!validExtension(previous,next,event))throw Error('ANCHOR_TRANSITION_DENIED')
  return transaction(db,()=>{
   const current=checked(tenant,witness)
   if(!sameCheckpoint(current.checkpoint,previous))return {status:'stale',receipt:current}
   const previousHash=receiptHash(current),receipt=signAnchorReceipt(next,previousHash,event.sha256,c.signingKey)
   put.run(tenant,next.sequence,JSON.stringify(receipt))
   if(update.run(next.sequence,receiptHash(receipt),tenant,previous.sequence,previousHash).changes!==1)throw Error('ANCHOR_TRANSITION_DENIED')
   return {status:'ok',receipt}
  })
 }
 return Object.freeze({read(tenant,witness=null){return transaction(db,()=>checked(tenant,witness))},advance,close(){db.close()}})
 }catch(e){db.close();throw e}
}
