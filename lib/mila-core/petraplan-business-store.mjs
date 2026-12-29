import {PENDING_NAME,acquireRecoverableLock,stageRecoverable,recoverAnchoredStore,syncRecoveryDir} from './petraplan-recovery.mjs'
import { createHmac, randomUUID, timingSafeEqual, randomBytes, hkdfSync, createCipheriv, createDecipheriv } from 'node:crypto'
import { constants as C } from 'node:fs'
import { open, mkdir, lstat, realpath, rename, unlink, readdir } from 'node:fs/promises'
import { isAbsolute, resolve, join, relative, sep } from 'node:path'
import { sha256 } from './petraplan-local-runner.mjs'
import {durableBusinessAnchorFromEnv} from './petraplan-durable-anchor.mjs'
import {appendBusinessEvent,verifyBusinessHistory,businessScopeHash,validAnchoredReservation} from './petraplan-business-commitment.mjs'
import {exact} from './bridge-anchor-protocol.mjs'
import {RESOLUTION_EVENT,validResolutionPlan,assertResolutionRecord,resolutionForDocument,resolutionSource,exactTargetReservation} from './petraplan-resolution.mjs'
import { assessBusiness, validateReference, BUSINESS_POLICY, historyKeys } from './petraplan-business-policy.mjs'

const MAX=8*1024*1024
const MAX_RESERVATIONS=3000
const hash=v=>typeof v==='string'&&/^[a-f0-9]{64}$/.test(v)
const id=v=>typeof v==='string'&&/^[A-Za-z0-9_-]{1,128}$/.test(v)
const uuid=v=>typeof v==='string'&&/^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/.test(v)
const digest=v=>sha256(Buffer.from(JSON.stringify(v)))
const fail=code=>{throw Object.assign(Error(code),{code})}
async function privateDir(path){
  const s=await lstat(path)
  if(!s.isDirectory()||s.isSymbolicLink()||(s.mode&0o077)!==0||s.uid!==process.getuid()||await realpath(path)!==path)fail('BUSINESS_STORE_NOT_PRIVATE')
}
async function read(path){
  let fd
  try{fd=await open(path,C.O_RDONLY|C.O_NOFOLLOW|C.O_NONBLOCK)}
  catch(e){if(e.code==='ENOENT')return null;throw e}
  try{
    const s=await fd.stat()
    if(!s.isFile()||s.nlink!==1||(s.mode&0o077)!==0||s.uid!==process.getuid()||s.size<1||s.size>MAX)fail('BUSINESS_STATE_INVALID')
    const b=await fd.readFile()
    if(b.length<1||b.length>MAX)fail('BUSINESS_STATE_INVALID')
    return b
  }finally{await fd.close()}
}
async function write(path,bytes){
  const fd=await open(path,C.O_WRONLY|C.O_CREAT|C.O_EXCL|C.O_NOFOLLOW,0o600)
  try{await fd.writeFile(bytes);await fd.sync()}finally{await fd.close()}
}
async function sync(dir){const fd=await open(dir,C.O_RDONLY|C.O_DIRECTORY|C.O_NOFOLLOW);try{await fd.sync()}finally{await fd.close()}}
function validateReservation(r){
  return r&&uuid(r.proofId)&&id(r.caseId)&&id(r.documentId)&&['invoiceKey','orderKey','inputSha256','xmlSha256'].every(k=>hash(r[k]))&&
    typeof r.amount==='string'&&typeof r.currency==='string'&&typeof r.createdAt==='string'
}
async function scopedEntity(client,scope,entityId,kind){
  const {data,error}=await client.from('mila_memory_entities').select('id,user_id,client_id,entity_type,name,active')
    .eq('user_id',scope.actorId).eq('client_id',scope.clientId).eq('id',entityId).eq('entity_type',kind).eq('active',true).maybeSingle()
  if(error)fail('MILA_CONTEXT_UNAVAILABLE')
  if(!data||data.id!==entityId||data.user_id!==scope.actorId||data.client_id!==scope.clientId||data.entity_type!==kind||data.active!==true)return null
  return {id:data.id,kind:data.entity_type,name:data.name}
}

// Independent tenant-scoped reference + reservation state; no invoice can modify the reference.
// Lock held across business check and existing per-document journal transaction.
export function makeBusinessStore({root,keyHex,anchor,requireAnchor=false,recoverable=false}={}){
  if((requireAnchor&&!anchor)||(anchor&&(typeof anchor.read!=='function'||typeof anchor.advance!=='function')))fail('ANCHOR_NOT_CONFIGURED')
  if(recoverable&&!anchor)fail('RECOVERY_NOT_CONFIGURED')
  if(process.platform!=='linux'||typeof root!=='string'||!isAbsolute(root)||resolve(root)!==root||!hash(keyHex))fail('BUSINESS_STORE_NOT_CONFIGURED')
  const rel=relative(process.cwd(),root)
  if(rel===''||(!rel.startsWith('..'+sep)&&rel!=='..'&&!isAbsolute(rel)))fail('BUSINESS_STORE_OUTSIDE_REPO_REQUIRED')
  const mac=bytes=>createHmac('sha256',Buffer.from(keyHex,'hex')).update('mila-petraplan-business-state-v1\0').update(bytes).digest('hex')
  function businessCodec(scope){
    const scopeHash=businessScopeHash(scope)
    // New anchored stores are encrypted with independent, scope-derived keys.
    // Legacy state is deliberately NOT adopted or decrypted into a new chain.
    const derive=purpose=>Buffer.from(hkdfSync('sha256',Buffer.from(keyHex,'hex'),Buffer.from(scopeHash,'hex'),Buffer.from('mila-petraplan-business-v2:'+purpose),32))
    const encKey=anchor?derive('encryption'):null,macKey=anchor?derive('mac'):null
    const aad=Buffer.from('mila-petraplan-business-v2:'+scopeHash)
    const stateMac=p=>anchor?createHmac('sha256',macKey).update(aad).update(p).digest('hex'):mac(p)
    function decode(raw){
      let state=null
      if(raw){
        try{
          const env=JSON.parse(raw.toString('utf8'))
          if(anchor&&env.version!==2)fail('BUSINESS_LEGACY_STATE_DENIED')
          if(!anchor&&env.version!==undefined)fail('BUSINESS_STATE_TAMPERED')
          if(typeof env.payload!=='string'||!hash(env.mac))fail('BUSINESS_STATE_TAMPERED')
          let p=Buffer.from(env.payload,'base64')
          if(anchor){
            if(!exact(env,['version','iv','tag','payload','mac'])||typeof env.iv!=='string'||!/^[a-f0-9]{24}$/.test(env.iv)||
               typeof env.tag!=='string'||!/^[a-f0-9]{32}$/.test(env.tag))fail('BUSINESS_STATE_TAMPERED')
            const decipher=createDecipheriv('aes-256-gcm',encKey,Buffer.from(env.iv,'hex'))
            decipher.setAAD(aad);decipher.setAuthTag(Buffer.from(env.tag,'hex'))
            p=Buffer.concat([decipher.update(p),decipher.final()])
          }
          if(!timingSafeEqual(Buffer.from(env.mac,'hex'),Buffer.from(stateMac(p),'hex')))fail('BUSINESS_STATE_TAMPERED')
          state=JSON.parse(p.toString('utf8'))
          if(!(anchor?[2,3].includes(state.schema):state.schema===1)||JSON.stringify(state.scope)!==JSON.stringify(scope)||!Array.isArray(state.reservations)||
              state.reservations.length>MAX_RESERVATIONS||!state.reservations.every(anchor?validAnchoredReservation:validateReservation))fail('BUSINESS_STATE_TAMPERED')
          validateReference(state.reference,scope)
          if(anchor)verifyBusinessHistory(state)
        }catch(e){if(e?.code==='BUSINESS_LEGACY_STATE_DENIED')throw e;fail('BUSINESS_STATE_TAMPERED')}
      }
      return state
    }
    return {scopeHash,encKey,aad,stateMac,decode}
  }
  async function transaction(inputScope,fn,{create=false}={}){
    if(!inputScope||!id(inputScope.actorId)||!id(inputScope.clientId))fail('BUSINESS_SCOPE_INVALID')
    const scope={actorId:inputScope.actorId,clientId:inputScope.clientId}
    await privateDir(root)
    const {scopeHash,encKey,aad,stateMac,decode}=businessCodec(scope)
    const dir=join(root,scopeHash)
    const head=events=>({seq:events.length,hash:events.at(-1)?.eventHash??null})
    const same=(a,b)=>exact(a,['seq','hash'])&&a.seq===b.seq&&a.hash===b.hash
    let createdDir=false
    if(create)try{await mkdir(dir,{mode:0o700});createdDir=true}catch(e){if(e.code!=='EEXIST')throw e}
    try{await privateDir(dir)}catch(e){if(e.code==='ENOENT')fail('BUSINESS_REFERENCE_MISSING');throw e}
    if(recoverable)await syncRecoveryDir(root) // ensure new scope directory itself is durable before CAS
    const lock=recoverable?await acquireRecoverableLock(dir,'tenant.lock','BUSINESS_BUSY'):join(dir,'tenant.lock')
    if(!recoverable)try{await write(lock,Buffer.from('local-business-lock\n'))}catch(e){if(e.code==='EEXIST')fail('BUSINESS_BUSY');throw e}
    let active=true
    try{
      if(!recoverable&&(await readdir(dir)).some(n=>n===PENDING_NAME||n==='recovery.lock'||n==='maintenance.lock'))fail('RECOVERY_REQUIRED')
      const path=join(dir,'state.json')
      const raw=await read(path)
      let state=decode(raw)
      if(!raw&&((!anchor&&!createdDir)||(await readdir(dir)).some(f=>f!=='tenant.lock')))fail('BUSINESS_REFERENCE_MISSING')
      async function verifyAnchor(){
        if(!active)fail('BUSINESS_TRANSACTION_CLOSED')
        if(!anchor)return
        const events=state?.events??[]
        const remote=await anchor.read(scopeHash,structuredClone(events),scope)
        if(!same(remote,head(events)))fail('ANCHOR_MISMATCH')
      }
      await verifyAnchor()
      if(!state&&!create)fail('BUSINESS_REFERENCE_MISSING')
      async function save(next,type){
        if(!active)fail('BUSINESS_TRANSACTION_CLOSED')
        let event=null
        const events=state?.events??[]
        if(anchor){
          const changes=next.changes??state?.changes
          next={schema:changes?3:2,scope:next.scope,reference:next.reference,reservations:next.reservations,...(changes?{changes}:{})}
          event=appendBusinessEvent(state,next,type)
          next.events=[...events,event]
          verifyBusinessHistory(next)
        }
        const p=Buffer.from(JSON.stringify(next))
        let envelope={payload:p.toString('base64'),mac:stateMac(p)}
        if(anchor){
          const iv=randomBytes(12),cipher=createCipheriv('aes-256-gcm',encKey,iv)
          cipher.setAAD(aad)
          const ciphertext=Buffer.concat([cipher.update(p),cipher.final()])
          envelope={version:2,iv:iv.toString('hex'),tag:cipher.getAuthTag().toString('hex'),payload:ciphertext.toString('base64'),mac:stateMac(p)}
        }
        const bytes=Buffer.from(JSON.stringify(envelope))
        if(bytes.length>MAX)fail('BUSINESS_STATE_FULL')
        const tmp=join(dir,recoverable?PENDING_NAME:'tmp-'+randomUUID())
        try{
          if(recoverable)await stageRecoverable(dir,bytes)
          else await write(tmp,bytes)
          // Remote CAS before local commit: an interrupted operation may leave
          // an orphaned reservation, but never silently permits a second one.
          if(anchor&&await anchor.advance(scopeHash,head(events),head(next.events),structuredClone(event),structuredClone(events),scope)!==true)fail('ANCHOR_CONFLICT')
          await rename(tmp,path);await sync(dir)
          state=next
        }catch(e){active=false;throw e}
        finally{if(!recoverable)await unlink(tmp).catch(e=>{if(e.code!=='ENOENT')throw e})}
      }
      const result=await fn({
        current:()=>{if(!active)fail('BUSINESS_TRANSACTION_CLOSED');return structuredClone(state)},
        save,
        scope
      })
      await verifyAnchor() // after document transaction, before any response leaves the tenant lock
      return result
    }finally{active=false;await unlink(lock);await sync(dir)}
  }
  return {
    ...(recoverable?{async recover(inputScope,options={}){
      if(!exact(inputScope,['actorId','clientId'])||!id(inputScope.actorId)||!id(inputScope.clientId))fail('BUSINESS_SCOPE_INVALID')
      const scope={actorId:inputScope.actorId,clientId:inputScope.clientId},{scopeHash,decode}=businessCodec(scope)
      return recoverAnchoredStore({...options,root,dir:join(root,scopeHash),scope,scopeHash,kind:'business',
        lockName:'tenant.lock',currentName:'state.json',maxBytes:MAX,decode,anchor})
    }}:{}),
    // Offline, explicit operator provisioning; compare-and-swap revision, preserves all reservation history.
    async provision(reference,{expectedReferenceSha256}={}){
      const scope=reference?.scope
      validateReference(reference,scope)
      return transaction(scope,async tx=>{
        const state=tx.current()
        if(state){
          if(expectedReferenceSha256!==digest(state.reference)||reference.revision!==state.reference.revision+1)fail('BUSINESS_REFERENCE_VERSION_CONFLICT')
          // Keep the invoice identity key stable across revisions; do not silently discard verified history.
          const identitySet=s=>s.identifiers.map(i=>JSON.stringify([i.kind,i.kind==='vat'?i.value.replace(/\s/g,'').toUpperCase():i.value.trim()])).sort()
          if(state.reference.suppliers.some(old=>{
            const next=reference.suppliers.find(s=>s.id===old.id)
            return !next||JSON.stringify(identitySet(old))!==JSON.stringify(identitySet(next))
          }))fail('BUSINESS_REFERENCE_IDENTITY_CHANGED')
          const nextHistory=new Set(reference.history.map(digest))
          if(state.reference.history.some(h=>!nextHistory.has(digest(h))))fail('BUSINESS_REFERENCE_HISTORY_REMOVED')
        }else if(expectedReferenceSha256!==null||reference.revision!==1)fail('BUSINESS_REFERENCE_VERSION_CONFLICT')
        await tx.save({schema:1,scope:tx.scope,reference,reservations:state?.reservations??[]},state?'REFERENCE_UPDATED':'REFERENCE_PROVISIONED')
        return {referenceSha256:digest(reference),revision:reference.revision}
      },{create:true})
    },
    async transact(scope,fn){
      return transaction(scope,async tx=>{
        const get=()=>tx.current()
        const assessed=new Map()
        const ensureActiveDocument=documentId=>{
          const state=get(),context=resolutionForDocument(state.changes??[],state.reservations,documentId)
          if(context?.kind==='source')fail('BUSINESS_RESERVATION_RETIRED')
        }
        const assertReservation=({summary,proofId,caseId,documentId,approvalId,proofEventHash,approvalEventHash})=>{
          const state=get()
          const r=state.reservations.find(x=>x.proofId===proofId)
          if(!r||r.caseId!==caseId||r.documentId!==documentId||
              !['invoiceKey','orderKey','inputSha256','xmlSha256','amount','currency'].every(k=>r[k]===summary[k])||
              (anchor&&(r.approvalId!==approvalId||r.proofEventHash!==proofEventHash||r.approvalEventHash!==approvalEventHash)))fail('BUSINESS_RESERVATION_MISSING')
          ensureActiveDocument(documentId)
          const context=resolutionForDocument(state.changes??[],state.reservations,documentId)
          if(context?.kind==='target'&&(summary.resolutionPlanSha256!==context.change.planSha256||
             !exactTargetReservation(r,context.change,state.reservations)))fail('RESOLUTION_BINDING_CONFLICT')
          return r
        }
        function resolutionPlan({reservation,packageId,packetSha256,packetEventHash,sourceSupplierId,sourceNumber,mode,reason,target}){
          if(!anchor||!recoverable)fail('RESOLUTION_NOT_CONFIGURED')
          const state=get(),r=assertReservation(reservation)
          const plan={version:1,scopeHash:businessScopeHash(tx.scope),businessHead:state.events.at(-1).eventHash,
           referenceSha256:digest(state.reference),mode,reason,sourceProofId:r.proofId,sourceReservationSha256:digest(r),
           sourcePackageId:packageId,sourcePackageSha256:packetSha256,sourcePacketEventHash:packetEventHash,
           sourceSupplierId,sourceNumber,orderKey:r.orderKey,target}
          if(!validResolutionPlan(plan))fail('RESOLUTION_INVALID')
          const record={plan,planSha256:digest(plan),confirmedBy:tx.scope.actorId,confirmedAt:new Date().toISOString()}
          assertResolutionRecord(record,tx.scope,state.reservations,state.changes??[],state.events.at(-1))
          return record
        }
        const session={
          ensureActiveDocument,
          ...(anchor&&recoverable?{
            replacementSource(documentId){
              const state=get(),context=resolutionForDocument(state.changes??[],state.reservations,documentId)
              if(context?.kind!=='target')return null
              const source=resolutionSource(context.change,state.reservations)
              if(!source)fail('RESOLUTION_INVALID')
              const p=context.change.plan
              return {reservation:structuredClone(source),packetId:p.sourcePackageId,packetSha256:p.sourcePackageSha256,packetEventHash:p.sourcePacketEventHash}
            },
            resolutionStatus({caseId,documentId}){
              const state=get(),context=resolutionForDocument(state.changes??[],state.reservations,documentId)
              if(!context)return {resolutionStatus:'NONE'}
              const c=context.change,p=c.plan,source=resolutionSource(c,state.reservations)
              if(!source||(context.kind==='source'?source.caseId:p.target.caseId)!==caseId)fail('RESOLUTION_INVALID')
              const replacement=p.target?state.reservations.find(r=>exactTargetReservation(r,c,state.reservations)):null
              // Reservation is not a prepared packet or a payment.
              return {resolutionStatus:p.mode==='cancel'?'INTERNAL_CANCELLED':replacement?'REPLACEMENT_RESERVED':'REPLACEMENT_REVIEW_REQUIRED',
                resolutionPlanSha256:c.planSha256,mode:p.mode,role:context.kind,originalRetired:true,sourceProofId:p.sourceProofId,
                ...(replacement?{replacementProofId:replacement.proofId}:{})}
            },
            planResolution(input){const r=resolutionPlan(input);return {planSha256:r.planSha256,mode:r.plan.mode,reason:r.plan.reason,sourceProofId:r.plan.sourceProofId,sourcePackageSha256:r.plan.sourcePackageSha256,target:r.plan.target,referenceSha256:r.plan.referenceSha256}},
            async confirmResolution(input,expectedPlanSha256){
              const record=resolutionPlan(input)
              if(expectedPlanSha256!==record.planSha256)fail('RESOLUTION_PLAN_CHANGED')
              const state=get()
              await tx.save({...state,changes:[...(state.changes??[]),record]},RESOLUTION_EVENT)
              return {resolutionPlanSha256:record.planSha256,resolutionEventHash:get().events.at(-1).eventHash,mode:record.plan.mode,originalRetired:true}
            }
          }:{}),
          async assess({client,proofId,reportBytes,technicalStatus,inputSha256,reportSha256,documentContext}){
            const state=get()
            if(!uuid(proofId))fail('BUSINESS_SCOPE_INVALID')
            const context=documentContext?resolutionForDocument(state.changes??[],state.reservations,documentContext.documentId):null
            const resolutionContext=context?{...context,source:resolutionSource(context.change,state.reservations)}:null
            const result=await assessBusiness({reportBytes,technicalStatus,inputSha256,reportSha256,reference:state.reference,
              reservations:state.reservations,proofId,resolutionContext,documentContext,loadEntity:(entityId,kind)=>scopedEntity(client,tx.scope,entityId,kind)})
            assessed.set(proofId,result.summary)
            return result
          },
          async reserve({summary,proofId,caseId,documentId,approvalId,proofEventHash,approvalEventHash}){
            const state=get()
            if(!uuid(proofId)||!id(caseId)||!id(documentId)||summary?.policy!==BUSINESS_POLICY||summary.status!=='MATCHED'||
                digest(assessed.get(proofId)??null)!==digest(summary)||summary.referenceSha256!==digest(state.reference)||
                !['invoiceKey','orderKey','inputSha256','xmlSha256'].every(k=>hash(summary[k])))fail('BUSINESS_PROOF_REQUIRED')
            ensureActiveDocument(documentId)
            const context=resolutionForDocument(state.changes??[],state.reservations,documentId)
            const source=context?.kind==='target'?resolutionSource(context.change,state.reservations):null
            const replacement=source&&summary.resolutionPlanSha256===context.change.planSha256&&
              exactTargetReservation({...summary,caseId,documentId},context.change,state.reservations)&&
              context.change.plan.referenceSha256===digest(state.reference)
            if(context?.kind==='target'&&!replacement)fail('RESOLUTION_BINDING_CONFLICT')
            if([...state.reservations,...state.reference.history.map(historyKeys)].some(r=>r.invoiceKey===summary.invoiceKey||
                (r.orderKey===summary.orderKey&&!(replacement&&r===source))||
                r.inputSha256===summary.inputSha256||r.xmlSha256===summary.xmlSha256))fail('BUSINESS_DUPLICATE_RESERVATION')
            if(state.reservations.length>=MAX_RESERVATIONS)fail('BUSINESS_STATE_FULL')
            const reservation={proofId,caseId,documentId,invoiceKey:summary.invoiceKey,orderKey:summary.orderKey,
              inputSha256:summary.inputSha256,xmlSha256:summary.xmlSha256,amount:summary.amount,currency:summary.currency,
              createdAt:new Date().toISOString(),...(anchor?{approvalId,proofEventHash,approvalEventHash}:{})}
            if(anchor&&!validAnchoredReservation(reservation))fail('BUSINESS_PROOF_REQUIRED')
            await tx.save({...state,reservations:[...state.reservations,reservation]},'RESERVATION_CREATED')
          },
          assertReservation(input){assertReservation(input)},
        }
        return fn(session)
      })
    }
  }
}

export function localBusinessFromEnv(env=process.env){
  if(env.MILA_PETRAPLAN_CONTEXT_KEY===env.MILA_PETRAPLAN_LEDGER_KEY||env.MILA_PETRAPLAN_CONTEXT_ROOT===env.MILA_PETRAPLAN_LEDGER_ROOT)fail('BUSINESS_STORE_NOT_CONFIGURED')
  return makeBusinessStore({root:env.MILA_PETRAPLAN_CONTEXT_ROOT,keyHex:env.MILA_PETRAPLAN_CONTEXT_KEY})
}

// Only this mandatory anchored factory is used by the local API in V0.13.
export function durableLocalBusinessFromEnv(env=process.env,{recoverable=false}={}){
 const root=env.MILA_PETRAPLAN_CONTEXT_ROOT,keyHex=env.MILA_PETRAPLAN_CONTEXT_KEY
 const contains=(a,b)=>{
   if(typeof a!=='string'||typeof b!=='string'||!isAbsolute(a)||!isAbsolute(b))return false
   const r=relative(a,b);return r===''||(!r.startsWith('..'+sep)&&r!=='..'&&!isAbsolute(r))
 }
 if([env.MILA_PETRAPLAN_LEDGER_KEY,env.MILA_PETRAPLAN_ARCHIVE_KEY].includes(keyHex)||
    [env.MILA_PETRAPLAN_LEDGER_ROOT,env.MILA_PETRAPLAN_ARCHIVE_ROOT].some(other=>contains(root,other)||contains(other,root)))fail('BUSINESS_STORE_NOT_CONFIGURED')
 return makeBusinessStore({root,keyHex,anchor:durableBusinessAnchorFromEnv(env),requireAnchor:true,recoverable})
}

export function recoverableLocalBusinessFromEnv(env=process.env){return durableLocalBusinessFromEnv(env,{recoverable:true})}
