import {createPublicKey,verify} from 'node:crypto'
import {constants as C} from 'node:fs'
import {lstat,realpath,open} from 'node:fs/promises'
import {isAbsolute,resolve,relative,sep,join} from 'node:path'
import {sha256,MAX_INPUT_BYTES} from './petraplan-local-runner.mjs'
import {localOriginFromEnv,ORIGIN_POLICY,signatureFileName} from './petraplan-origin.mjs'

export const CONTROL_POLICY='MILA-PP-UNSIGNED-CONTROL-PILOT-1'
const hash=v=>typeof v==='string'&&/^[a-f0-9]{64}$/.test(v)
const id=v=>typeof v==='string'&&/^[A-Za-z0-9_-]{1,128}$/.test(v)
const exact=(v,k)=>v&&typeof v==='object'&&!Array.isArray(v)&&Object.keys(v).length===k.length&&k.every(x=>Object.hasOwn(v,x))
const date=v=>typeof v==='string'&&/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/.test(v)&&Number.isFinite(Date.parse(v))&&new Date(v).toISOString()===v
const digest=v=>sha256(Buffer.from(JSON.stringify(v)))
const fail=code=>{throw Object.assign(Error(code),{code})}
const scopeFields=['actorId','clientId','caseId','documentId']
const validScope=s=>exact(s,scopeFields)&&scopeFields.every(k=>id(s[k]))
const safeRef=v=>typeof v==='string'&&v.trim()&&v.length<=200&&!/[\p{Cc}\p{Cf}]/u.test(v)
const MAX_POLICY=128*1024,MAX_RECEIPT=32*1024
export const controlBaseName=s=>signatureFileName(s).slice(0,-4)
const abs=p=>typeof p==='string'&&isAbsolute(p)&&resolve(p)===p
function outsideRepo(p){const r=relative(process.cwd(),p);return r==='..'||r.startsWith('..'+sep)||isAbsolute(r)}
async function privateDir(p){
  const s=await lstat(p)
  if(!s.isDirectory()||s.isSymbolicLink()||(s.mode&0o077)!==0||s.uid!==process.getuid()||await realpath(p)!==p)fail('ORIGIN_CONTROL_STORE_NOT_PRIVATE')
}
async function read(p,max,optional=false){
  let fd
  try{fd=await open(p,C.O_RDONLY|C.O_NOFOLLOW|C.O_NONBLOCK)}
  catch(e){if(optional&&e.code==='ENOENT')return null;throw e}
  try{
    const s=await fd.stat()
    if(!s.isFile()||s.nlink!==1||(s.mode&0o077)!==0||s.uid!==process.getuid()||s.size<1||s.size>max)fail('ORIGIN_CONTROL_FILE_INVALID')
    const b=await fd.readFile();if(!b.length||b.length>max)fail('ORIGIN_CONTROL_FILE_INVALID')
    return b
  }finally{await fd.close()}
}
async function sync(dir){const fd=await open(dir,C.O_RDONLY|C.O_DIRECTORY|C.O_NOFOLLOW);try{await fd.sync()}finally{await fd.close()}}
function operatorKey(p){
  if(typeof p!=='string'||p.length>1024||!/^-----BEGIN PUBLIC KEY-----\r?\n[A-Za-z0-9+/=\r\n]+-----END PUBLIC KEY-----\r?\n?$/.test(p))fail('ORIGIN_CONTROL_POLICY_INVALID')
  const k=createPublicKey(p)
  if(k.asymmetricKeyType!=='ed25519')fail('ORIGIN_CONTROL_POLICY_INVALID')
  return k
}
export function validateControlPolicy(p,scope){
  if(!exact(p,['schema','scope','revision','verifiedAt','validUntil','operators','suppliers'])||p.schema!==1||
    !exact(p.scope,['actorId','clientId'])||p.scope.actorId!==scope.actorId||p.scope.clientId!==scope.clientId||
    !Number.isSafeInteger(p.revision)||p.revision<1||!date(p.verifiedAt)||!date(p.validUntil)||Date.parse(p.validUntil)<=Date.parse(p.verifiedAt)||
    Date.parse(p.validUntil)-Date.parse(p.verifiedAt)>86400000||!Array.isArray(p.operators)||p.operators.length!==2||
    !Array.isArray(p.suppliers)||p.suppliers.length>250)fail('ORIGIN_CONTROL_POLICY_INVALID')
  const people=new Set(),keys=new Set(),roles=new Set()
  for(const o of p.operators){
    if(!exact(o,['operatorId','role','publicKeyPem','verificationRef'])||!id(o.operatorId)||o.operatorId===scope.actorId||
       people.has(o.operatorId)||!['source-verifier','independent-reviewer'].includes(o.role)||roles.has(o.role)||!safeRef(o.verificationRef))fail('ORIGIN_CONTROL_POLICY_INVALID')
    const fp=sha256(operatorKey(o.publicKeyPem).export({format:'der',type:'spki'}))
    if(keys.has(fp))fail('ORIGIN_CONTROL_POLICY_INVALID')
    people.add(o.operatorId);keys.add(fp);roles.add(o.role)
  }
  const suppliers=new Set()
  for(const s of p.suppliers){
    if(!exact(s,['supplierId','channelId','channelType','verificationRef','status'])||!id(s.supplierId)||suppliers.has(s.supplierId)||
       !id(s.channelId)||!['verified-supplier-portal','separately-authenticated-source'].includes(s.channelType)||
       !safeRef(s.verificationRef)||!['active','blocked'].includes(s.status))fail('ORIGIN_CONTROL_POLICY_INVALID')
    suppliers.add(s.supplierId)
  }
}
export const attestationBytes=(role,receipt)=>Buffer.concat([Buffer.from('MILA-PP-INDEPENDENT-ATTESTATION-V1\0'+role+'\0'),Buffer.from(receipt)])
export function verifyControlReceipt({policy,scope,supplierId,inputSha256,businessReferenceSha256,policySha256,receiptBytes,signatureBundle,observedCopySha256,now=Date.now()}){
  validateControlPolicy(policy,scope)
  if(now<Date.parse(policy.verifiedAt)||now>=Date.parse(policy.validUntil))fail('ORIGIN_CONTROL_POLICY_STALE')
  const supplier=policy.suppliers.find(s=>s.supplierId===supplierId)
  if(!supplier||supplier.status!=='active')fail('ORIGIN_CONTROL_SUPPLIER_NOT_AUTHORIZED')
  if(!(receiptBytes instanceof Uint8Array)||!receiptBytes.length||receiptBytes.length>MAX_RECEIPT)fail('ORIGIN_CONTROL_RECEIPT_INVALID')
  const r=JSON.parse(Buffer.from(receiptBytes).toString('utf8'))
  if(!exact(r,['schema','scope','supplierId','inputSha256','independentCopySha256','businessReferenceSha256','policySha256','channelId','sourceReference','observedAt','sourceAuthenticated','independentCopyObtained','separateReviewConfirmed'])||
     r.schema!==1||!validScope(r.scope)||digest(r.scope)!==digest(scope)||r.supplierId!==supplierId||r.inputSha256!==inputSha256||
     r.independentCopySha256!==inputSha256||r.independentCopySha256!==observedCopySha256||!hash(businessReferenceSha256)||r.businessReferenceSha256!==businessReferenceSha256||r.policySha256!==policySha256||
     r.channelId!==supplier.channelId||!safeRef(r.sourceReference)||!date(r.observedAt)||
     Date.parse(r.observedAt)<Date.parse(policy.verifiedAt)||Date.parse(r.observedAt)>now||now-Date.parse(r.observedAt)>86400000||
     r.sourceAuthenticated!==true||r.independentCopyObtained!==true||r.separateReviewConfirmed!==true)fail('ORIGIN_CONTROL_RECEIPT_INVALID')
  if(!Array.isArray(signatureBundle)||signatureBundle.length!==2)fail('ORIGIN_CONTROL_DUAL_APPROVAL_REQUIRED')
  const roles=new Set()
  for(const s of signatureBundle){
    if(!exact(s,['role','operatorId','signatureBase64'])||roles.has(s.role)||typeof s.signatureBase64!=='string')fail('ORIGIN_CONTROL_DUAL_APPROVAL_REQUIRED')
    const operator=policy.operators.find(o=>o.role===s.role&&o.operatorId===s.operatorId)
    if(!operator)fail('ORIGIN_CONTROL_DUAL_APPROVAL_REQUIRED')
    const raw=Buffer.from(s.signatureBase64,'base64')
    if(raw.length!==64||raw.toString('base64')!==s.signatureBase64||!verify(null,attestationBytes(s.role,receiptBytes),operatorKey(operator.publicKeyPem),raw))fail('ORIGIN_CONTROL_ATTESTATION_INVALID')
    roles.add(s.role)
  }
  return r
}
// Local state only. The marker is deliberately retained across cases for the same
// tenant/original hash, and no operator-facing removal function is provided.
// Same-UID deletion/rollback and unobserved external signatures are outside this guarantee.
export function makeControlStore({root,policySha256,cms}={}){
  if(process.platform!=='linux'||!abs(root)||!outsideRepo(root)||!hash(policySha256)||!cms?.assess||!cms?.hasSidecar)fail('ORIGIN_CONTROL_STORE_NOT_CONFIGURED')
  const markerName=(scope,h)=>digest([scope.actorId,scope.clientId,h])+'.observed'
  async function mark(scope,h) {
    const dir=join(root,'observed-cms'),p=join(dir,markerName(scope,h))
    try{const fd=await open(p,C.O_WRONLY|C.O_CREAT|C.O_EXCL|C.O_NOFOLLOW,0o600);try{await fd.writeFile('CMS sidecar observed\n');await fd.sync()}finally{await fd.close()};await sync(dir)}
    catch(e){if(e.code!=='EEXIST')throw e;await read(p,128)}
  }
  return {async assess({scope,original,business}){
    if(!validScope(scope)||!(original instanceof Uint8Array)||!original.length||original.length>MAX_INPUT_BYTES)fail('ORIGIN_SCOPE_INVALID')
    const inputSha256=sha256(original),businessEvidenceSha256=business?.summary?.evidenceSha256??null
    let cmsResult=null,policyRaw=null,receipt=null,bundle=null,copyHash=null,supplierId=null,code=null
    try{
      await privateDir(root);await privateDir(join(root,'observed-cms'));await privateDir(join(root,'receipts'))
      const before=await cms.hasSidecar(scope)
      if(before)await mark(scope,inputSha256)
      cmsResult=await cms.assess({scope,original,business})
      const after=await cms.hasSidecar(scope)
      if(after||cmsResult.summary.signatureSha256)await mark(scope,inputSha256)
      if(cmsResult.summary.status==='MATCHED')return cmsResult
      // Only missing signature, under verified CMS policy. Never fallback on broken,
      // revoked, unknown, malformed or otherwise failing signature or CMS policy.
      if(JSON.stringify(cmsResult.summary.codes)!==JSON.stringify(['ORIGIN_SIGNATURE_MISSING']))return cmsResult
      if(before||after||await read(join(root,'observed-cms',markerName(scope,inputSha256)),128,true))fail('ORIGIN_CONTROL_CMS_PREVIOUSLY_OBSERVED')
      if(business?.summary?.status!=='MATCHED'||!hash(businessEvidenceSha256)||sha256(business.evidence)!==businessEvidenceSha256)fail('ORIGIN_CONTROL_BUSINESS_NOT_MATCHED')
      const facts=JSON.parse(Buffer.from(business.evidence).toString('utf8'))
      supplierId=facts.supplier?.id
      if(!id(supplierId)||facts.inputSha256!==inputSha256)fail('ORIGIN_CONTROL_BUSINESS_NOT_MATCHED')
      policyRaw=await read(join(root,'policy.json'),MAX_POLICY)
      if(sha256(policyRaw)!==policySha256)fail('ORIGIN_CONTROL_POLICY_HASH_MISMATCH')
      const policy=JSON.parse(policyRaw.toString('utf8'))
      validateControlPolicy(policy,scope)
      if(!policy.suppliers.some(s=>s.supplierId===supplierId&&s.status==='active'))fail('ORIGIN_CONTROL_SUPPLIER_NOT_AUTHORIZED')
      const dir=join(root,'receipts'),name=controlBaseName(scope)
      receipt=await read(join(dir,name+'.receipt.json'),MAX_RECEIPT,true)
      if(!receipt)fail('ORIGIN_CONTROL_RECEIPT_MISSING')
      const copy=await read(join(dir,name+'.copy.bin'),MAX_INPUT_BYTES,true)
      if(!copy)fail('ORIGIN_CONTROL_COPY_MISSING')
      copyHash=sha256(copy)
      if(!copy.equals(Buffer.from(original)))fail('ORIGIN_CONTROL_COPY_DIFFERENT')
      bundle=await read(join(dir,name+'.signatures.json'),MAX_RECEIPT,true)
      if(!bundle)fail('ORIGIN_CONTROL_DUAL_APPROVAL_REQUIRED')
      verifyControlReceipt({policy,scope,supplierId,inputSha256,businessReferenceSha256:business.summary.referenceSha256,policySha256,receiptBytes:receipt,
        signatureBundle:JSON.parse(bundle.toString('utf8')),observedCopySha256:copyHash})
      if(await cms.hasSidecar(scope)){await mark(scope,inputSha256);fail('ORIGIN_CONTROL_CMS_PREVIOUSLY_OBSERVED')}
    }catch(e){code=typeof e?.code==='string'&&/^ORIGIN_[A-Z_]+$/.test(e.code)?e.code:'ORIGIN_CONTROL_UNAVAILABLE'}
    const facts={policy:CONTROL_POLICY,scope,inputSha256,businessEvidenceSha256,supplierId,
      policySha256:policyRaw?sha256(policyRaw):null,expectedPolicySha256:policySha256,receiptSha256:receipt?sha256(receipt):null,
      endorsementsSha256:bundle?sha256(bundle):null,independentCopySha256:copyHash,cmsEvidenceSha256:cmsResult?.summary.evidenceSha256??null,
      status:code?'BLOCKED':'MATCHED',codes:code?[code]:[],
      policyBase64:policyRaw?.toString('base64')??null,receiptBase64:receipt?.toString('base64')??null,
      endorsementsBase64:bundle?.toString('base64')??null,cmsEvidenceBase64:cmsResult?.evidence.toString('base64')??null}
    const evidence=Buffer.from(JSON.stringify(facts))
    const {policyBase64,receiptBase64,endorsementsBase64,cmsEvidenceBase64,...plain}=facts
    return {summary:{...plain,evidenceSha256:sha256(evidence)},evidence}
  }}
}
export function localControlFromEnv(env=process.env){
  if([env.MILA_PETRAPLAN_CONTEXT_ROOT,env.MILA_PETRAPLAN_LEDGER_ROOT,env.MILA_PETRAPLAN_ORIGIN_ROOT,env.MILA_PETRAPLAN_ARCHIVE_ROOT].includes(env.MILA_PETRAPLAN_CONTROL_ROOT))fail('ORIGIN_CONTROL_STORE_NOT_CONFIGURED')
  return makeControlStore({root:env.MILA_PETRAPLAN_CONTROL_ROOT,policySha256:env.MILA_PETRAPLAN_CONTROL_POLICY_SHA256,cms:localOriginFromEnv(env)})
}
