import {digest,exact,hex,id} from './bridge-anchor-protocol.mjs'
import {RESOLUTION_EVENT,validResolutionRecord,resolutionForDocument,exactTargetReservation,resolutionSource} from './petraplan-resolution.mjs'
export const BUSINESS_EVENT_LIMIT=4000
export const BUSINESS_EVENT_TYPES=new Set(['REFERENCE_PROVISIONED','REFERENCE_UPDATED','RESERVATION_CREATED',RESOLUTION_EVENT])
const fail=code=>{throw Object.assign(Error(code),{code})}
const uuid=v=>typeof v==='string'&&/^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/.test(v)
export function canonicalBusinessScope(scope){
 if(!scope||!id(scope.actorId)||!id(scope.clientId))fail('BUSINESS_SCOPE_INVALID')
 return {actorId:scope.actorId,clientId:scope.clientId}
}
export const businessScopeHash=scope=>digest(canonicalBusinessScope(scope))
export const petraPlanBusinessAnchorStream=scope=>'pb-'+businessScopeHash(scope)
const reservationFields=['proofId','caseId','documentId','invoiceKey','orderKey','inputSha256','xmlSha256','amount','currency','createdAt','approvalId','proofEventHash','approvalEventHash']
export function validAnchoredReservation(r){
 return exact(r,reservationFields)&&uuid(r.proofId)&&id(r.caseId)&&id(r.documentId)&&uuid(r.approvalId)&&
 ['invoiceKey','orderKey','inputSha256','xmlSha256','proofEventHash','approvalEventHash'].every(k=>hex(r[k]))&&
 typeof r.amount==='string'&&typeof r.currency==='string'&&typeof r.createdAt==='string'
}
const payload=state=>({schema:state.schema,scope:state.scope,reference:state.reference,reservations:state.reservations,...(state.schema===3?{changes:state.changes}:{})})
function stateData(state){
 return {stateSha256:digest(payload(state)),referenceSha256:digest(state.reference),revision:state.reference.revision,
  reservationCount:state.reservations.length,lastReservationSha256:state.reservations.length?digest(state.reservations.at(-1)):null,
  ...(state.schema===3?{resolutionCount:state.changes.length,lastResolutionSha256:digest(state.changes.at(-1))}:{})}
}
export function appendBusinessEvent(previous,next,type){
 const events=previous?.events??[]
 if(!BUSINESS_EVENT_TYPES.has(type)||events.length>=BUSINESS_EVENT_LIMIT)fail('BUSINESS_STATE_FULL')
 const body={seq:events.length+1,prev:events.at(-1)?.eventHash??null,type,at:new Date().toISOString(),data:stateData(next)}
 return {...body,eventHash:digest(body)}
}
export function verifyBusinessHistory(state){
 const newer=state?.schema===3
 if(!exact(state,['schema','scope','reference','reservations','events',...(newer?['changes']:[])])||![2,3].includes(state.schema)||
 !exact(state.scope,['actorId','clientId'])||!Array.isArray(state.reservations)||!state.reservations.every(validAnchoredReservation)||
 (newer&&(!Array.isArray(state.changes)||state.changes.length<1||state.changes.length>3000))||
 !Array.isArray(state.events)||state.events.length<1||state.events.length>BUSINESS_EVENT_LIMIT)fail('BUSINESS_STATE_TAMPERED')
 const changes=state.changes??[],seen=Object.fromEntries(['proofId','approvalId','invoiceKey','inputSha256','xmlSha256'].map(k=>[k,new Set()]))
 const reservations=[],resolved=[]
 let previous=null
 for(const [i,e] of state.events.entries()){
  if(!exact(e,['seq','prev','type','at','data','eventHash'])||e.seq!==i+1||e.prev!==(previous?.eventHash??null)||
    !BUSINESS_EVENT_TYPES.has(e.type)||typeof e.at!=='string'||!hex(e.eventHash)||
    digest({seq:e.seq,prev:e.prev,type:e.type,at:e.at,data:e.data})!==e.eventHash)fail('BUSINESS_STATE_TAMPERED')
  const d=e.data,p=previous?.data,extended=Object.hasOwn(d,'resolutionCount'),count=extended?d.resolutionCount:0
  if(!exact(d,['stateSha256','referenceSha256','revision','reservationCount','lastReservationSha256',...(extended?['resolutionCount','lastResolutionSha256']:[])])||
    !hex(d.stateSha256)||!hex(d.referenceSha256)||!Number.isSafeInteger(d.revision)||d.revision<1||
    !Number.isSafeInteger(d.reservationCount)||d.reservationCount<0||d.reservationCount>state.reservations.length||
    d.lastReservationSha256!==(d.reservationCount?digest(state.reservations[d.reservationCount-1]):null)||
    (extended&&(!newer||!Number.isSafeInteger(count)||count<1||count>changes.length||d.lastResolutionSha256!==digest(changes[count-1])))||
    count!==resolved.length+(e.type===RESOLUTION_EVENT?1:0))fail('BUSINESS_STATE_TAMPERED')
  if(!p){
   if(e.type!=='REFERENCE_PROVISIONED'||d.revision!==1||d.reservationCount!==0||count!==0)fail('BUSINESS_STATE_TAMPERED')
  }else if(e.type==='REFERENCE_UPDATED'){
   if(d.revision!==p.revision+1||d.reservationCount!==p.reservationCount||d.referenceSha256===p.referenceSha256)fail('BUSINESS_STATE_TAMPERED')
  }else if(e.type==='RESERVATION_CREATED'){
   if(d.revision!==p.revision||d.referenceSha256!==p.referenceSha256||d.reservationCount!==p.reservationCount+1)fail('BUSINESS_STATE_TAMPERED')
   const r=state.reservations[d.reservationCount-1]
   for(const k of Object.keys(seen)){if(seen[k].has(r[k]))fail('BUSINESS_STATE_TAMPERED');seen[k].add(r[k])}
   const context=resolutionForDocument(resolved,reservations,r.documentId)
   const duplicates=reservations.filter(old=>old.orderKey===r.orderKey)
   if(context?.kind==='source'||(context?.kind==='target'&&(!exactTargetReservation(r,context.change,reservations)||context.change.plan.referenceSha256!==d.referenceSha256||duplicates.length!==1))||
     (duplicates.length&&(context?.kind!=='target'||duplicates.length!==1||duplicates[0]!==resolutionSource(context.change,reservations))))fail('BUSINESS_STATE_TAMPERED')
   reservations.push(r)
  }else if(e.type===RESOLUTION_EVENT){
   if(d.revision!==p.revision||d.referenceSha256!==p.referenceSha256||d.reservationCount!==p.reservationCount||
    !validResolutionRecord(changes[count-1],state.scope,reservations,resolved,previous))fail('BUSINESS_STATE_TAMPERED')
   resolved.push(changes[count-1])
  }else fail('BUSINESS_STATE_TAMPERED')
  previous=e
 }
 if(reservations.length!==state.reservations.length||resolved.length!==changes.length||digest(previous.data)!==digest(stateData(state)))fail('BUSINESS_STATE_TAMPERED')
 return true
}
