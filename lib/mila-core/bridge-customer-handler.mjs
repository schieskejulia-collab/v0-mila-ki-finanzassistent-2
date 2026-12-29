import { createHash } from 'node:crypto'
import { isAbsolute } from 'node:path'
import { createBridgeAnchorClient } from './bridge-anchor-client.mjs'
import { openBridgeAudit } from './bridge-audit-sqlite.mjs'
import { createBridgeAsk } from './bridge-ask.mjs'
import { exactBridgeScope,sameBridgeScope,loadCustomerFileSources } from './bridge-file-sources.mjs'
import { readRequest } from './petraplan-preview.mjs'

const id=v=>typeof v==='string'&&/^[A-Za-z0-9_-]{1,128}$/.test(v)
const uuid=v=>typeof v==='string'&&/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/.test(v)
const digest=v=>createHash('sha256').update(JSON.stringify(v)).digest('hex')
const fields=['action','clientId','caseId','documentId']
const requests={
 request:fields,
 decide:[...fields,'questionId','choice','reason','connectorId'],
 act:[...fields,'questionId'],
}
const codes=new Map([
 ['AUTH_REQUIRED',401],['SCOPE_DENIED',403],['REVIEWER_DENIED',403],['QUESTION_NOT_IN_SCOPE',404],
 ['QUESTION_UNKNOWN_OR_CONSUMED',409],['DECISION_UNKNOWN_OR_CONSUMED',409],['DECISION_REJECTED',409],
 ['SOURCE_WORKFLOW_RECHECK_REQUIRED',409],['STATE_UNKNOWN_OR_CONSUMED',409],['STALE_QUESTION',409],['STALE_DECISION',409],
 ['SOURCE_CHANGED_DURING_REQUEST',409],['SOURCE_CHANGED_DURING_READ',409],
 ['SCOPE_CHANGED',409],['SCOPE_OR_REVISION_MISMATCH',409],['INVALID_DECISION',400],['UNKNOWN_OBSERVATION',400],
 ['SOURCE_UNAVAILABLE',409],['SOURCE_FORMAT_INVALID',409],['SOURCE_SIZE_INVALID',409],
 ['SOURCE_DIRECTORY_UNSAFE',503],['SOURCE_FILE_UNSAFE',503],['CHECKPOINT_GATE_DENIED',503],['ANCHOR_UPDATE_DENIED',503],
 ['ANCHOR_UNAVAILABLE',503],['ANCHOR_RESPONSE_INVALID',503],['ANCHOR_TRANSITION_DENIED',503],['ANCHOR_WITNESS_DENIED',503],['AUDIT_INTEGRITY_FAILURE',503],['STATE_INTEGRITY_FAILURE',503],
])
const invalidatingCodes=new Set(['STALE_QUESTION','STALE_DECISION','SOURCE_UNAVAILABLE','SOURCE_FORMAT_INVALID','SOURCE_SIZE_INVALID','SOURCE_CHANGED_DURING_READ','SOURCE_DIRECTORY_UNSAFE','SOURCE_FILE_UNSAFE','SCOPE_OR_REVISION_MISMATCH'])
const response=(status,body)=>Response.json({...body,requiresApproval:true,releaseAllowed:false,handoffReady:false,execution:'not_executed'},{status,headers:{'Cache-Control':'no-store, max-age=0'}})
const fail=(status,code)=>response(status,{success:false,code})
function valid(body){
 if(!body||typeof body!=='object'||Array.isArray(body)||!Object.hasOwn(requests,body.action))return false
 const keys=requests[body.action]
 if(Object.keys(body).length!==keys.length||!keys.every(k=>Object.hasOwn(body,k))||!['clientId','caseId','documentId'].every(k=>id(body[k])))return false
 if(body.action==='request')return true
 if(!uuid(body.questionId))return false
 if(body.action==='act')return true
 return typeof body.reason==='string'&&body.reason.trim().length>0&&body.reason.length<=2000&&
 ((body.choice==='continue_review'&&['sap','excel'].includes(body.connectorId))||(body.choice==='reject'&&body.connectorId===null))
}

// Local, single-tenant integration endpoint FACTORY. No production route.
// resolveScope and authorizePrincipal are trusted server-only functions. They
// resolve owner and CURRENT revision; authenticate provides the actual actor.
export function makeLocalCustomerBridgeHandler({enabled,tenantId,sourceRoot,auditPath,checkpointKey,anchor,authenticate,resolveScope,authorizePrincipal}){
 if(![enabled,authenticate,resolveScope,authorizePrincipal].every(f=>typeof f==='function')||
 !id(tenantId)||typeof sourceRoot!=='string'||!isAbsolute(sourceRoot)||typeof auditPath!=='string'||!isAbsolute(auditPath)||
 !Buffer.isBuffer(checkpointKey)||checkpointKey.length<32||typeof anchor?.read!=='function'||typeof anchor?.compareAndSet!=='function')throw Error('BRIDGE_CONFIG_INVALID')
 const key=Buffer.from(checkpointKey)
 return async function POST(req){
  if(!enabled())return fail(503,'LOCAL_BRIDGE_DISABLED')
  let audit
  try{
   const auth=await authenticate(req)
   const principalId=auth?.user?.id
   if(auth?.error||!id(principalId))return fail(401,'AUTH_REQUIRED')
   let body
   try{body=await readRequest(req)}catch{return fail(400,'INVALID_REQUEST')}
   if(!valid(body))return fail(400,'INVALID_REQUEST')
   if(body.clientId!==tenantId)return fail(403,'SCOPE_DENIED')
   const ids={clientId:body.clientId,caseId:body.caseId,documentId:body.documentId}
   const lookup=async()=>{
    const result=await resolveScope({principalId,...ids,operation:body.action})
    if(!result||!id(result.actorId)||!Object.keys(ids).every(k=>result[k]===ids[k])||
       !Number.isSafeInteger(result.revision)||result.revision<1)throw Error('SCOPE_DENIED')
    const scope=exactBridgeScope(result)
    if(await authorizePrincipal({principalId,scope,revision:result.revision,operation:body.action})!==true)throw Error('SCOPE_DENIED')
    return {...scope,revision:result.revision}
   }
   const initial=await lookup()
   const scope=exactBridgeScope(initial)
   const authorize=async requested=>{
    if(!sameBridgeScope(requested,scope))throw Error('SCOPE_DENIED')
    const current=await lookup()
    if(!sameBridgeScope(current,scope)||current.revision!==initial.revision)throw Error('SCOPE_CHANGED')
    return current
   }
   // The database must match a separately provisioned EXACT checkpoint.
   audit=openBridgeAudit(auditPath,tenantId,{key,anchor})
   const bridge=createBridgeAsk({
    authorize,
    authorizeReviewer:async ({reviewerId,scope:requested,revision})=>
     reviewerId===principalId&&sameBridgeScope(requested,scope)&&revision===initial.revision&&
     (await authorize(requested)).revision===revision,
    audit,
    loadSources:requested=>loadCustomerFileSources({root:sourceRoot,scope:requested,authorize}),
   })
   if(body.action==='request') {
    const question=await bridge.request(scope)
    return response(200,{success:true,question})
   }
   const phase=body.action==='decide'?'pending':'decided'
   const previous=audit.getState(body.questionId,phase)
   if(!previous||!sameBridgeScope(previous.scope,scope))return fail(404,'QUESTION_NOT_IN_SCOPE')
   const sourceQuestion=body.action==='decide'?previous:previous.question
   if(sourceQuestion?.sourceMode!=='server-reloaded-v1'||!Array.isArray(sourceQuestion.observations)||
     sourceQuestion.observations.length!==2||sourceQuestion.observations.some(o=>!o.provenance?.sourceArtifact))return fail(409,'SOURCE_WORKFLOW_RECHECK_REQUIRED')
   // The original reviewer must perform ACT; approval cannot be borrowed.
   if(body.action==='act'&&previous.reviewerId!==principalId)return fail(403,'REVIEWER_DENIED')
   function invalidate(code){
    audit.append('SOURCE_INVALIDATED',{questionId:body.questionId,scope,revision:previous.revision,
      invalidatedRecordSha256:digest(previous),invalidatedRecord:structuredClone(previous),code,releaseAllowed:false,execution:'not_executed'})
   }
   if(previous.revision!==initial.revision){invalidate('SCOPE_CHANGED');return fail(409,'SCOPE_CHANGED')}
   try{
    if(body.action==='decide') {
     const decision=await bridge.decide(body.questionId,undefined,{reviewerId:principalId,choice:body.choice,reason:body.reason,connectorId:body.connectorId})
     return response(200,{success:true,decision})
    }
    const task=await bridge.act(body.questionId)
    return response(200,{success:true,task})
   }catch(e){
    // Persist an observed source mismatch before returning it; restored bytes
    // must not revive the old question/decision. Scope/authorization denial
    // alone does not let a caller invalidate someone else's workflow.
    if(invalidatingCodes.has(e?.message))invalidate(e.message)
    throw e
   }
  }catch(e){const code=codes.has(e?.message)?e.message:'BRIDGE_FAILED';return fail(codes.get(code)??503,code)}
  finally{if(audit)audit.close()}
 }
}

// V0.11: explicit independent-process anchor. No automatic fallback to the
// in-memory prototype or unanchored storage when the service is unreachable.
export function makeDurableLocalCustomerBridgeHandler({anchorService,anchor,...options}){
 if(anchor!==undefined||!anchorService||anchorService.tenantId!==options.tenantId)throw Error('ANCHOR_CLIENT_CONFIG_INVALID')
 const durable=createBridgeAnchorClient(anchorService)
 return makeLocalCustomerBridgeHandler({...options,anchor:durable})
}
