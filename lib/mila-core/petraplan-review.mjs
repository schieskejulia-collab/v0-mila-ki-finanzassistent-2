import { resolveKeyEnvironment } from './petraplan-key-provider.mjs'
import { readRequest, scopedDocument } from './petraplan-preview.mjs'
export { isLocalReviewEnabled, legacyRoutePaused } from './petraplan-flags.mjs'
import { makeProofLedger, ledgerError } from './petraplan-proof-ledger.mjs'
import { durablePetraPlanAnchorFromEnv } from './petraplan-durable-anchor.mjs'
import { localArchiveFromEnv } from './petraplan-archive.mjs'
import {bindingHash,RESOLUTION_REASONS} from './petraplan-resolution.mjs'
import { sha256, MAX_INPUT_BYTES } from './petraplan-local-runner.mjs'

const id=value=>typeof value==='string'&&/^[A-Za-z0-9_-]{1,128}$/.test(value)
const uuid=value=>typeof value==='string'&&/^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/.test(value)
const hash=value=>typeof value==='string'&&/^[a-f0-9]{64}$/.test(value)
const base=['action','clientId','caseId','documentId']
const reference=['proofId','inputSha256','reportSha256','proofEventHash']
const actionKeys={
  check:base,
  status:base,
  view:[...base,...reference],
  approve:[...base,...reference,'approved','businessConfirmed','visualConfirmed'],
  prepare:[...base,...reference,'approvalId'],
  package:[...base,...reference,'approvalId','packetId','packetSha256'],
  resolution_status:base,
  resolution_plan:[...base,...reference,'approvalId','packetId','packetSha256','mode','reason','replacement'],
  resolution_confirm:[...base,...reference,'approvalId','packetId','packetSha256','mode','reason','replacement','planSha256','confirmed'],
}
const headers={'Cache-Control':'no-store, max-age=0'}
const reply=(status,data)=>Response.json({...data,releaseAllowed:false,handoffReady:false,execution:'not_executed'},{status,headers})
const fail=(status,code)=>reply(status,{success:false,code})
const raise=code=>{throw ledgerError(code)}
export const localLedgerFromEnv=(env=process.env)=>{if((env.MILA_PETRAPLAN_KEY_PROVIDER??'local')!=='local')throw Error('KEY_PROVIDER_UNAVAILABLE');return makeProofLedger({root:env.MILA_PETRAPLAN_LEDGER_ROOT,keyHex:env.MILA_PETRAPLAN_LEDGER_KEY,requireBusiness:true,requireOrigin:true,archive:localArchiveFromEnv(env),requireArchive:true,archiveOnly:true,encryptJournal:true,tenantKeys:env.MILA_PETRAPLAN_TENANT_KEYS==='1'})}
// Actual local API uses only this strict factory. Legacy injection remains for
// historical tests/migration analysis; it is not an operational fallback.
export function durableLocalLedgerFromEnv(env=process.env,{recoverable=false}={}){
 if((env.MILA_PETRAPLAN_KEY_PROVIDER??'local')!=='local')throw Error('KEY_PROVIDER_UNAVAILABLE')
 return makeProofLedger({root:env.MILA_PETRAPLAN_LEDGER_ROOT,keyHex:env.MILA_PETRAPLAN_LEDGER_KEY,requireBusiness:true,requireOrigin:true,archive:localArchiveFromEnv(env),requireArchive:true,archiveOnly:true,encryptJournal:true,tenantKeys:env.MILA_PETRAPLAN_TENANT_KEYS==='1',anchor:durablePetraPlanAnchorFromEnv(env),requireAnchor:true,recoverable})
}
export function recoverableLocalLedgerFromEnv(env=process.env){return durableLocalLedgerFromEnv(env,{recoverable:true})}
export async function ledgerFromKeyProvider(env,provider){return localLedgerFromEnv(await resolveKeyEnvironment(env,provider))}


function validRequest(body) {
  if(!body||typeof body!=='object'||Array.isArray(body)||!Object.hasOwn(actionKeys,body.action))return false
  const keys=actionKeys[body.action]
  if(Object.keys(body).length!==keys.length||!keys.every(k=>Object.hasOwn(body,k))||
      !['clientId','caseId','documentId'].every(k=>id(body[k])))return false
  if(['check','status','resolution_status'].includes(body.action))return true
  if(!uuid(body.proofId)||!hash(body.inputSha256)||!(hash(body.reportSha256)||body.reportSha256===null)||!hash(body.proofEventHash))return false
  if(body.action==='approve')return body.approved===true&&body.businessConfirmed===true&&typeof body.visualConfirmed==='boolean'
  if(body.action==='prepare')return uuid(body.approvalId)
  if(body.action==='package')return uuid(body.approvalId)&&uuid(body.packetId)&&hash(body.packetSha256)
  if(['resolution_plan','resolution_confirm'].includes(body.action)){
    const t=body.replacement
    return uuid(body.approvalId)&&uuid(body.packetId)&&hash(body.packetSha256)&&RESOLUTION_REASONS.has(body.reason)&&
      (body.mode==='cancel'?t===null:body.mode==='replace'&&t&&Object.keys(t).length===2&&id(t.caseId)&&id(t.documentId)&&t.documentId!==body.documentId)&&
      (body.action!=='resolution_confirm'||(body.confirmed===true&&hash(body.planSha256)))
  }
  return true
}

const documentContext=(args,document)=>({caseId:args.caseId,documentId:args.documentId,bindingSha256:bindingHash(document)})
const revisionValid = value => typeof value === 'string' && /^[1-9][0-9]{0,18}$/.test(value)
async function retrieve({client,actor,args,downloadObject}) {
  const document=await scopedDocument(client,actor,args)
  if(!document)raise('DOCUMENT_NOT_IN_SCOPE')
  if(!revisionValid(document.assignment_revision))raise('ASSIGNMENT_REVISION_REQUIRED')
  if(typeof document.file_name!=='string'||!/\.(xml|pdf)$/i.test(document.file_name))raise('UNSUPPORTED_FILE_TYPE')
  const blob=await downloadObject(document.file_url)
  if(!blob)raise('FILE_NOT_FOUND')
  if(!(blob instanceof Blob)||blob.size<1||blob.size>MAX_INPUT_BYTES)raise('INVALID_FILE_SIZE')
  const bytes=Buffer.from(await blob.arrayBuffer())
  if(bytes.length<1||bytes.length>MAX_INPUT_BYTES)raise('INVALID_FILE_SIZE')
  if((bytes.subarray(0,5).toString()==='%PDF-')!==/\.pdf$/i.test(document.file_name))raise('FILE_KIND_MISMATCH')
  const current=await scopedDocument(client,actor,args)
  if(!current||current.file_url!==document.file_url||current.file_name!==document.file_name||current.assignment_revision!==document.assignment_revision)raise('SCOPE_CHANGED')
  return {document,bytes}
}
function verifyReference(body,proof,proofEventHash) {
  if(body.proofId!==proof.proofId||body.inputSha256!==proof.review.inputSha256||
      body.reportSha256!==proof.review.reportSha256||body.proofEventHash!==proofEventHash)raise('STALE_PROOF')
}
const invalidationCodes=new Set(['DOCUMENT_NOT_IN_SCOPE','FILE_NOT_FOUND','UNSUPPORTED_FILE_TYPE','INVALID_FILE_SIZE','FILE_KIND_MISMATCH','SCOPE_CHANGED','ORIGINAL_CHANGED','ASSIGNMENT_REVISION_REQUIRED'])
const codes=new Map([
  ['DOCUMENT_NOT_IN_SCOPE',404],['FILE_NOT_FOUND',404],['UNSUPPORTED_FILE_TYPE',415],['FILE_KIND_MISMATCH',415],
  ['INVALID_FILE_SIZE',413],['ASSIGNMENT_REVISION_REQUIRED',503],['SCOPE_CHANGED',409],['ORIGINAL_CHANGED',409],['NO_CURRENT_PROOF',409],
  ['STALE_PROOF',409],['CHECK_BLOCKED',409],['CONFIRMATION_REQUIRED',400],['APPROVAL_REQUIRED',409],
  ['BUSINESS_BLOCKED',409],['BUSINESS_CONTEXT_CHANGED',409],['BUSINESS_PROOF_REQUIRED',409],['BUSINESS_PROOF_INVALID',503],
  ['BUSINESS_REFERENCE_MISSING',503],['BUSINESS_STORE_NOT_CONFIGURED',503],['BUSINESS_STORE_NOT_PRIVATE',503],['BUSINESS_STATE_TAMPERED',503],
  ['BUSINESS_STATE_FULL',503],['BUSINESS_BUSY',429],['MILA_CONTEXT_UNAVAILABLE',503],['BUSINESS_DUPLICATE_RESERVATION',409],['BUSINESS_RESERVATION_MISSING',409],
  ['ORIGIN_BLOCKED',409],['ORIGIN_PROOF_REQUIRED',409],['ORIGIN_CONTEXT_CHANGED',409],['ORIGIN_STORE_NOT_CONFIGURED',503],['ORIGIN_PROOF_INVALID',503],
  ['ARCHIVE_PROOF_REQUIRED',409],['ARCHIVE_STORE_NOT_CONFIGURED',503],['ARCHIVE_STORE_NOT_PRIVATE',503],['ARCHIVE_MISSING',503],['ARCHIVE_FILE_INVALID',503],['ARCHIVE_HASH_MISMATCH',503],['ARCHIVE_AUTH_FAILED',503],['ARCHIVE_CONTENT_MISMATCH',503],['ARCHIVE_RECEIPT_INVALID',503],['ARCHIVE_ALREADY_EXISTS',503],['ARCHIVE_CONTENT_INVALID',503],['ARCHIVE_CONTEXT_INVALID',503],['ORIGIN_CONTROL_STORE_NOT_CONFIGURED',503],
  ['PACKAGE_NOT_PREPARED',409],['STALE_PACKAGE',409],['PACKAGE_TAMPERED',503],['HANDOFF_ALREADY_PREPARED',409],['LEDGER_BUSY',429],['LEDGER_TAMPERED',503],['LEDGER_MISSING',503],
  ['LEDGER_NOT_CONFIGURED',503],['LEDGER_NOT_PRIVATE',503],['LEDGER_FULL',503],['PROOF_TAMPERED',503],
  ['PROOF_MISSING',503],['PROOF_HASH_MISMATCH',503],['PROOF_CONTRACT',503],['INVALID_ENGINE_RESULT',502],
])
for(const code of ['ANCHOR_NOT_CONFIGURED','ANCHOR_CONFIG_INVALID','ANCHOR_SCOPE_NOT_PROVISIONED','ANCHOR_CLIENT_CONFIG_INVALID','ANCHOR_WITNESS_INVALID','ANCHOR_WITNESS_DENIED','ANCHOR_TENANT_DENIED','ANCHOR_REQUEST_DENIED','ANCHOR_RESPONSE_INVALID','ANCHOR_TRANSITION_DENIED','ANCHOR_UNAVAILABLE','ANCHOR_LEDGER_INVALID'])codes.set(code,503)
codes.set('ANCHOR_MISMATCH',409);codes.set('ANCHOR_CONFLICT',409);codes.set('BUSINESS_LEGACY_STATE_DENIED',503);codes.set('RECOVERY_REQUIRED',503);codes.set('RECOVERY_NOT_CONFIGURED',503);codes.set('RECOVERY_BUSY',429);codes.set('RECOVERY_LOCK_UNKNOWN',503)
for(const code of ['RESOLUTION_INVALID','RESOLUTION_PLAN_CHANGED','RESOLUTION_BINDING_CONFLICT','BUSINESS_RESERVATION_RETIRED'])codes.set(code,409)
codes.set('RESOLUTION_NOT_CONFIGURED',503);codes.set('RESOLUTION_SOURCE_UNAVAILABLE',503)
const publicCode=err=>codes.has(err?.code)?err.code:'REVIEW_FAILED'

export function makePetraPlanReviewHandler({enabled,authenticate,downloadObject,inspect,ledger,business,origin,requireOrigin=false,technicalOnly=false}) {
  return async function POST(req) {
    if(!enabled())return fail(503,'LOCAL_REVIEW_DISABLED')
    if(!business&&!technicalOnly)return fail(503,'BUSINESS_STORE_NOT_CONFIGURED')
    if(requireOrigin&&!origin)return fail(503,'ORIGIN_STORE_NOT_CONFIGURED')
    try {
      const {user,client,error}=await authenticate(req)
      if(error||!id(user?.id))return fail(401,'AUTH_REQUIRED')
      let body
      try {body=await readRequest(req)}catch{return fail(400,'INVALID_REQUEST')}
      if(!validRequest(body))return fail(400,'INVALID_REQUEST')
      const args={clientId:body.clientId,caseId:body.caseId,documentId:body.documentId}
      const io={client,actor:user.id,args,downloadObject}
      const originScope={actorId:user.id,...args}
      // Scope ownership before opening the local ledger; no arbitrary claim creates a journal.
      if(!await scopedDocument(client,user.id,args))return fail(404,'DOCUMENT_NOT_IN_SCOPE')
      const resolutionAction=['resolution_plan','resolution_confirm'].includes(body.action)
      const run=async businessSession=>{
        if(body.action==='resolution_status'){
          if(typeof businessSession?.resolutionStatus!=='function')raise('RESOLUTION_NOT_CONFIGURED')
          return reply(200,{success:true,...args,...businessSession.resolutionStatus(args)})
        }
        if(resolutionAction&&!businessSession?.planResolution)raise('RESOLUTION_NOT_CONFIGURED')
        businessSession?.ensureActiveDocument?.(args.documentId)
        const source=businessSession?.replacementSource?.(args.documentId)
        if(source){
          // Revalidate the retained source in its own document stream while
          // holding the common business lock. No historical packet is exposed
          // to the caller, no source event is appended.
          const r=source.reservation,sourceArgs={clientId:args.clientId,caseId:r.caseId,documentId:r.documentId}
          try{
            if(!await scopedDocument(client,user.id,sourceArgs))raise('RESOLUTION_SOURCE_UNAVAILABLE')
            await (await ledger()).transact({actorId:user.id,...sourceArgs},async originalTx=>{
              const {last,proof,proofEventHash}=originalTx.proofFromEvent(true)
              if(proof.proofId!==r.proofId||proofEventHash!==r.proofEventHash||last.eventHash!==source.packetEventHash||
                 last.prev!==r.approvalEventHash||last.data.approvalId!==r.approvalId||
                 !['invoiceKey','orderKey','inputSha256','xmlSha256','amount','currency'].every(k=>proof.business?.[k]===r[k]))raise('RESOLUTION_SOURCE_UNAVAILABLE')
              const evidence=await originalTx.verifyProof(proof)
              await originalTx.readPackage({proof,approvalId:r.approvalId,packetId:source.packetId,packetSha256:source.packetSha256,original:evidence.original})
            })
          }catch{raise('RESOLUTION_SOURCE_UNAVAILABLE')}
        }
        return (await ledger()).transact({actorId:user.id,...args},async tx=>{
        if(body.action==='status') {
          // Authenticated resume: no client-supplied proof identifiers and no state change.
          // Restore only the current, scoped, verified proof. A prior approval is not
          // authority to execute; all action endpoints still perform their own fresh checks.
          const head=tx.current()
          const prepared=head?.type==='HANDOFF_PREPARED'
          const {last,proof,proofEventHash}=tx.proofFromEvent(prepared)
          const {document,bytes}=await retrieve(io)
          if(document.file_url!==proof.document.fileUrl||document.file_name!==proof.document.fileName||document.assignment_revision!==proof.document.assignmentRevision)raise('SCOPE_CHANGED')
          if(sha256(bytes)!==proof.review.inputSha256)raise('ORIGINAL_CHANGED')
          await tx.verifyProof(proof)
          if(prepared) {
            businessSession?.assertReservation({summary:proof.business,proofId:proof.proofId,caseId:args.caseId,documentId:args.documentId,approvalId:last.data.approvalId,proofEventHash,approvalEventHash:last.prev})
            await tx.readPackage({proof,approvalId:last.data.approvalId,packetId:last.data.packetId,packetSha256:last.data.packetSha256,original:bytes})
          }
          const approved=last.type==='APPROVED'||prepared
          const ready=proof.review.status==='READY_FOR_REVIEW'&&(!business||proof.business?.status==='MATCHED')&&(!origin||proof.origin?.status==='MATCHED')
          return reply(200,{success:true,...args,proofId:proof.proofId,proofEventHash,review:proof.review,
            ...(proof.business?{business:proof.business}:{}),...(proof.origin?{origin:proof.origin}:{}),
            effectiveStatus:ready?'READY_FOR_REVIEW':'BLOCKED',approvalGranted:approved,
            ...(approved?{approvalId:last.data.approvalId}:{}),
            ...(prepared?{localHandoffPrepared:true,packetId:last.data.packetId,packetSha256:last.data.packetSha256}:{}),
            auditPersisted:true,historicalSnapshot:true})
        }
        if(body.action==='check') {
          const started=await tx.begin()
          const proofId=started.data.proofId
          try {
            const {document,bytes}=await retrieve(io)
            const result=await inspect(bytes)
            const reread=await retrieve(io)
            if(reread.document.file_url!==document.file_url||reread.document.file_name!==document.file_name||reread.document.assignment_revision!==document.assignment_revision)raise('SCOPE_CHANGED')
            if(sha256(reread.bytes)!==sha256(bytes))raise('ORIGINAL_CHANGED')
            const businessResult=businessSession?await businessSession.assess({client,proofId,reportBytes:result.evidence?.reportBytes,technicalStatus:result.status,inputSha256:result.inputSha256,reportSha256:result.reportSha256,documentContext:documentContext(args,document)}):null
            const originResult=origin?await origin().assess({scope:originScope,original:bytes,business:businessResult}):null
            const entry=await tx.saveProof({proofId,document,original:bytes,result,business:businessResult,origin:originResult})
            return reply(200,{success:true,...args,proofId,proofEventHash:entry.eventHash,review:entry.data.review,...(entry.data.business?{business:entry.data.business,effectiveStatus:entry.data.business.status==='MATCHED'&&entry.data.review.status==='READY_FOR_REVIEW'&&(!origin||entry.data.origin?.status==='MATCHED')?'READY_FOR_REVIEW':'BLOCKED'}:{}),
              ...(entry.data.origin?{origin:entry.data.origin}:{}),...(entry.data.archive?{archive:entry.data.archive}:{}),auditPersisted:true,requiresApproval:true,approvalGranted:false})
          } catch(e) {
            // A failed new run supersedes every older approval, even with no fresh proof.
            if(!e?.code?.startsWith('ANCHOR_')&&!e?.code?.startsWith('RECOVERY_'))await tx.checkFailed(proofId,publicCode(e))
            throw e
          }
        }
        const {last,proof,proofEventHash}=tx.proofFromEvent(body.action==='package'||resolutionAction)
        verifyReference(body,proof,proofEventHash)
        let current
        try {
          current=await retrieve(io)
          if(current.document.file_url!==proof.document.fileUrl||current.document.file_name!==proof.document.fileName||current.document.assignment_revision!==proof.document.assignmentRevision)raise('SCOPE_CHANGED')
          if(sha256(current.bytes)!==proof.review.inputSha256)raise('ORIGINAL_CHANGED')
        } catch(e) {
          if(invalidationCodes.has(e?.code))await tx.invalidate(e.code)
          throw e
        }
        let evidence
        try { evidence=await tx.verifyProof(proof) }
        catch(e) { if(['PROOF_TAMPERED','BUSINESS_PROOF_REQUIRED','ORIGIN_PROOF_REQUIRED'].includes(e?.code)||e?.code?.startsWith('ARCHIVE_'))await tx.invalidate(e.code);throw e }
        if(resolutionAction){
          // Historical proof and exact packet are authenticated before any
          // decision. We intentionally do not require the old reference to
          // remain current: an authorized revision may be the reason to retire it.
          if(proof.business?.status!=='MATCHED'||proof.origin?.status!=='MATCHED')raise('RESOLUTION_INVALID')
          await tx.readPackage({proof,approvalId:body.approvalId,packetId:body.packetId,packetSha256:body.packetSha256,original:current.bytes})
          const facts=JSON.parse(Buffer.from(evidence.businessEvidence).toString('utf8'))
          let target=null
          if(body.mode==='replace'){
            const targetArgs={clientId:args.clientId,caseId:body.replacement.caseId,documentId:body.replacement.documentId}
            const candidate=await retrieve({...io,args:targetArgs})
            target={caseId:targetArgs.caseId,documentId:targetArgs.documentId,inputSha256:sha256(candidate.bytes),bindingSha256:bindingHash(candidate.document)}
          }
          const input={reservation:{summary:proof.business,proofId:proof.proofId,caseId:args.caseId,documentId:args.documentId,
             approvalId:body.approvalId,proofEventHash,approvalEventHash:last.prev},
            packageId:body.packetId,packetSha256:body.packetSha256,packetEventHash:last.eventHash,
            sourceSupplierId:facts.supplier?.id,sourceNumber:facts.claims?.number,mode:body.mode,reason:body.reason,target}
          const resolution=body.action==='resolution_plan'?businessSession.planResolution(input):await businessSession.confirmResolution(input,body.planSha256)
          return reply(200,{success:true,...args,...resolution,internalReviewOnly:true,externalCancellationExecuted:false,requiresReplacementReview:body.mode==='replace'})
        }
        if(businessSession&&body.action!=='view') {
          if(!proof.business) {await tx.invalidate('BUSINESS_PROOF_REQUIRED');raise('BUSINESS_PROOF_REQUIRED')}
          if(proof.business.status!=='MATCHED')raise('BUSINESS_BLOCKED')
          const now=await businessSession.assess({client,proofId:proof.proofId,reportBytes:evidence.reportBytes,
            technicalStatus:proof.review.status,inputSha256:proof.review.inputSha256,reportSha256:proof.review.reportSha256,documentContext:documentContext(args,current.document)})
          if(now.summary.status!=='MATCHED'||JSON.stringify(now.summary)!==JSON.stringify(proof.business)) {
            await tx.invalidate('BUSINESS_CONTEXT_CHANGED');raise('BUSINESS_CONTEXT_CHANGED')
          }
          if(body.action==='package')businessSession.assertReservation({summary:proof.business,proofId:proof.proofId,caseId:args.caseId,documentId:args.documentId,approvalId:body.approvalId,proofEventHash,approvalEventHash:last.prev})
        }else if(!businessSession&&proof.business)raise('BUSINESS_PROOF_REQUIRED')
        if(body.action!=='view'&&(origin||requireOrigin||proof.origin)){
          if(!origin||!proof.origin){await tx.invalidate('ORIGIN_PROOF_REQUIRED');raise('ORIGIN_PROOF_REQUIRED')}
          if(proof.origin.status!=='MATCHED')raise('ORIGIN_BLOCKED')
          let now
          try{now=await origin().assess({scope:originScope,original:current.bytes,business:{summary:proof.business,evidence:evidence.businessEvidence}})}
          catch{await tx.invalidate('ORIGIN_CONTEXT_CHANGED');raise('ORIGIN_CONTEXT_CHANGED')}
          if(now.summary.status!=='MATCHED'||JSON.stringify(now.summary)!==JSON.stringify(proof.origin)){
            await tx.invalidate('ORIGIN_CONTEXT_CHANGED');raise('ORIGIN_CONTEXT_CHANGED')
          }
        }
        if(body.action==='package') {
          // Local download of the bound packet only; no external connector or booking.
          let raw
          try { raw=await tx.readPackage({proof,approvalId:body.approvalId,packetId:body.packetId,packetSha256:body.packetSha256,original:current.bytes}) }
          catch(e) { if(['PACKAGE_TAMPERED','PROOF_TAMPERED','ORIGINAL_CHANGED'].includes(e?.code)||e?.code?.startsWith('ARCHIVE_'))await tx.invalidate(e.code);throw e }
          return reply(200,{success:true,...args,proofId:proof.proofId,packetId:body.packetId,packetSha256:sha256(raw),
            packetText:raw.toString('utf8'),...(last.data.archive?{archive:last.data.archive}:{}),localHandoffPrepared:true,auditPersisted:true})
        }
        if(body.action==='view') {
          // Explicit authenticated read of the exact archived JSON; no cache, never a public link.
          // Raw KoSIT report and original bytes remain in owner-only local evidence storage.
          return reply(200,{success:true,...args,proofId:proof.proofId,proofEventHash,review:proof.review,
            reportText:evidence.reportBytes?.toString('utf8')??null,...(proof.business?{business:proof.business,effectiveStatus:proof.business.status==='MATCHED'&&proof.review.status==='READY_FOR_REVIEW'&&(!origin||proof.origin?.status==='MATCHED')?'READY_FOR_REVIEW':'BLOCKED'}:{}),
            ...(proof.origin?{origin:proof.origin}:{}),...(proof.archive?{archive:proof.archive}:{}),approvalGranted:last.type==='APPROVED',approvalId:last.type==='APPROVED'?last.data.approvalId:null,
            auditPersisted:true})
        }
        if(body.action==='approve') {
          if(last.type!=='CHECK_RECORDED')raise('STALE_PROOF')
          const event=await tx.approve({proof,visualConfirmed:body.visualConfirmed,businessConfirmed:body.businessConfirmed})
          return reply(200,{success:true,...args,proofId:proof.proofId,proofEventHash,approvalId:event.data.approvalId,
            approvalEventHash:event.eventHash,approvedBy:user.id,approvalGranted:true,auditPersisted:true})
        }
        if(last.type!=='APPROVED'||last.data.approvalId!==body.approvalId)raise('APPROVAL_REQUIRED')
        if(businessSession)await businessSession.reserve({summary:proof.business,proofId:proof.proofId,caseId:args.caseId,documentId:args.documentId,approvalId:body.approvalId,proofEventHash,approvalEventHash:last.eventHash})
        const prepared=await tx.prepare({proof,approvalId:body.approvalId,original:current.bytes})
        return reply(200,{success:true,...args,proofId:proof.proofId,proofEventHash,approvalId:body.approvalId,
          localHandoffPrepared:true,packetId:prepared.packetId,packetSha256:prepared.packetSha256,...(prepared.archive?{archive:prepared.archive}:{}),
          auditEventHash:prepared.event.eventHash,auditPersisted:true})
      }, {create:body.action==='check'})
      }
      return business?await business().transact({actorId:user.id,clientId:args.clientId},run):await run(null)
    }catch(e){const code=publicCode(e);return fail(codes.get(code)??503,code)}
  }
}
