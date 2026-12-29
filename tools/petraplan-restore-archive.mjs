// Local, explicit operator recovery. No Key CLI argument, no overwriting, no
// server endpoint. Only trust receipts from an independently verified ledger.
import {mkdir,open,realpath,lstat} from 'node:fs/promises'
import {constants as C} from 'node:fs'
import {resolve,isAbsolute,relative,sep,dirname,join} from 'node:path'
import {localArchiveFromEnv} from '../lib/mila-core/petraplan-archive.mjs'
import {sha256} from '../lib/mila-core/petraplan-local-runner.mjs'
const args=process.argv.slice(2)
const fail=code=>{throw Object.assign(Error(code),{code})}
async function readJson(path){
  const fd=await open(path,C.O_RDONLY|C.O_NOFOLLOW|C.O_NONBLOCK)
  try{const s=await fd.stat();if(!s.isFile()||s.nlink!==1||s.size<1||s.size>16384||(s.mode&0o077)!==0||s.uid!==process.getuid())fail('RESTORE_DESCRIPTOR_INVALID')
    return JSON.parse((await fd.readFile()).toString('utf8'))
  }finally{await fd.close()}
}
async function main(){
  if(args.length!==3||args[0]!=='--confirmed-private-restore')fail('RESTORE_EXPLICIT_CONFIRMATION_REQUIRED')
  const [_,descriptor,out]=args
  if(!isAbsolute(descriptor)||!isAbsolute(out)||resolve(out)!==out)fail('RESTORE_PATH_INVALID')
  const parent=dirname(out),s=await lstat(parent),rel=relative(process.cwd(),out)
  if(!s.isDirectory()||s.isSymbolicLink()||s.uid!==process.getuid()||(s.mode&0o077)!==0||await realpath(parent)!==parent||
     !(rel==='..'||rel.startsWith('..'+sep)||isAbsolute(rel)))fail('RESTORE_PATH_NOT_PRIVATE')
  const data=await readJson(descriptor)
  const store=localArchiveFromEnv()
  // Authenticate and hash-check ALL files before writing ANY recovered contents.
  const files=await store.restore({scope:data.scope,receipt:data.receipt})
  await mkdir(out,{mode:0o700}) // fresh; EEXIST never overwritten
  for(const [name,bytes] of Object.entries(files)){
    const fd=await open(join(out,name),C.O_WRONLY|C.O_CREAT|C.O_EXCL|C.O_NOFOLLOW,0o600)
    try{await fd.writeFile(bytes);await fd.sync()}finally{await fd.close()}
  }
  const fd=await open(out,C.O_RDONLY|C.O_DIRECTORY|C.O_NOFOLLOW);try{await fd.sync()}finally{await fd.close()}
  console.log(JSON.stringify({restored:true,files:Object.fromEntries(Object.entries(files).map(([k,b])=>[k,sha256(b)]))}))
}
try{await main()}catch(e){console.error(typeof e?.code==='string'?e.code:'RESTORE_FAILED');process.exitCode=1}
