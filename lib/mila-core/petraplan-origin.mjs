import { X509Certificate } from 'node:crypto'
import { constants as C } from 'node:fs'
import { open, lstat, realpath, mkdtemp, writeFile, rm } from 'node:fs/promises'
import { isAbsolute, resolve, join, relative, sep } from 'node:path'
import { tmpdir } from 'node:os'
import { promisify } from 'node:util'
import { execFile } from 'node:child_process'
import { sha256, MAX_INPUT_BYTES } from './petraplan-local-runner.mjs'

export const ORIGIN_POLICY='MILA-PP-ORIGIN-CMS-PILOT-1'
const run=promisify(execFile), MAX_SIGNATURE=128*1024, MAX_POLICY=256*1024
const hash=v=>typeof v==='string'&&/^[a-f0-9]{64}$/.test(v)
const id=v=>typeof v==='string'&&/^[A-Za-z0-9_-]{1,128}$/.test(v)
const exact=(v,ks)=>v&&typeof v==='object'&&!Array.isArray(v)&&Object.keys(v).length===ks.length&&ks.every(k=>Object.hasOwn(v,k))
const date=v=>typeof v==='string'&&/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/.test(v)&&Number.isFinite(Date.parse(v))&&new Date(v).toISOString()===v
const digest=v=>sha256(Buffer.from(JSON.stringify(v)))
const fail=code=>{throw Object.assign(Error(code),{code})}
const scopeFields=['actorId','clientId','caseId','documentId']
function validScope(scope){return exact(scope,scopeFields)&&scopeFields.every(k=>id(scope[k]))}
export function signatureFileName(scope){
  if(!validScope(scope))fail('ORIGIN_SCOPE_INVALID')
  return digest(Object.fromEntries(scopeFields.map(k=>[k,scope[k]])))+'.p7s'
}
function onlyCert(pem){
  if(typeof pem!=='string'||!/^-----BEGIN CERTIFICATE-----\r?\n[A-Za-z0-9+/=\r\n]+-----END CERTIFICATE-----\r?\n?$/.test(pem))fail('ORIGIN_CERTIFICATE_INVALID')
  return new X509Certificate(pem)
}
const allowsRSA=cert=>cert.publicKey.asymmetricKeyType==='rsa'&&cert.publicKey.asymmetricKeyDetails.modulusLength>=2048
// Only one pinned tenant, a short-lived independent policy snapshot, direct private CA,
// exactly one active certificate per supplier, one signed CRL checked by OpenSSL.
export function validateOriginPolicy(p,scope){
  if(!exact(p,['schema','scope','revision','verifiedAt','validUntil','rootCertificatePem','crlPem','suppliers'])||p.schema!==1||
    !exact(p.scope,['actorId','clientId'])||p.scope.actorId!==scope.actorId||p.scope.clientId!==scope.clientId||
    !Number.isSafeInteger(p.revision)||p.revision<1||!date(p.verifiedAt)||!date(p.validUntil)||
    Date.parse(p.validUntil)<=Date.parse(p.verifiedAt)||Date.parse(p.validUntil)-Date.parse(p.verifiedAt)>24*60*60*1000||
    typeof p.crlPem!=='string'||p.crlPem.length>128*1024||!/^-----BEGIN X509 CRL-----\r?\n[A-Za-z0-9+/=\r\n]+-----END X509 CRL-----\r?\n?$/.test(p.crlPem)||
    !Array.isArray(p.suppliers)||p.suppliers.length>250)fail('ORIGIN_POLICY_INVALID')
  const root=onlyCert(p.rootCertificatePem)
  if(!root.ca||!allowsRSA(root)||!root.checkIssued(root)||!root.verify(root.publicKey))fail('ORIGIN_POLICY_INVALID')
  const suppliers=new Set(),pins=new Set()
  for(const s of p.suppliers){
    if(!exact(s,['supplierId','certificateSha256','verificationRef','status'])||!id(s.supplierId)||!hash(s.certificateSha256)||
      suppliers.has(s.supplierId)||pins.has(s.certificateSha256)||!['active','blocked'].includes(s.status)||
      typeof s.verificationRef!=='string'||!s.verificationRef.trim()||s.verificationRef.length>200||/[\p{Cc}\p{Cf}]/u.test(s.verificationRef))fail('ORIGIN_POLICY_INVALID')
    suppliers.add(s.supplierId);pins.add(s.certificateSha256)
  }
  return root
}
// Tiny bounded DER envelope shape check only; actual signature/certificate verification
// is delegated to OpenSSL. No BER, indefinite lengths, attached content, multisigners,
// non-SHA256 digest sets or unsigned attrs (timestamps outside this profile).
function derNode(b,start,end){
  if(start+2>end)fail('ORIGIN_CMS_PROFILE_UNSUPPORTED')
  const tag=b[start],first=b[start+1];let off=start+2,len=first
  if((tag&31)===31)fail('ORIGIN_CMS_PROFILE_UNSUPPORTED')
  if(first&128){const n=first&127;if(n<1||n>3||off+n>end||b[off]===0)fail('ORIGIN_CMS_PROFILE_UNSUPPORTED')
    len=0;for(let i=0;i<n;i++)len=len*256+b[off++];if(len<128)fail('ORIGIN_CMS_PROFILE_UNSUPPORTED')}
  if(off+len>end)fail('ORIGIN_CMS_PROFILE_UNSUPPORTED')
  return {tag,start:off,end:off+len}
}
function kids(b,node){
  const out=[];let i=node.start
  while(i<node.end){if(out.length>=50)fail('ORIGIN_CMS_PROFILE_UNSUPPORTED');const n=derNode(b,i,node.end);out.push(n);i=n.end}
  return out
}
function oid(b,n,hex){return n?.tag===6&&b.subarray(n.start,n.end).toString('hex')===hex}
function sha256Algorithm(b,n){if(n?.tag!==48)return false;const k=kids(b,n);return oid(b,k[0],'608648016503040201')&&(k.length===1||k.length===2&&k[1].tag===5&&k[1].start===k[1].end)}
export function checkCmsProfile(signature){
  const b=Buffer.from(signature)
  const outer=derNode(b,0,b.length);if(outer.tag!==48||outer.end!==b.length)fail('ORIGIN_CMS_PROFILE_UNSUPPORTED')
  const a=kids(b,outer)
  if(a.length!==2||!oid(b,a[0],'2a864886f70d010702')||a[1].tag!==160)fail('ORIGIN_CMS_PROFILE_UNSUPPORTED')
  const wrap=kids(b,a[1]);if(wrap.length!==1||wrap[0].tag!==48)fail('ORIGIN_CMS_PROFILE_UNSUPPORTED')
  const sd=kids(b,wrap[0])
  if(sd.length!==5||sd[0].tag!==2||sd[1].tag!==49||sd[2].tag!==48||sd[3].tag!==160||sd[4].tag!==49)fail('ORIGIN_CMS_PROFILE_UNSUPPORTED')
  const ds=kids(b,sd[1]),enc=kids(b,sd[2]),signers=kids(b,sd[4])
  if(ds.length!==1||!sha256Algorithm(b,ds[0])||enc.length!==1||!oid(b,enc[0],'2a864886f70d010701')||signers.length!==1||signers[0].tag!==48)fail('ORIGIN_CMS_PROFILE_UNSUPPORTED')
  const si=kids(b,signers[0])
  if(si.length!==6||si[0].tag!==2||si[1].tag!==48||!sha256Algorithm(b,si[2])||si[3].tag!==160||si[4].tag!==48||si[5].tag!==4)fail('ORIGIN_CMS_PROFILE_UNSUPPORTED')
  const alg=kids(b,si[4])
  if(!oid(b,alg[0],'2a864886f70d010101')||!(alg.length===1||alg.length===2&&alg[1].tag===5&&alg[1].start===alg[1].end))fail('ORIGIN_CMS_PROFILE_UNSUPPORTED')
}
async function privateDir(path){
  const s=await lstat(path)
  if(!s.isDirectory()||s.isSymbolicLink()||(s.mode&0o077)!==0||s.uid!==process.getuid()||await realpath(path)!==path)fail('ORIGIN_STORE_NOT_PRIVATE')
}
async function read(path,max,optional=false){
  let fd
  try{fd=await open(path,C.O_RDONLY|C.O_NOFOLLOW|C.O_NONBLOCK)}
  catch(e){if(optional&&e.code==='ENOENT')return null;throw e}
  try{
    const s=await fd.stat()
    if(!s.isFile()||s.nlink!==1||(s.mode&0o077)!==0||s.uid!==process.getuid()||s.size<1||s.size>max)fail('ORIGIN_FILE_INVALID')
    const b=await fd.readFile();if(!b.length||b.length>max)fail('ORIGIN_FILE_INVALID')
    return b
  }finally{await fd.close()}
}
const abs=p=>typeof p==='string'&&isAbsolute(p)&&resolve(p)===p
function outsideRepo(p){const rel=relative(process.cwd(),p);return rel==='..'||rel.startsWith('..'+sep)||isAbsolute(rel)}
export function makeOriginStore({root,policySha256,python,guard,openssl='/usr/bin/openssl'}={}){
  if(process.platform!=='linux'||!abs(root)||!outsideRepo(root)||!hash(policySha256)||!abs(python)||!abs(guard)||!abs(openssl))fail('ORIGIN_STORE_NOT_CONFIGURED')
  const command=async(args,dir)=>{
    const {stdout}=await run(python,[guard,openssl,...args],{cwd:dir,timeout:15000,maxBuffer:256*1024,encoding:'buffer',
      env:{PATH:'/usr/bin:/bin',HOME:dir,TMPDIR:dir,LANG:'C',OPENSSL_CONF:'/dev/null',PYTHONNOUSERSITE:'1',PYTHONDONTWRITEBYTECODE:'1'}})
    return stdout
  }
  return {async hasSidecar(scope){
    await privateDir(root);await privateDir(join(root,'signatures'))
    try{await lstat(join(root,'signatures',signatureFileName(scope)));return true}
    catch(e){if(e.code==='ENOENT')return false;throw e}
  },async assess({scope,original,business}){
    if(!validScope(scope)||!(original instanceof Uint8Array)||!original.length||original.length>MAX_INPUT_BYTES)fail('ORIGIN_SCOPE_INVALID')
    const inputSha256=sha256(original), businessHash=business?.summary?.evidenceSha256??null
    let signerSha256=null,signature=null,rawPolicy=null,supplierId=null, observedPolicySha256=null,code=null
    try {
      if(business?.summary?.status!=='MATCHED'||!hash(businessHash)||!(business.evidence instanceof Uint8Array)||sha256(business.evidence)!==businessHash)fail('ORIGIN_BUSINESS_NOT_MATCHED')
      const facts=JSON.parse(Buffer.from(business.evidence).toString('utf8'))
      supplierId=facts.supplier?.id
      if(!id(supplierId)||facts.inputSha256!==inputSha256)fail('ORIGIN_BUSINESS_NOT_MATCHED')
      await privateDir(root)
      await privateDir(join(root,'signatures'))
      rawPolicy=await read(join(root,'policy.json'),MAX_POLICY)
      observedPolicySha256=sha256(rawPolicy)
      if(observedPolicySha256!==policySha256)fail('ORIGIN_POLICY_HASH_MISMATCH')
      const policy=JSON.parse(rawPolicy.toString('utf8')),rootCert=validateOriginPolicy(policy,scope)
      const now=Date.now()
      if(now<Date.parse(policy.verifiedAt)||now>=Date.parse(policy.validUntil))fail('ORIGIN_POLICY_STALE')
      signature=await read(join(root,'signatures',signatureFileName(scope)),MAX_SIGNATURE,true)
      const expected=policy.suppliers.find(x=>x.supplierId===supplierId)
      if(expected?.status==='blocked')fail('ORIGIN_SUPPLIER_NOT_TRUSTED')
      if(!signature)fail('ORIGIN_SIGNATURE_MISSING')
      if(!expected||expected.status!=='active')fail('ORIGIN_SUPPLIER_NOT_TRUSTED')
      checkCmsProfile(signature)
      const dir=await mkdtemp(join(tmpdir(),'mila-origin-'))
      try{
        for(const [name,data] of [['invoice.bin',original],['signature.der',signature],['root.pem',policy.rootCertificatePem],['crl.pem',policy.crlPem]])
          await writeFile(join(dir,name),data,{flag:'wx',mode:0o600})
        try{
          await command(['cms','-verify','-binary','-inform','DER','-in','signature.der','-content','invoice.bin','-CAfile','root.pem','-no-CApath','-no-CAstore',
            '-purpose','smimesign','-auth_level','2','-x509_strict','-cades','-verify_retcode','-signer','signer.pem','-out','verified.bin'],dir)
        }catch{fail('ORIGIN_CMS_VERIFICATION_FAILED')}
        const returned=await read(join(dir,'verified.bin'),MAX_INPUT_BYTES)
        if(!returned.equals(Buffer.from(original)))fail('ORIGIN_VERIFIED_BYTES_DIFFER')
        const signer=onlyCert((await read(join(dir,'signer.pem'),32768)).toString('utf8'))
        signerSha256=sha256(signer.raw)
        if(signer.ca||!allowsRSA(signer)||!signer.checkIssued(rootCert)||!signer.verify(rootCert.publicKey))fail('ORIGIN_DIRECT_ISSUER_REQUIRED')
        if(signerSha256!==expected.certificateSha256)fail('ORIGIN_SIGNER_NOT_PINNED')
        try{
          await command(['verify','-CAfile','root.pem','-no-CApath','-no-CAstore','-purpose','smimesign',
            '-auth_level','2','-x509_strict','-crl_check','-CRLfile','crl.pem','signer.pem'],dir)
        }catch{fail('ORIGIN_REVOCATION_OR_CHAIN_CHECK_FAILED')}
      }finally{await rm(dir,{recursive:true,force:true})}
    }catch(e){code=typeof e?.code==='string'&&/^ORIGIN_[A-Z_]+$/.test(e.code)?e.code:'ORIGIN_VERIFICATION_UNAVAILABLE'}
    const facts={policy:ORIGIN_POLICY,scope,inputSha256,businessEvidenceSha256:businessHash,supplierId,
      policySha256:observedPolicySha256,expectedPolicySha256:policySha256,signatureSha256:signature?sha256(signature):null,signerSha256,
      status:code?'BLOCKED':'MATCHED',codes:code?[code]:[],
      policyBase64:rawPolicy?.toString('base64')??null,signatureBase64:signature?.toString('base64')??null}
    const evidence=Buffer.from(JSON.stringify(facts))
    const {policyBase64,signatureBase64,...summary}=facts
    return {summary:{...summary,evidenceSha256:sha256(evidence)},evidence}
  }}
}
export function localOriginFromEnv(env=process.env){
  if([env.MILA_PETRAPLAN_CONTEXT_ROOT,env.MILA_PETRAPLAN_LEDGER_ROOT].includes(env.MILA_PETRAPLAN_ORIGIN_ROOT))fail('ORIGIN_STORE_NOT_CONFIGURED')
  return makeOriginStore({root:env.MILA_PETRAPLAN_ORIGIN_ROOT,policySha256:env.MILA_PETRAPLAN_ORIGIN_POLICY_SHA256,
    python:env.MILA_PETRAPLAN_PYTHON,guard:env.MILA_PETRAPLAN_WORKER_GUARD})
}
