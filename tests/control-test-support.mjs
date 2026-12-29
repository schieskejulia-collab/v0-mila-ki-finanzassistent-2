import {generateKeyPairSync,sign,randomBytes} from 'node:crypto'
import {mkdir,writeFile,readFile,unlink} from 'node:fs/promises'
import {join} from 'node:path'
import {makeControlStore,controlBaseName,attestationBytes} from '../lib/mila-core/petraplan-control.mjs'
import {makeArchiveStore} from '../lib/mila-core/petraplan-archive.mjs'
import {sha256} from '../lib/mila-core/petraplan-local-runner.mjs'
import {reference,supplierId} from './origin-test-support.mjs'
export const businessRefHash=sha256(Buffer.from(JSON.stringify(reference)))
const roles=['source-verifier','independent-reviewer']
export async function setupControl(parent,cms,{blocked=false,stale=false}={}){
  const root=join(parent,'control');await mkdir(root,{mode:0o700})
  await mkdir(join(root,'receipts'),{mode:0o700});await mkdir(join(root,'observed-cms'),{mode:0o700})
  const keys=roles.map(()=>generateKeyPairSync('ed25519'))
  let policy={schema:1,scope:reference.scope,revision:1,verifiedAt:new Date(Date.now()-(stale?7200000:60000)).toISOString(),
    validUntil:new Date(Date.now()+(stale?-3600000:7200000)).toISOString(),
    operators:roles.map((role,i)=>({operatorId:'synthetic-operator-'+i,role,publicKeyPem:keys[i].publicKey.export({format:'pem',type:'spki'}).toString(),verificationRef:'synthetic independent operator registration'})),
    suppliers:[{supplierId,channelId:'synthetic-independent-portal',channelType:'verified-supplier-portal',verificationRef:'fictional separate known channel; not actual remote authentication',status:blocked?'blocked':'active'}]}
  let policyRaw=Buffer.from(JSON.stringify(policy)),policyHash=sha256(policyRaw)
  await writeFile(join(root,'policy.json'),policyRaw,{mode:0o600})
  const createStore=()=>makeControlStore({root,policySha256:policyHash,cms:cms.createStore()})
  function dir(sc,ext){return join(root,'receipts',controlBaseName(sc)+ext)}
  async function provision(sc,original,{copy=original,change={},rolesOverride=null,alterSignature=false,omitCopy=false,omitBundle=false,refHash=businessRefHash}={}){
    const raw=Buffer.from(JSON.stringify({schema:1,scope:sc,supplierId,inputSha256:sha256(original),independentCopySha256:sha256(copy),
      businessReferenceSha256:refHash,policySha256:policyHash,channelId:'synthetic-independent-portal',sourceReference:'fictional source retrieval 001',
      observedAt:new Date().toISOString(),sourceAuthenticated:true,independentCopyObtained:true,separateReviewConfirmed:true,...change}))
    let signatures=roles.map((role,i)=>({role,operatorId:policy.operators[i].operatorId,signatureBase64:sign(null,attestationBytes(role,raw),keys[i].privateKey).toString('base64')}))
    if(rolesOverride)signatures=rolesOverride(signatures)
    if(alterSignature)signatures[0].signatureBase64=Buffer.alloc(64,1).toString('base64')
    await writeFile(dir(sc,'.receipt.json'),raw,{mode:0o600})
    if(!omitCopy)await writeFile(dir(sc,'.copy.bin'),copy,{mode:0o600})
    if(!omitBundle)await writeFile(dir(sc,'.signatures.json'),JSON.stringify(signatures),{mode:0o600})
  }
  return {root,policy,createStore,provision,dir,remove:(sc,ext)=>unlink(dir(sc,ext)),
    async refresh(p,{pin=true}={}){policy=p;policyRaw=Buffer.from(JSON.stringify(p));if(pin)policyHash=sha256(policyRaw);await writeFile(join(root,'policy.json'),policyRaw,{mode:0o600})}}
}
export async function setupArchive(parent){
  const root=join(parent,'archive');await mkdir(root,{mode:0o700})
  const keyHex=randomBytes(32).toString('hex'),keyId='ephemeral-test-key'
  return {root,keyHex,keyId,store:makeArchiveStore({root,keyHex,keyId}),path(scope,receipt){
    const canonical=Object.fromEntries(['actorId','clientId','caseId','documentId'].map(k=>[k,scope[k]]))
    return join(root,sha256(Buffer.from(JSON.stringify(canonical))),receipt.kind+'-'+receipt.archiveId+'.milaenc')
  }}
}
