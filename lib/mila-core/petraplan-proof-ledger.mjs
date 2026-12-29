import {PENDING_NAME,acquireRecoverableLock,stageRecoverable,recoverAnchoredStore,syncRecoveryDir} from './petraplan-recovery.mjs'
import {tenantKey} from './petraplan-tenant-keys.mjs'
import { createHmac, randomUUID, timingSafeEqual, randomBytes, createCipheriv, createDecipheriv, hkdfSync } from 'node:crypto'
import { constants as C } from 'node:fs'
import { open, mkdir, lstat, realpath, rename, unlink, readdir } from 'node:fs/promises'
import { isAbsolute, resolve, join, relative, sep } from 'node:path'
import { sha256, MAX_INPUT_BYTES, validateReport } from './petraplan-local-runner.mjs'
import { CONTROL_POLICY } from './petraplan-control.mjs'
import { ORIGIN_POLICY } from './petraplan-origin.mjs'
import { BUSINESS_POLICY } from './petraplan-business-policy.mjs'

const MAX_REPORT = 32 * 1024 * 1024
const MAX_BUSINESS = 2 * 1024 * 1024
const MAX_ORIGIN = 2 * 1024 * 1024
const MAX_JOURNAL = 4 * 1024 * 1024
const MAX_EVENTS = 2000
const hashRx = /^[a-f0-9]{64}$/
const scopeRx = /^[A-Za-z0-9_-]{1,128}$/
const uuidRx = /^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/
export const ledgerError = code => Object.assign(new Error(code), { code })
const fail = code => { throw ledgerError(code) }
const digest = value => sha256(Buffer.from(JSON.stringify(value)))
const scopeKeys = ['actorId','clientId','caseId','documentId']
const isHash = h => typeof h === 'string' && hashRx.test(h)
const validUuid = u => typeof u === 'string' && uuidRx.test(u)
const isBytes = (b, max) => b instanceof Uint8Array && b.length > 0 && b.length <= max

export function canonicalScope(scope) {
  if (!scope || Object.keys(scope).length !== 4 || !scopeKeys.every(k=>Object.hasOwn(scope,k)&&scopeRx.test(scope[k])&&typeof scope[k]==='string')) fail('INVALID_SCOPE')
  return Object.fromEntries(scopeKeys.map(k=>[k,scope[k]]))
}
export const proofScopeHash=scope=>digest(canonicalScope(scope))
async function privateDir(path) {
  const stat = await lstat(path)
  if (!stat.isDirectory() || stat.isSymbolicLink() || (stat.mode & 0o077)!==0 || stat.uid!==process.getuid() || await realpath(path)!==path) fail('LEDGER_NOT_PRIVATE')
}
async function readFileSafe(path, maximum, optional=false) {
  let fd
  try { fd=await open(path, C.O_RDONLY | C.O_NOFOLLOW | C.O_NONBLOCK) }
  catch(e) { if(optional && e.code==='ENOENT') return null; throw e }
  try {
    const s=await fd.stat()
    if(!s.isFile()||s.nlink!==1||(s.mode&0o077)!==0||s.uid!==process.getuid()||s.size<1||s.size>maximum) fail('LEDGER_FILE_INVALID')
    const buf=await fd.readFile()
    if(!isBytes(buf,maximum)) fail('LEDGER_FILE_INVALID')
    return buf
  } finally { await fd.close() }
}
async function writeNew(path,bytes) {
  const fd=await open(path,C.O_WRONLY|C.O_CREAT|C.O_EXCL|C.O_NOFOLLOW,0o600)
  try { await fd.writeFile(bytes); await fd.sync() } finally { await fd.close() }
}
async function syncDir(path) {
  const fd=await open(path,C.O_RDONLY|C.O_DIRECTORY|C.O_NOFOLLOW)
  try { await fd.sync() } finally { await fd.close() }
}
function normalizeEvidence(result, original) {
  if (!isBytes(original,MAX_INPUT_BYTES)) fail('INVALID_FILE')
  const h=sha256(original)
  if(result?.inputSha256!==h || result.releaseAllowed!==false || result.requiresApproval!==true ||
      !['BLOCKED','READY_FOR_REVIEW'].includes(result.status) || !Array.isArray(result.blockerCodes) ||
      !result.blockerCodes.every(b=>typeof b==='string'&&/^[A-Z][A-Z0-9_-]{1,100}$/.test(b)) ||
      (result.status==='BLOCKED')!==(result.blockerCodes.length>0)) fail('INVALID_ENGINE_RESULT')
  const pdf=Buffer.from(original).subarray(0,5).toString()==='%PDF-'
  const e=result.evidence
  if(!e) {
    if(result.status!=='BLOCKED'||result.reportSha256!==null||result.kositReportSha256!==null) fail('PROOF_MISSING')
    return { status:'BLOCKED', inputSha256:h, reportSha256:null, kositReportSha256:null, exitCode:null,
      blockerCodes:result.blockerCodes, pdf, resourceVerification:false, technicalAccepted:false }
  }
  if(!isBytes(e.reportBytes,MAX_REPORT)|| (e.kositBytes!==null&&!isBytes(e.kositBytes,MAX_REPORT))) fail('PROOF_MISSING')
  const rawHash=sha256(e.reportBytes), kositHash=e.kositBytes===null?null:sha256(e.kositBytes)
  if(rawHash!==result.reportSha256||kositHash!==result.kositReportSha256) fail('PROOF_HASH_MISMATCH')
  const report=JSON.parse(Buffer.from(e.reportBytes).toString('utf8'))
  if((report.technicalEvidence?.reportSha256??null)!==kositHash) fail('PROOF_HASH_MISMATCH')
  const validated=validateReport({report,hash:h,exitCode:e.exitCode,pdf,kositHash})
  if(validated.status!==result.status||JSON.stringify(validated.blockerCodes)!==JSON.stringify(result.blockerCodes)) fail('PROOF_CONTRACT')
  return { status:validated.status,inputSha256:h,reportSha256:rawHash,kositReportSha256:kositHash,exitCode:e.exitCode,
    blockerCodes:validated.blockerCodes,pdf,resourceVerification:validated.resourceVerification,technicalAccepted:validated.technicalAccepted,
    ...(validated.pdfaReportSha256 ? {pdfaReportSha256:validated.pdfaReportSha256} : {}) }
}

function verifyBusiness(business, review, required) {
  if(!business) { if(required)fail('BUSINESS_PROOF_REQUIRED');return null }
  const {summary,evidence}=business
  if(!summary||summary.policy!==BUSINESS_POLICY||!['MATCHED','BLOCKED'].includes(summary.status)||
      !Array.isArray(summary.codes)||!summary.codes.every(c=>typeof c==='string'&&/^[A-Z_]{1,100}$/.test(c))||
      (summary.status==='MATCHED')!==(summary.codes.length===0)||summary.inputSha256!==review.inputSha256||
      summary.reportSha256!==review.reportSha256||!isHash(summary.referenceSha256)||!isBytes(evidence,MAX_BUSINESS)||
      sha256(evidence)!==summary.evidenceSha256)fail('BUSINESS_PROOF_INVALID')
  const facts=JSON.parse(Buffer.from(evidence).toString('utf8'))
  if(facts.policy!==BUSINESS_POLICY||facts.inputSha256!==review.inputSha256||facts.reportSha256!==review.reportSha256||
      facts.referenceSha256!==summary.referenceSha256||digest(facts.codes)!==digest(summary.codes)||
      (facts.resolution?.planSha256??null)!==(summary.resolutionPlanSha256??null)||
      (summary.resolutionPlanSha256!==undefined&&!isHash(summary.resolutionPlanSha256)))fail('BUSINESS_PROOF_INVALID')
  if(summary.status==='MATCHED'&&(review.status!=='READY_FOR_REVIEW'||!['invoiceKey','orderKey','xmlSha256'].every(k=>isHash(summary[k]))))fail('BUSINESS_PROOF_INVALID')
  return summary
}
function verifyOrigin(origin,review,business,scope,required) {
  if(!origin){if(required)fail('ORIGIN_PROOF_REQUIRED');return null}
  const {summary,evidence}=origin
  if(!summary||![ORIGIN_POLICY,CONTROL_POLICY].includes(summary.policy)||!['MATCHED','BLOCKED'].includes(summary.status)||
      !Array.isArray(summary.codes)||!summary.codes.every(c=>/^ORIGIN_[A-Z_]+$/.test(c))||
      (summary.status==='MATCHED')!==(summary.codes.length===0)||summary.inputSha256!==review.inputSha256||
      digest(summary.scope)!==digest(scope)||summary.businessEvidenceSha256!==(business?.summary?.evidenceSha256??null)||
      !isBytes(evidence,MAX_ORIGIN)||sha256(evidence)!==summary.evidenceSha256)fail('ORIGIN_PROOF_INVALID')
  const facts=JSON.parse(Buffer.from(evidence).toString('utf8'))
  let plain,pairs
  if(summary.policy===ORIGIN_POLICY){
    const {policyBase64,signatureBase64,...rest}=facts;plain=rest
    pairs=[[policyBase64,summary.policySha256],[signatureBase64,summary.signatureSha256]]
  }else{
    const {policyBase64,receiptBase64,endorsementsBase64,cmsEvidenceBase64,...rest}=facts;plain=rest
    pairs=[[policyBase64,summary.policySha256],[receiptBase64,summary.receiptSha256],[endorsementsBase64,summary.endorsementsSha256],[cmsEvidenceBase64,summary.cmsEvidenceSha256]]
  }
  if(digest({...plain,evidenceSha256:sha256(evidence)})!==digest(summary))fail('ORIGIN_PROOF_INVALID')
  for(const [b,h] of pairs){
    if(b===null){if(h!==null)fail('ORIGIN_PROOF_INVALID')}
    else if(typeof b!=='string'||!isHash(h)||sha256(Buffer.from(b,'base64'))!==h||Buffer.from(b,'base64').toString('base64')!==b)fail('ORIGIN_PROOF_INVALID')
  }
  if(summary.status==='MATCHED'){
    if(business?.summary?.status!=='MATCHED'||summary.policySha256!==summary.expectedPolicySha256||
        JSON.parse(Buffer.from(business.evidence).toString('utf8')).supplier?.id!==summary.supplierId)fail('ORIGIN_PROOF_INVALID')
    if(summary.policy===ORIGIN_POLICY){
      if(!['policySha256','signatureSha256','signerSha256'].every(k=>isHash(summary[k])))fail('ORIGIN_PROOF_INVALID')
    }else{
      if(!['policySha256','receiptSha256','endorsementsSha256','cmsEvidenceSha256'].every(k=>isHash(summary[k]))||
         summary.independentCopySha256!==review.inputSha256)fail('ORIGIN_PROOF_INVALID')
      const cms=JSON.parse(Buffer.from(facts.cmsEvidenceBase64,'base64').toString('utf8'))
      if(cms.policy!==ORIGIN_POLICY||cms.status!=='BLOCKED'||digest(cms.codes)!==digest(['ORIGIN_SIGNATURE_MISSING'])||
         cms.inputSha256!==review.inputSha256||cms.businessEvidenceSha256!==summary.businessEvidenceSha256||digest(cms.scope)!==digest(scope))fail('ORIGIN_PROOF_INVALID')
    }
  }
  return summary
}
function originAllows(proof,required){
  if(required&&!proof.origin)fail('ORIGIN_PROOF_REQUIRED')
  if(proof.origin&&proof.origin.status!=='MATCHED')fail('ORIGIN_BLOCKED')
}
function businessAllows(proof,required) {
  if((required&&!proof.business)||(proof.business&&proof.business.status!=='MATCHED'))fail('BUSINESS_BLOCKED')
}

// Entire local journal is MAC-sealed; each event is also linked by SHA-256.
// This detects unkeyed edits/reordering, but is NOT a rollback-proof or certified archive.
export function makeProofLedger({root,keyHex,requireBusiness=false,requireOrigin=false,archive,requireArchive=false,anchor,requireAnchor=false,archiveOnly=false,encryptJournal=false,allowLegacyJournal=false,tenantKeys=false,recoverable=false}={}) {
  if(process.platform!=='linux'||typeof root!=='string'||!isAbsolute(root)||resolve(root)!==root||
      typeof keyHex!=='string'||!hashRx.test(keyHex)) fail('LEDGER_NOT_CONFIGURED')
  if((requireAnchor&&!anchor)||(anchor&&(typeof anchor.read!=='function'||typeof anchor.advance!=='function')))fail('ANCHOR_NOT_CONFIGURED')
  if(recoverable&&(!anchor||!encryptJournal||!archiveOnly||!requireArchive||allowLegacyJournal))fail('RECOVERY_NOT_CONFIGURED')
  if((requireArchive||archiveOnly)&&!archive)fail('ARCHIVE_STORE_NOT_CONFIGURED')
  const rel=relative(process.cwd(),root)
  if(rel===''||(!rel.startsWith('..'+sep)&&rel!=='..'&&!isAbsolute(rel))) fail('LEDGER_OUTSIDE_REPO_REQUIRED')
  const key=Buffer.from(keyHex,'hex')
  const mac=bytes=>createHmac('sha256',key).update('mila-petraplan-journal-v1\0').update(bytes).digest('hex')

  const encryptionKey=Buffer.from(hkdfSync('sha256',key,Buffer.alloc(0),Buffer.from('mila-journal-encryption-v2'),32))
  function journalCodec(scope){
      const scopeHash=digest(scope)
      const scopedKey=tenantKey(key,scope.clientId,'journal')
      const scopedMac=bytes=>createHmac('sha256',scopedKey).update('mila-petraplan-journal-v1\0').update(bytes).digest('hex')
      const scopedEncryption=Buffer.from(hkdfSync('sha256',scopedKey,Buffer.alloc(0),Buffer.from('mila-journal-encryption-v2'),32))
    function decode(raw){
        let state={schema:1,scope,events:[]}
        if(raw) {
          try {
            const env=JSON.parse(raw.toString('utf8'))
            if(!isHash(env.mac)||typeof env.payload!=='string') fail('LEDGER_TAMPERED')
            let payload=Buffer.from(env.payload,'base64')
            if(env.version===2||env.version===3){
              if(typeof env.iv!=='string'||!/^[a-f0-9]{24}$/.test(env.iv)||typeof env.tag!=='string'||!/^[a-f0-9]{32}$/.test(env.tag))fail('LEDGER_TAMPERED')
              const decipher=createDecipheriv('aes-256-gcm',env.version===3?scopedEncryption:encryptionKey,Buffer.from(env.iv,'hex'))
              decipher.setAAD(Buffer.from('mila-journal-v2:'+scopeHash));decipher.setAuthTag(Buffer.from(env.tag,'hex'))
              payload=Buffer.concat([decipher.update(payload),decipher.final()])
            }else if(env.version!==undefined||(encryptJournal&&!allowLegacyJournal))fail('LEDGER_TAMPERED')
            if(!timingSafeEqual(Buffer.from(env.mac,'hex'),Buffer.from((env.version===3?scopedMac:mac)(payload),'hex'))) fail('LEDGER_TAMPERED')
            state=JSON.parse(payload.toString('utf8'))
            if(state.schema!==1||JSON.stringify(state.scope)!==JSON.stringify(scope)||!Array.isArray(state.events)||state.events.length>MAX_EVENTS) fail('LEDGER_TAMPERED')
            let prev=null
            for(const [index,event] of state.events.entries()) {
              const {eventHash,...body}=event
              if(body.seq!==index+1||body.prev!==prev||digest(body)!==eventHash) fail('LEDGER_TAMPERED')
              prev=eventHash
            }
          } catch { fail('LEDGER_TAMPERED') }
        }
      return state
    }
    return {scopeHash,scopedMac,scopedEncryption,decode}
  }
  async function verifyRecoveryEvidence(scope,state){
    const last=state.events.at(-1)
    if(!last)return
    let proof=null
    if(last.type==='CHECK_RECORDED')proof=last.data
    else if(last.type==='APPROVED')proof=last.data.proof
    else if(last.type==='HANDOFF_PREPARED'){
      const approval=state.events.at(-2)
      if(approval?.type!=='APPROVED'||last.data.approvalId!==approval.data.approvalId||
         last.data.proofId!==approval.data.proof.proofId)fail('PACKAGE_TAMPERED')
      proof=approval.data.proof
      if(last.data.archive?.kind!=='packet'||last.data.archive?.archiveId!==last.data.packetId)fail('ARCHIVE_RECEIPT_INVALID')
      const files=await archive.restore({scope,receipt:last.data.archive})
      if(sha256(files['handoff.json'])!==last.data.packetSha256||
         !Buffer.from(files['approval-event.json']).equals(Buffer.from(JSON.stringify(approval)))||
         !Buffer.from(files['proof-receipt.json']).equals(Buffer.from(JSON.stringify(proof.archive))))fail('PACKAGE_TAMPERED')
    }
    if(proof){
      if(proof.archive?.kind!=='proof'||proof.archive?.archiveId!==proof.proofId)fail('ARCHIVE_RECEIPT_INVALID')
      const files=await archive.restore({scope,receipt:proof.archive})
      const review=normalizeEvidence({...proof.review,requiresApproval:true,releaseAllowed:false,
        ...(proof.review.reportSha256?{evidence:{reportBytes:files['report.json'],kositBytes:files['kosit.xml']??null,exitCode:proof.review.exitCode}}:{})},files['original.bin'])
      if(JSON.stringify(review)!==JSON.stringify(proof.review))fail('PROOF_TAMPERED')
      if(proof.business)verifyBusiness({summary:proof.business,evidence:files['business-evidence.json']},review,requireBusiness)
      else if(requireBusiness)fail('BUSINESS_PROOF_REQUIRED')
      if(proof.origin)verifyOrigin({summary:proof.origin,evidence:files['origin-evidence.json']},review,proof.business?{summary:proof.business,evidence:files['business-evidence.json']}:null,scope,requireOrigin)
      else if(requireOrigin)fail('ORIGIN_PROOF_REQUIRED')
    }
  }
  return {
    ...(recoverable?{async recover(inputScope,options={}){
      const scope=canonicalScope(inputScope),{scopeHash,decode}=journalCodec(scope)
      return recoverAnchoredStore({...options,root,dir:join(root,scopeHash),scope,scopeHash,kind:'document',
        lockName:'write.lock',currentName:'journal.json',maxBytes:MAX_JOURNAL,decode,anchor,
        verifyCandidate:state=>verifyRecoveryEvidence(scope,state)})
    }}:{}),
    async transact(inputScope, fn, { create = false } = {}) {
      const scope=canonicalScope(inputScope)
      const {scopeHash,scopedMac,scopedEncryption,decode}=journalCodec(scope)
      await privateDir(root) // provision deliberately; never create a new root implicitly
      const dir=join(root,scopeHash)
      if(create) { try { await mkdir(dir,{mode:0o700}) } catch(e) { if(e.code!=='EEXIST') throw e } }
      try { await privateDir(dir) } catch(e) { if(e.code==='ENOENT')fail('NO_CURRENT_PROOF');throw e }
      if(recoverable)await syncRecoveryDir(root) // ensure new scope directory itself is durable before CAS
      const lock=recoverable?await acquireRecoverableLock(dir,'write.lock','LEDGER_BUSY'):join(dir,'write.lock')
      if(!recoverable)try { await writeNew(lock,Buffer.from('local-review-lock\n')) } catch(e) { if(e.code==='EEXIST') fail('LEDGER_BUSY'); throw e }
      let active=true
      try {
        if(!recoverable&&(await readdir(dir)).some(n=>n===PENDING_NAME||n==='recovery.lock'||n==='maintenance.lock'))fail('RECOVERY_REQUIRED')
        const path=join(dir,'journal.json')
        const raw=await readFileSafe(path,MAX_JOURNAL,true)
        let state=decode(raw)
        if(!raw) {
          // A deleted journal with surviving evidence is suspicious: do not restart silently.
          if ((await readdir(dir)).some(name=>name!=='write.lock')) fail('LEDGER_MISSING')
        }
        const head = events => ({seq:events.length,hash:events.at(-1)?.eventHash??null})
        const sameHead = (a,b) => a!==null && typeof a==='object' && a.seq===b.seq && a.hash===b.hash
        async function verifyAnchorHead(){
          if(!active)fail('LEDGER_TRANSACTION_CLOSED')
          if(!anchor)return
          const remote=await anchor.read(scopeHash,structuredClone(state.events),scope)
          if(remote===null ? state.events.length!==0 : !sameHead(remote,head(state.events)))fail('ANCHOR_MISMATCH')
        }
        await verifyAnchorHead()
        const assertActive=()=>{if(!active)fail('LEDGER_TRANSACTION_CLOSED')}
        const current=()=>{assertActive();return structuredClone(state.events.at(-1)??null)}
        async function append(type,data) {
          assertActive()
          if(state.events.length>=MAX_EVENTS) fail('LEDGER_FULL')
          const body={seq:state.events.length+1,prev:state.events.at(-1)?.eventHash??null,type,at:new Date().toISOString(),data}
          const event={...body,eventHash:digest(body)}
          const next={...state,events:[...state.events,event]}
          const payload=Buffer.from(JSON.stringify(next))
          let record={payload:payload.toString('base64'),mac:mac(payload)}
          const scoped=tenantKeys||!!raw&&JSON.parse(raw.toString('utf8')).version===3
          if(scoped||encryptJournal || raw && JSON.parse(raw.toString('utf8')).version===2){
            const iv=randomBytes(12),cipher=createCipheriv('aes-256-gcm',scoped?scopedEncryption:encryptionKey,iv)
            cipher.setAAD(Buffer.from('mila-journal-v2:'+scopeHash))
            const ciphertext=Buffer.concat([cipher.update(payload),cipher.final()])
            record={version:scoped?3:2,iv:iv.toString('hex'),tag:cipher.getAuthTag().toString('hex'),payload:ciphertext.toString('base64'),mac:(scoped?scopedMac:mac)(payload)}
          }
          const envelope=Buffer.from(JSON.stringify(record))
          if(envelope.length>MAX_JOURNAL) fail('LEDGER_FULL')
          const temp=join(dir,recoverable?PENDING_NAME:'tmp-'+randomUUID())
          try {
            if(recoverable)await stageRecoverable(dir,envelope)
            else await writeNew(temp,envelope)
            if(anchor){
              try {
                if(await anchor.advance(scopeHash,head(state.events),head(next.events),structuredClone(event),structuredClone(state.events),scope)!==true)fail('ANCHOR_CONFLICT')
              } catch(e){active=false;throw e}
            }
            await rename(temp,path); await syncDir(dir)
          } catch(e){active=false;throw e}
          finally { if(!recoverable)await unlink(temp).catch(e=>{if(e.code!=='ENOENT')throw e}) }
          state=next
          return structuredClone(event)
        }
        const begin=async()=>append('CHECK_STARTED',{proofId:randomUUID()})
        const checkFailed=async(proofId,code)=>{
          const last=current()
          if(last?.type!=='CHECK_STARTED'||last.data.proofId!==proofId) fail('STALE_PROOF')
          return append('CHECK_FAILED',{proofId,code})
        }
        const saveProof=async({proofId,document,original,result,business,origin})=>{
          const last=current()
          if(last?.type!=='CHECK_STARTED'||last.data.proofId!==proofId||!validUuid(proofId)) fail('STALE_PROOF')
          if(typeof document?.file_url!=='string'||typeof document.file_name!=='string') fail('INVALID_SCOPE')
          const review=normalizeEvidence(result,original)
          const businessSummary=verifyBusiness(business,review,requireBusiness)
          const originSummary=verifyOrigin(origin,review,business,scope,requireOrigin)
          const proofFiles={'original.bin':original,
            ...(review.reportSha256?{'report.json':result.evidence.reportBytes}:{}),
            ...(review.kositReportSha256?{'kosit.xml':result.evidence.kositBytes}:{}),
            ...(businessSummary?{'business-evidence.json':business.evidence}:{}),
            ...(originSummary?{'origin-evidence.json':origin.evidence}:{})}
          const proofArchive=archive?await archive.seal({scope,kind:'proof',archiveId:proofId,files:proofFiles}):null
          const proofDir=join(dir,proofId)
          if(!archiveOnly){
          await mkdir(proofDir,{mode:0o700})
          await privateDir(proofDir)
          await writeNew(join(proofDir,'original.bin'),original)
          if(review.reportSha256) await writeNew(join(proofDir,'report.json'),result.evidence.reportBytes)
          if(review.kositReportSha256) await writeNew(join(proofDir,'kosit.xml'),result.evidence.kositBytes)
          if(businessSummary) await writeNew(join(proofDir,'business-evidence.json'),business.evidence)
          if(originSummary) await writeNew(join(proofDir,'origin-evidence.json'),origin.evidence)
          await syncDir(proofDir)
          await syncDir(dir)
          }
          return append('CHECK_RECORDED',{proofId,document:{fileUrl:document.file_url,fileName:document.file_name,...(document.assignment_revision?{assignmentRevision:document.assignment_revision}:{})},review,...(businessSummary?{business:businessSummary}:{}),...(originSummary?{origin:originSummary}:{}),...(proofArchive?{archive:proofArchive}:{})})
        }
        function proofFromEvent(includePrepared=false) {
          const last=current()
          if(last?.type==='HANDOFF_PREPARED') {
            if(!includePrepared) fail('HANDOFF_ALREADY_PREPARED')
            const approval=state.events.at(-2)
            if(approval?.type!=='APPROVED'||last.prev!==approval.eventHash||
                last.data.approvalId!==approval.data.approvalId||last.data.proofId!==approval.data.proof.proofId) fail('LEDGER_TAMPERED')
            return {last,proof:structuredClone(approval.data.proof),proofEventHash:approval.prev}
          }
          if(includePrepared) fail('PACKAGE_NOT_PREPARED')
          const data=last?.type==='APPROVED'?last.data.proof:last?.type==='CHECK_RECORDED'?last.data:null
          if(!data||!validUuid(data.proofId)) fail('NO_CURRENT_PROOF')
          return {last,proof:data,proofEventHash:last.type==='APPROVED'?last.prev:last.eventHash}
        }
        async function verifyProof(proof) {
          if(requireBusiness&&!proof.business)fail('BUSINESS_PROOF_REQUIRED')
          if(requireOrigin&&!proof.origin)fail('ORIGIN_PROOF_REQUIRED')
          if((requireArchive&&!proof.archive)||(proof.archive&&!archive))fail('ARCHIVE_PROOF_REQUIRED')
          try {
            const proofDir=join(dir,proof.proofId)
            if(proof.archive&&(proof.archive.kind!=='proof'||proof.archive.archiveId!==proof.proofId))fail('ARCHIVE_RECEIPT_INVALID')
            if(archiveOnly&&!proof.archive)fail('ARCHIVE_PROOF_REQUIRED')
            const restored=archiveOnly?await archive.restore({scope,receipt:proof.archive}):null
            if(!restored)await privateDir(proofDir)
            const load=async(name,max)=>{const b=restored?restored[name]:await readFileSafe(join(proofDir,name),max);if(!isBytes(b,max))fail('PROOF_TAMPERED');return b}
            const original=await load('original.bin',MAX_INPUT_BYTES)
            const review=proof.review
            const reportBytes=review.reportSha256?await load('report.json',MAX_REPORT):null
            const kositBytes=review.kositReportSha256?await load('kosit.xml',MAX_REPORT):null
            const recomputed=normalizeEvidence({
              ...review,requiresApproval:true,releaseAllowed:false,
              ...(reportBytes?{evidence:{reportBytes,kositBytes,exitCode:review.exitCode}}:{})
            },original)
            if(JSON.stringify(recomputed)!==JSON.stringify(review)) fail('PROOF_TAMPERED')
            const businessEvidence=proof.business?await load('business-evidence.json',MAX_BUSINESS):null
            if(proof.business)verifyBusiness({summary:proof.business,evidence:businessEvidence},review,requireBusiness)
            const originEvidence=proof.origin?await load('origin-evidence.json',MAX_ORIGIN):null
            if(proof.origin)verifyOrigin({summary:proof.origin,evidence:originEvidence},review,proof.business?{summary:proof.business,evidence:businessEvidence}:null,scope,requireOrigin)
            if(proof.archive&&(proof.archive.kind!=='proof'||proof.archive.archiveId!==proof.proofId))fail('ARCHIVE_RECEIPT_INVALID')
            if(proof.archive)await archive.check({scope,receipt:proof.archive,files:{'original.bin':original,
              ...(reportBytes?{'report.json':reportBytes}:{}),...(kositBytes?{'kosit.xml':kositBytes}:{}),
              ...(businessEvidence?{'business-evidence.json':businessEvidence}:{}),...(originEvidence?{'origin-evidence.json':originEvidence}:{})}})
            return {original,reportBytes,kositBytes,businessEvidence,originEvidence}
          } catch(e) { if(typeof e?.code==='string'&&e.code.startsWith('ARCHIVE_'))throw e;fail('PROOF_TAMPERED') }
        }
        async function invalidate(code) {
          const last=current()
          if(!last||!['CHECK_RECORDED','APPROVED','HANDOFF_PREPARED'].includes(last.type)) fail('NO_CURRENT_PROOF')
          return append('INVALIDATED',{proofId:last.type==='APPROVED'?last.data.proof.proofId:last.data.proofId,code})
        }
        async function approve({proof,visualConfirmed,businessConfirmed}) {
          const last=current()
          if(last?.type!=='CHECK_RECORDED'||last.data.proofId!==proof.proofId||digest(last.data)!==digest(proof)) fail('STALE_PROOF')
          if(proof.review.status!=='READY_FOR_REVIEW'||!proof.review.reportSha256||!proof.review.kositReportSha256) fail('CHECK_BLOCKED')
          businessAllows(proof,requireBusiness)
          originAllows(proof,requireOrigin)
          if(businessConfirmed!==true||visualConfirmed!==proof.review.pdf) fail('CONFIRMATION_REQUIRED')
          await verifyProof(proof)
          return append('APPROVED',{approvalId:randomUUID(),approvedBy:scope.actorId,proof,businessConfirmed,visualConfirmed})
        }
        async function prepare({proof,approvalId,original}) {
          const last=current()
          if(last?.type!=='APPROVED'||last.data.approvalId!==approvalId||digest(last.data.proof)!==digest(proof)) fail('APPROVAL_REQUIRED')
          businessAllows(proof,requireBusiness)
          originAllows(proof,requireOrigin)
          const checked=await verifyProof(proof)
          if(archive&&!proof.archive)fail('ARCHIVE_PROOF_REQUIRED')
          if(!isBytes(original,MAX_INPUT_BYTES)||sha256(original)!==sha256(checked.original)) fail('ORIGINAL_CHANGED')
          const packet={schema:1,kind:'neutral-review-package',scope,proofId:proof.proofId,approvalId,
            approvalEventHash:last.eventHash,approvedBy:last.data.approvedBy,review:proof.review,...(proof.business?{business:proof.business}:{}),...(proof.origin?{origin:proof.origin}:{}),...(proof.archive?{proofArchive:proof.archive}:{}),
            originalName:proof.document.fileName,originalBase64:Buffer.from(checked.original).toString('base64'),
            preparedAt:new Date().toISOString(),releaseAllowed:false,execution:'not_executed'}
          const raw=Buffer.from(JSON.stringify(packet))
          const packetId=randomUUID()
          const packageArchive=archive?await archive.seal({scope,kind:'packet',archiveId:packetId,files:{'handoff.json':raw,
            'approval-event.json':Buffer.from(JSON.stringify(last)),'proof-receipt.json':Buffer.from(JSON.stringify(proof.archive))}}):null
          const file=join(dir,proof.proofId,'handoff-'+packetId+'.json')
          if(!archiveOnly){await writeNew(file,raw);await syncDir(join(dir,proof.proofId))}
          const event=await append('HANDOFF_PREPARED',{packetId,proofId:proof.proofId,approvalId,packetSha256:sha256(raw),...(packageArchive?{archive:packageArchive}:{})})
          return {event,packetSha256:event.data.packetSha256,packetId,...(packageArchive?{archive:packageArchive}:{})}
        }
        async function readPackage({proof,approvalId,packetId,packetSha256,original}) {
          const {last,proof:currentProof}=proofFromEvent(true)
          if(digest(proof)!==digest(currentProof)||last.data.approvalId!==approvalId||
              last.data.packetId!==packetId||last.data.packetSha256!==packetSha256) fail('STALE_PACKAGE')
          businessAllows(proof,requireBusiness)
          originAllows(proof,requireOrigin)
          const evidence=await verifyProof(proof)
          if(!isBytes(original,MAX_INPUT_BYTES)||sha256(original)!==sha256(evidence.original)) fail('ORIGINAL_CHANGED')
          try {
            if(archiveOnly&&(!last.data.archive||last.data.archive.kind!=='packet'||last.data.archive.archiveId!==packetId))fail('ARCHIVE_RECEIPT_INVALID')
            const raw=archiveOnly?(await archive.restore({scope,receipt:last.data.archive}))['handoff.json']:await readFileSafe(join(dir,proof.proofId,'handoff-'+packetId+'.json'),2*MAX_INPUT_BYTES+65536)
            if(!isBytes(raw,2*MAX_INPUT_BYTES+65536))fail('PACKAGE_TAMPERED')
            if(sha256(raw)!==packetSha256)fail('PACKAGE_TAMPERED')
            const body=JSON.parse(raw.toString('utf8'))
            if(body.schema!==1||body.kind!=='neutral-review-package'||digest(body.scope)!==digest(scope)||
                body.proofId!==proof.proofId||body.approvalId!==approvalId||body.approvalEventHash!==last.prev||
                body.approvedBy!==scope.actorId||digest(body.review)!==digest(proof.review)||
                digest(body.business??null)!==digest(proof.business??null)||digest(body.origin??null)!==digest(proof.origin??null)||digest(body.proofArchive??null)!==digest(proof.archive??null)||
                body.releaseAllowed!==false||body.execution!=='not_executed'||
                !Buffer.from(body.originalBase64,'base64').equals(evidence.original))fail('PACKAGE_TAMPERED')
            if((requireArchive&&!last.data.archive)||(last.data.archive&&!archive))fail('ARCHIVE_PROOF_REQUIRED')
            if(last.data.archive){
              if(last.data.archive.kind!=='packet'||last.data.archive.archiveId!==packetId)fail('ARCHIVE_RECEIPT_INVALID')
              const approval=state.events.at(-2)
              await archive.check({scope,receipt:last.data.archive,files:{'handoff.json':raw,'approval-event.json':Buffer.from(JSON.stringify(approval)),
                'proof-receipt.json':Buffer.from(JSON.stringify(proof.archive))}})
            }
            return raw
          }catch(e){if(typeof e?.code==='string'&&e.code.startsWith('ARCHIVE_'))throw e;fail('PACKAGE_TAMPERED')}
        }
        const result=await fn({snapshot:()=>{assertActive();return structuredClone({scope,events:state.events})},current,begin,checkFailed,saveProof,proofFromEvent,verifyProof,invalidate,approve,prepare,readPackage})
        // Read the live anchor again before returning any successful response, even on read-only actions.
        await verifyAnchorHead()
        return result
      } finally { active=false; await unlink(lock); await syncDir(dir) }
    }
  }
}
