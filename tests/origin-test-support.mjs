import {mkdir,mkdtemp,readFile,writeFile,rm,unlink} from 'node:fs/promises'
import {tmpdir} from 'node:os'
import {join,resolve} from 'node:path'
import {fileURLToPath} from 'node:url'
import {execFileSync} from 'node:child_process'
import {X509Certificate} from 'node:crypto'
import {sha256} from '../lib/mila-core/petraplan-local-runner.mjs'
import {signatureFileName,makeOriginStore} from '../lib/mila-core/petraplan-origin.mjs'
export const python=process.env.TEST_PETRAPLAN_PYTHON
export const guard=process.env.TEST_PETRAPLAN_GUARD
export const fixtures=new URL('../fixtures/',import.meta.url)
export const fixture=async name=>readFile(fileURLToPath(new URL(name,fixtures)))
export const reference=JSON.parse(await fixture('reference.json'))
export const scope={...reference.scope,caseId:'case-1',documentId:'doc-1'}
export const supplierId=reference.suppliers[0].id
if(!python||!guard)throw Error('Explicit TEST_PETRAPLAN_PYTHON and TEST_PETRAPLAN_GUARD required')
const pki=await mkdtemp(join(tmpdir(),'mila-fake-ca-'))
execFileSync('/bin/bash',[fileURLToPath(new URL('../tools/setup-origin-test-pki.sh',import.meta.url)),pki],{stdio:'ignore'})
export const disposePki=()=>rm(pki,{recursive:true,force:true})
export const cert=async name=>readFile(join(pki,name+'.pem'),'utf8')
export const pin=async name=>sha256(new X509Certificate(await cert(name)).raw)
export async function makeSigned(data,{signer='supplier',attached=false,md='sha256',second=null}={}){
  const dir=await mkdtemp(join(tmpdir(),'mila-sign-test-'))
  try{
    await writeFile(join(dir,'input'),data,{mode:0o600})
    const cmd=['cms','-sign','-binary','-md',md,'-cades','-in',join(dir,'input'),'-signer',join(pki,signer+'.pem'),'-inkey',join(pki,signer+'.key')]
    if(second)cmd.push('-signer',join(pki,second+'.pem'),'-inkey',join(pki,second+'.key'))
    if(attached)cmd.push('-nodetach')
    cmd.push('-outform','DER','-out',join(dir,'signature'),'-nosmimecap')
    execFileSync('/usr/bin/openssl',cmd,{stdio:'ignore'})
    return await readFile(join(dir,'signature'))
  }finally{await rm(dir,{recursive:true,force:true})}
}
export async function setupOrigin(parent,{signer='supplier',crl='current',stale=false,blocked=false}={}){
  const root=join(parent,'origin');await mkdir(root,{mode:0o700})
  await mkdir(join(root,'signatures'),{mode:0o700})
  let policy={schema:1,scope:reference.scope,revision:1,verifiedAt:new Date(Date.now()-(stale?7200000:60000)).toISOString(),
    validUntil:new Date(Date.now()+(stale?-3600000:7200000)).toISOString(),rootCertificatePem:await cert('root'),crlPem:await readFile(join(pki,crl+'.crl.pem'),'utf8'),
    suppliers:[{supplierId,certificateSha256:await pin(signer),verificationRef:'synthetic independent pinned certificate reference only',status:blocked?'blocked':'active'}]}
  let policyRaw=Buffer.from(JSON.stringify(policy)), policyHash=sha256(policyRaw)
  await writeFile(join(root,'policy.json'),policyRaw,{mode:0o600})
  const createStore=()=>makeOriginStore({root,policySha256:policyHash,python,guard})
  async function put(sc,signature){await writeFile(join(root,'signatures',signatureFileName(sc)),signature,{mode:0o600})}
  async function remove(sc){await unlink(join(root,'signatures',signatureFileName(sc)))}
  return {root,policy,policyRaw,createStore,put,remove,async refresh(p,{pin=true}={}){policy=p;policyRaw=Buffer.from(JSON.stringify(p));if(pin)policyHash=sha256(policyRaw);await writeFile(join(root,'policy.json'),policyRaw,{mode:0o600})}}
}
