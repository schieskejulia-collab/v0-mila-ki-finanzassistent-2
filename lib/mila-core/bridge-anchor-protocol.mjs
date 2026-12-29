import {createHash,createHmac,sign,verify,timingSafeEqual} from 'node:crypto'
export const ZERO='0'.repeat(64)
export const MAX_FRAME=16384
export const MAX_SEQUENCE=10000
export const id=v=>typeof v==='string'&&/^[A-Za-z0-9_-]{1,128}$/.test(v)
export const hex=v=>typeof v==='string'&&/^[a-f0-9]{64}$/.test(v)
export const digest=v=>createHash('sha256').update(JSON.stringify(v)).digest('hex')
export const exact=(value,fields)=>value&&typeof value==='object'&&!Array.isArray(value)&&Object.keys(value).length===fields.length&&fields.every(k=>Object.hasOwn(value,k))
const checkpointFields=['version','tenant','sequence','head','mac']
export function validCheckpoint(c,tenant){
 return exact(c,checkpointFields)&&c.version===1&&c.tenant===tenant&&id(tenant)&&Number.isSafeInteger(c.sequence)&&c.sequence>=0&&c.sequence<=MAX_SEQUENCE&&hex(c.head)&&hex(c.mac)&&(c.sequence===0?c.head===ZERO:c.head!==ZERO)
}
export const checkpointBody=c=>({version:c.version,tenant:c.tenant,sequence:c.sequence,head:c.head,mac:c.mac})
export function sameCheckpoint(a,b){return !!a&&!!b&&checkpointFields.every(k=>a[k]===b[k])}
const eventFields=['sequence','previous','type','questionId','revision','recordSha256','sha256']
const types=new Set(['QUESTION_CREATED','DECISION_RECORDED','INTERNAL_REVIEW_CREATED','SOURCE_INVALIDATED'])
// Reserved namespace keeps invoice commitments separate from Customer Bridge decisions.
const invoiceTypes=new Set(['CHECK_STARTED','CHECK_FAILED','CHECK_RECORDED','APPROVED','HANDOFF_PREPARED','INVALIDATED'].map(t=>'PETRAPLAN_'+t))
export const petraPlanStreamScope=tenant=>typeof tenant==='string'&&/^pp-[a-f0-9]{64}$/.test(tenant)?tenant.slice(3):null
// Tenant-wide reference and reservation commitments use a separate namespace.
const businessTypes=new Set(['REFERENCE_PROVISIONED','REFERENCE_UPDATED','RESERVATION_CREATED','RESERVATION_RESOLVED'].map(t=>'PETRAPLAN_BUSINESS_'+t))
export const petraPlanBusinessStreamScope=tenant=>typeof tenant==='string'&&/^pb-[a-f0-9]{64}$/.test(tenant)?tenant.slice(3):null
const validEventType=(tenant,event,previous)=>{
 const scope=petraPlanStreamScope(tenant)
 if(scope)return invoiceTypes.has(event.type)&&event.questionId===scope&&event.revision===1
 const businessScope=petraPlanBusinessStreamScope(tenant)
 if(businessScope)return businessTypes.has(event.type)&&event.questionId===businessScope&&event.revision===1&&
   (previous.sequence===0?event.type==='PETRAPLAN_BUSINESS_REFERENCE_PROVISIONED':event.type!=='PETRAPLAN_BUSINESS_REFERENCE_PROVISIONED')
 return types.has(event.type)
}
export function validExtension(previous,next,event){
 if(!validCheckpoint(previous,previous?.tenant)||!validCheckpoint(next,previous.tenant)||next.sequence!==previous.sequence+1||next.head===previous.head||
 !exact(event,eventFields)||event.sequence!==next.sequence||event.previous!==previous.head||!validEventType(previous.tenant,event,previous)||!id(event.questionId)||!Number.isSafeInteger(event.revision)||event.revision<1||!hex(event.recordSha256)||!hex(event.sha256)||event.sha256!==next.head)return false
 return digest({sequence:event.sequence,previous:event.previous,type:event.type,questionId:event.questionId,revision:event.revision,recordSha256:event.recordSha256})===event.sha256
}
const receiptFields=['version','checkpoint','previousReceiptSha256','eventSha256']
const signedReceiptFields=[...receiptFields,'signature']
const receiptBody=r=>({version:r.version,checkpoint:checkpointBody(r.checkpoint),previousReceiptSha256:r.previousReceiptSha256,eventSha256:r.eventSha256})
const signatureOK=s=>typeof s==='string'&&/^[A-Za-z0-9+/]{86}==$/.test(s)
const signedBytes=(domain,body)=>Buffer.from(JSON.stringify([domain,body]))
const signed=(domain,body,key)=>sign(null,signedBytes(domain,body),key).toString('base64')
const validSignature=(domain,body,sig,key)=>{
 try{return signatureOK(sig)&&Buffer.from(sig,'base64').toString('base64')===sig&&key?.asymmetricKeyType==='ed25519'&&verify(null,signedBytes(domain,body),key,Buffer.from(sig,'base64'))}catch{return false}
}
export function signAnchorReceipt(checkpoint,previousReceiptSha256,eventSha256,key){
 const body={version:1,checkpoint:checkpointBody(checkpoint),previousReceiptSha256,eventSha256}
 return {...body,signature:signed('mila-anchor-receipt-v1',body,key)}
}
export function verifyAnchorReceipt(receipt,tenant,key){
 if(!exact(receipt,signedReceiptFields)||receipt.version!==1||!validCheckpoint(receipt.checkpoint,tenant))return false
 const seq=receipt.checkpoint.sequence
 if(seq===0?(receipt.previousReceiptSha256!==null||receipt.eventSha256!==null):(!hex(receipt.previousReceiptSha256)||receipt.eventSha256!==receipt.checkpoint.head))return false
 return validSignature('mila-anchor-receipt-v1',receiptBody(receipt),receipt.signature,key)
}
export const receiptHash=r=>digest({...receiptBody(r),signature:r.signature})
export function validWitness(w){
 return w===null||(exact(w,['sequence','receiptSha256'])&&Number.isSafeInteger(w.sequence)&&w.sequence>=0&&w.sequence<=MAX_SEQUENCE&&hex(w.receiptSha256))
}
const requestFields=['version','tenant','operation','nonce','previous','next','event','witness']
const requestBody=r=>Object.fromEntries(requestFields.map(k=>[k,r[k]]))
const requestMac=(r,key)=>createHmac('sha256',key).update(signedBytes('mila-anchor-request-v1',requestBody(r))).digest('hex')
export function makeAnchorRequest({tenant,operation,nonce,previous=null,next=null,event=null,witness=null},key){
 const body={version:1,tenant,operation,nonce,previous,next,event,witness}
 return {...body,mac:requestMac(body,key)}
}
export function validateAnchorRequest(r,key){
 if(!exact(r,[...requestFields,'mac'])||r.version!==1||!id(r.tenant)||!hex(r.nonce)||!hex(r.mac)||!['read','advance'].includes(r.operation)||!validWitness(r.witness))return false
 if(r.operation==='read'&&(r.previous!==null||r.next!==null||r.event!==null))return false
 return timingSafeEqual(Buffer.from(r.mac,'hex'),Buffer.from(requestMac(r,key),'hex'))
}
const responseFields=['version','tenant','operation','nonce','requestSha256','status','receipt']
const responseBody=r=>Object.fromEntries(responseFields.map(k=>[k,r[k]]))
export function signAnchorResponse(request,status,receipt,key){
 const body={version:1,tenant:request.tenant,operation:request.operation,nonce:request.nonce,requestSha256:digest(requestBody(request)),status,receipt}
 return {...body,signature:signed('mila-anchor-response-v1',body,key)}
}
export function validateAnchorResponse(response,request,key){
 return exact(response,[...responseFields,'signature'])&&response.version===1&&response.tenant===request.tenant&&response.operation===request.operation&&response.nonce===request.nonce&&response.requestSha256===digest(requestBody(request))&&['ok','stale','denied'].includes(response.status)&&
 validSignature('mila-anchor-response-v1',responseBody(response),response.signature,key)&&
 (response.status==='denied'?response.receipt===null:verifyAnchorReceipt(response.receipt,request.tenant,key))
}
