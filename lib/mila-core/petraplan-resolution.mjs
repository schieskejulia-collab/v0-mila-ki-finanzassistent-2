import {digest,exact,hex,id} from './bridge-anchor-protocol.mjs'
const uuid=v=>typeof v==='string'&&/^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/.test(v)
const fail=code=>{throw Object.assign(Error(code),{code})}
const clean=v=>typeof v==='string'&&v.length>0&&v.length<=256&&v.trim()===v&&!/[\p{Cc}\p{Cf}]/u.test(v)
export const RESOLUTION_EVENT='RESERVATION_RESOLVED'
export const RESOLUTION_REASONS=new Set(['WRONG_AMOUNT','WRONG_DETAILS','DUPLICATE_REQUEST','WITHDRAWN','OTHER_REVIEWED'])
const fields=['version','scopeHash','businessHead','referenceSha256','mode','reason','sourceProofId','sourceReservationSha256','sourcePackageId','sourcePackageSha256','sourcePacketEventHash','sourceSupplierId','sourceNumber','orderKey','target']
export const bindingHash=document=>digest([document.file_url,document.file_name,document.assignment_revision])
export const validTarget=t=>exact(t,['caseId','documentId','inputSha256','bindingSha256'])&&id(t.caseId)&&id(t.documentId)&&hex(t.inputSha256)&&hex(t.bindingSha256)
export function validResolutionPlan(p){
 return exact(p,fields)&&p.version===1&&['cancel','replace'].includes(p.mode)&&RESOLUTION_REASONS.has(p.reason)&&
  ['scopeHash','businessHead','referenceSha256','sourceReservationSha256','sourcePackageSha256','sourcePacketEventHash','orderKey'].every(k=>hex(p[k]))&&
  uuid(p.sourceProofId)&&uuid(p.sourcePackageId)&&id(p.sourceSupplierId)&&clean(p.sourceNumber)&&
  (p.mode==='cancel'?p.target===null:validTarget(p.target))
}
export function resolutionSource(change,reservations){
 return reservations.find(r=>r.proofId===change.plan.sourceProofId&&digest(r)===change.plan.sourceReservationSha256)
}
export function validResolutionRecord(record,scope,reservations,previousChanges,previousEvent){
 if(!exact(record,['plan','planSha256','confirmedBy','confirmedAt'])||!validResolutionPlan(record.plan)||digest(record.plan)!==record.planSha256||
    record.confirmedBy!==scope.actorId||typeof record.confirmedAt!=='string'||!Number.isFinite(Date.parse(record.confirmedAt)))return false
 const p=record.plan,r=resolutionSource(record,reservations)
 if(!r||p.scopeHash!==digest(scope)||p.businessHead!==previousEvent?.eventHash||p.referenceSha256!==previousEvent?.data.referenceSha256||
    p.orderKey!==r.orderKey||digest([p.sourceSupplierId,p.sourceNumber])!==r.invoiceKey||
    previousChanges.some(c=>c.plan.orderKey===p.orderKey||c.plan.sourceProofId===p.sourceProofId))return false
 if(p.target&&(reservations.some(v=>v.documentId===p.target.documentId||v.inputSha256===p.target.inputSha256)||
    previousChanges.some(c=>c.plan.target?.documentId===p.target.documentId||c.plan.target?.inputSha256===p.target.inputSha256)))return false
 return true
}
export function resolutionForDocument(changes,reservations,documentId){
 const source=changes.find(c=>resolutionSource(c,reservations)?.documentId===documentId)
 if(source)return {kind:'source',change:source}
 const target=changes.find(c=>c.plan.target?.documentId===documentId)
 return target?{kind:'target',change:target}:null
}
export function exactTargetReservation(r,record,reservations){
 const p=record?.plan,t=p?.target,source=record&&resolutionSource(record,reservations)
 return !!(source&&t&&p.mode==='replace'&&r.caseId===t.caseId&&r.documentId===t.documentId&&r.inputSha256===t.inputSha256&&
   r.orderKey===source.orderKey&&r.invoiceKey!==source.invoiceKey&&r.xmlSha256!==source.xmlSha256&&r.currency===source.currency)
}
export function assertResolutionRecord(record,scope,reservations,changes,previousEvent){
 if(!validResolutionRecord(record,scope,reservations,changes,previousEvent))fail('RESOLUTION_INVALID')
}
