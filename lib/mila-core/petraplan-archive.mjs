import {tenantKey} from './petraplan-tenant-keys.mjs'
import {randomBytes,createCipheriv,createDecipheriv} from 'node:crypto'
import {constants as C} from 'node:fs'
import {open,lstat,realpath,mkdir} from 'node:fs/promises'
import {isAbsolute,resolve,relative,sep,join} from 'node:path'
import {sha256} from './petraplan-local-runner.mjs'
export const ARCHIVE_POLICY='MILA-PP-AES256-GCM-ARCHIVE-1'
const MAGIC=Buffer.from('MILAAR01')
const hash=v=>typeof v==='string'&&/^[a-f0-9]{64}$/.test(v)
const id=v=>typeof v==='string'&&/^[A-Za-z0-9_-]{1,128}$/.test(v)
const uuid=v=>typeof v==='string'&&/^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/.test(v)
const exact=(v,k)=>v&&typeof v==='object'&&!Array.isArray(v)&&Object.keys(v).length===k.length&&k.every(x=>Object.hasOwn(v,x))
const digest=v=>sha256(Buffer.from(JSON.stringify(v)))
const fail=code=>{throw Object.assign(Error(code),{code})}
const MAX_RAW=80*1024*1024,MAX_CIPHER=112*1024*1024,MAX_FILE=32*1024*1024
const scopeFields=['actorId','clientId','caseId','documentId']
function canonicalScope(s){if(!exact(s,scopeFields)||!scopeFields.every(k=>id(s[k])))fail('ARCHIVE_SCOPE_INVALID');return Object.fromEntries(scopeFields.map(k=>[k,s[k]]))}
const allowed={proof:['original.bin','report.json','kosit.xml','business-evidence.json','origin-evidence.json'],packet:['handoff.json','approval-event.json','proof-receipt.json']}
function validateContext(kind,archiveId){if(!Object.hasOwn(allowed,kind)||!uuid(archiveId))fail('ARCHIVE_CONTEXT_INVALID')}
function manifest(kind,files){
  if(!files||typeof files!=='object'||Array.isArray(files))fail('ARCHIVE_CONTENT_INVALID')
  const names=Object.keys(files).sort()
  if(!names.length||names.some(n=>!allowed[kind].includes(n))||
     (kind==='proof'&&!Object.hasOwn(files,'original.bin'))||(kind==='packet'&&names.length!==3))fail('ARCHIVE_CONTENT_INVALID')
  let size=0
  return names.map(n=>{
    const b=files[n]
    if(!(b instanceof Uint8Array)||!b.length||b.length>MAX_FILE||(size+=b.length)>MAX_RAW)fail('ARCHIVE_CONTENT_INVALID')
    return {name:n,size:b.length,sha256:sha256(b)}
  })
}
async function privateDir(p){
  const s=await lstat(p)
  if(!s.isDirectory()||s.isSymbolicLink()||(s.mode&0o077)!==0||s.uid!==process.getuid()||await realpath(p)!==p)fail('ARCHIVE_STORE_NOT_PRIVATE')
}
async function read(p){
  let fd
  try{fd=await open(p,C.O_RDONLY|C.O_NOFOLLOW|C.O_NONBLOCK)}
  catch(e){if(e.code==='ENOENT')fail('ARCHIVE_MISSING');fail('ARCHIVE_FILE_INVALID')}
  try{
    const s=await fd.stat()
    if(!s.isFile()||s.nlink!==1||(s.mode&0o077)!==0||s.uid!==process.getuid()||s.size<40||s.size>MAX_CIPHER)fail('ARCHIVE_FILE_INVALID')
    const b=await fd.readFile();if(b.length!==s.size||b.length>MAX_CIPHER)fail('ARCHIVE_FILE_INVALID')
    return b
  }finally{await fd.close()}
}
async function sync(dir){const fd=await open(dir,C.O_RDONLY|C.O_DIRECTORY|C.O_NOFOLLOW);try{await fd.sync()}finally{await fd.close()}}
export function makeArchiveStore({root,keyHex,keyId,retiredKeys=[],tenantKeys=false}={}){
  if(process.platform!=='linux'||typeof root!=='string'||!isAbsolute(root)||resolve(root)!==root||!hash(keyHex)||!id(keyId))fail('ARCHIVE_STORE_NOT_CONFIGURED')
  const rel=relative(process.cwd(),root)
  if(rel===''||(!rel.startsWith('..'+sep)&&rel!=='..'&&!isAbsolute(rel)))fail('ARCHIVE_STORE_NOT_CONFIGURED')
  if(!Array.isArray(retiredKeys)||retiredKeys.length>32)fail('ARCHIVE_KEYRING_INVALID')
  const keys=new Map([[keyId,Buffer.from(keyHex,'hex')]])
  const seen=new Set([keyHex])
  for(const entry of retiredKeys){
    if(!exact(entry,['keyId','keyHex'])||!id(entry.keyId)||!hash(entry.keyHex)||keys.has(entry.keyId)||seen.has(entry.keyHex))fail('ARCHIVE_KEYRING_INVALID')
    keys.set(entry.keyId,Buffer.from(entry.keyHex,'hex'));seen.add(entry.keyHex)
  }
  const key=keys.get(keyId)
  const effective=(k,scope,policy)=>policy==='MILA-PP-AES256-GCM-ARCHIVE-2'?tenantKey(k,scope.clientId,'archive'):k
  async function location(scope,kind,archiveId,create=false){
    validateContext(kind,archiveId);await privateDir(root)
    const dir=join(root,digest(canonicalScope(scope)))
    if(create)try{await mkdir(dir,{mode:0o700});await sync(root)}catch(e){if(e.code!=='EEXIST')throw e}
    try{await privateDir(dir)}catch(e){if(e.code==='ENOENT')fail('ARCHIVE_MISSING');throw e}
    return {dir,path:join(dir,kind+'-'+archiveId+'.milaenc')}
  }
  async function restore({scope,receipt}){
    if(!exact(receipt,['policy','kind','archiveId','keyId','scopeSha256','cipherSha256','manifestSha256','size'])||
        ![ARCHIVE_POLICY,'MILA-PP-AES256-GCM-ARCHIVE-2'].includes(receipt.policy)||!keys.has(receipt.keyId)||receipt.scopeSha256!==digest(canonicalScope(scope))||
        !hash(receipt.cipherSha256)||!hash(receipt.manifestSha256)||!Number.isSafeInteger(receipt.size)||receipt.size>MAX_CIPHER)fail('ARCHIVE_RECEIPT_INVALID')
    const {path}=await location(scope,receipt.kind,receipt.archiveId)
    const raw=await read(path)
    if(raw.length!==receipt.size||sha256(raw)!==receipt.cipherSha256)fail('ARCHIVE_HASH_MISMATCH')
    try{
      if(!raw.subarray(0,8).equals(MAGIC))fail('ARCHIVE_AUTH_FAILED')
      const n=raw.readUInt32BE(8)
      if(n<1||n>2048||12+n+16>=raw.length)fail('ARCHIVE_AUTH_FAILED')
      const head=raw.subarray(12,12+n),header=JSON.parse(head.toString('utf8'))
      if(!exact(header,['policy','kind','archiveId','scopeSha256','keyId','nonce'])||
          header.policy!==receipt.policy||header.kind!==receipt.kind||header.archiveId!==receipt.archiveId||
          header.scopeSha256!==receipt.scopeSha256||header.keyId!==receipt.keyId||
          typeof header.nonce!=='string')fail('ARCHIVE_AUTH_FAILED')
      const iv=Buffer.from(header.nonce,'base64')
      if(iv.length!==12||iv.toString('base64')!==header.nonce)fail('ARCHIVE_AUTH_FAILED')
      const dec=createDecipheriv('aes-256-gcm',effective(keys.get(receipt.keyId),scope,receipt.policy),iv,{authTagLength:16})
      dec.setAAD(raw.subarray(0,12+n));dec.setAuthTag(raw.subarray(-16))
      const plaintext=Buffer.concat([dec.update(raw.subarray(12+n,-16)),dec.final()])
      const data=JSON.parse(plaintext.toString('utf8'))
      if(!exact(data,['schema','scope','kind','archiveId','manifest','files'])||data.schema!==1||
          digest(data.scope)!==receipt.scopeSha256||data.kind!==receipt.kind||data.archiveId!==receipt.archiveId||
          digest(data.manifest)!==receipt.manifestSha256||!data.files||typeof data.files!=='object'||Array.isArray(data.files))fail('ARCHIVE_AUTH_FAILED')
      const files=Object.create(null)
      for(const [name,b64] of Object.entries(data.files)){
        if(!allowed[receipt.kind].includes(name)||typeof b64!=='string'||b64.length>Math.ceil(MAX_FILE/3)*4)fail('ARCHIVE_AUTH_FAILED')
        const bytes=Buffer.from(b64,'base64')
        if(bytes.toString('base64')!==b64)fail('ARCHIVE_AUTH_FAILED')
        files[name]=bytes
      }
      if(digest(manifest(receipt.kind,files))!==receipt.manifestSha256)fail('ARCHIVE_AUTH_FAILED')
      return files
    }catch{fail('ARCHIVE_AUTH_FAILED')}
  }
  async function check({scope,receipt,files}){
    const expected=manifest(receipt.kind,files)
    if(digest(expected)!==receipt.manifestSha256)fail('ARCHIVE_CONTENT_MISMATCH')
    const recovered=await restore({scope,receipt})
    for(const f of expected)if(!recovered[f.name].equals(Buffer.from(files[f.name])))fail('ARCHIVE_CONTENT_MISMATCH')
  }
  return {restore,check,async seal({scope,kind,archiveId,files}){
    const s=canonicalScope(scope);validateContext(kind,archiveId)
    const policy=tenantKeys?'MILA-PP-AES256-GCM-ARCHIVE-2':ARCHIVE_POLICY
    const m=manifest(kind,files),scopeSha256=digest(s),iv=randomBytes(12)
    const header=Buffer.from(JSON.stringify({policy,kind,archiveId,scopeSha256,keyId,nonce:iv.toString('base64')}))
    const len=Buffer.alloc(4);len.writeUInt32BE(header.length)
    const aad=Buffer.concat([MAGIC,len,header])
    const plain=Buffer.from(JSON.stringify({schema:1,scope:s,kind,archiveId,manifest:m,files:Object.fromEntries(m.map(f=>[f.name,Buffer.from(files[f.name]).toString('base64')]))}))
    const cipher=createCipheriv('aes-256-gcm',effective(key,s,policy),iv,{authTagLength:16})
    cipher.setAAD(aad)
    const raw=Buffer.concat([aad,cipher.update(plain),cipher.final(),cipher.getAuthTag()])
    if(raw.length>MAX_CIPHER)fail('ARCHIVE_CONTENT_INVALID')
    const {dir,path}=await location(s,kind,archiveId,true)
    let fd
    try{fd=await open(path,C.O_WRONLY|C.O_CREAT|C.O_EXCL|C.O_NOFOLLOW,0o600)}
    catch(e){if(e.code==='EEXIST')fail('ARCHIVE_ALREADY_EXISTS');throw e}
    try{await fd.writeFile(raw);await fd.sync()}finally{await fd.close()}
    await sync(dir)
    const receipt={policy,kind,archiveId,keyId,scopeSha256,cipherSha256:sha256(raw),manifestSha256:digest(m),size:raw.length}
    await check({scope:s,receipt,files})
    return receipt
  }}
}
export function localArchiveFromEnv(env=process.env){
  if([env.MILA_PETRAPLAN_LEDGER_ROOT,env.MILA_PETRAPLAN_CONTEXT_ROOT,env.MILA_PETRAPLAN_ORIGIN_ROOT,env.MILA_PETRAPLAN_CONTROL_ROOT].includes(env.MILA_PETRAPLAN_ARCHIVE_ROOT)||
      [env.MILA_PETRAPLAN_LEDGER_KEY,env.MILA_PETRAPLAN_CONTEXT_KEY].includes(env.MILA_PETRAPLAN_ARCHIVE_KEY))fail('ARCHIVE_STORE_NOT_CONFIGURED')
  let retiredKeys=[]
  try{if(env.MILA_PETRAPLAN_ARCHIVE_RETIRED_KEYS)retiredKeys=JSON.parse(env.MILA_PETRAPLAN_ARCHIVE_RETIRED_KEYS)}catch{fail('ARCHIVE_KEYRING_INVALID')}
  if(!Array.isArray(retiredKeys)||retiredKeys.some(e=>[env.MILA_PETRAPLAN_LEDGER_KEY,env.MILA_PETRAPLAN_CONTEXT_KEY].includes(e?.keyHex)))fail('ARCHIVE_KEYRING_INVALID')
  return makeArchiveStore({tenantKeys:env.MILA_PETRAPLAN_TENANT_KEYS==='1',retiredKeys,root:env.MILA_PETRAPLAN_ARCHIVE_ROOT,keyHex:env.MILA_PETRAPLAN_ARCHIVE_KEY,keyId:env.MILA_PETRAPLAN_ARCHIVE_KEY_ID})
}
