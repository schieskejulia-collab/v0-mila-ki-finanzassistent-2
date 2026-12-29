import { createHash } from 'node:crypto'
const id = v => typeof v === 'string' && /^[a-zA-Z0-9_-]{1,128}$/.test(v)
const hash = v => typeof v === 'string' && /^[a-f0-9]{64}$/.test(v)
const fields = ['actorId','clientId','caseId','documentId']
const scopeOf = v => {
  if (!v || !fields.every(k => id(v[k]))) throw Error('INVALID_SCOPE')
  return Object.freeze(Object.fromEntries(fields.map(k => [k,v[k]])))
}
const same = (a,b) => fields.every(k => a?.[k] === b[k])
export function createBridgeConnectorRegistry({ authorize }) {
  if (typeof authorize !== 'function') throw Error('AUTHORIZER_REQUIRED')
  const adapters = new Map()
  return Object.freeze({
    register(adapter) {
      if (!id(adapter?.id) || typeof adapter.read !== 'function' || adapter.mode !== 'read-only' || adapters.has(adapter.id)) throw Error('INVALID_CONNECTOR')
      adapters.set(adapter.id, adapter.read.bind(adapter))
    },
    async connect(connectorId, requestedScope) {
      const scope = scopeOf(requestedScope)
      const read = adapters.get(connectorId)
      if (!read) throw Error('UNKNOWN_CONNECTOR')
      const before = await authorize(scope)
      if (!same(before,scope) || !Number.isSafeInteger(before.revision) || before.revision < 0) throw Error('SCOPE_DENIED')
      const revision = before.revision
      const result = await read(scope,revision)
      if (!same(result?.scope,scope) || !hash(result?.sourceSha256) || !['BLOCKED','READY_FOR_REVIEW'].includes(result.status) || !Array.isArray(result.blockerCodes) || !result.blockerCodes.every(x => typeof x === 'string' && /^[A-Z][A-Z0-9_-]{1,100}$/.test(x)) || (result.status === 'BLOCKED') !== (result.blockerCodes.length > 0) || result.releaseAllowed !== false || result.requiresApproval !== true) throw Error('INVALID_CONNECTOR_RESULT')
      let previewEvidence
      if(connectorId==='petraplan'){
        const e=result.previewEvidence
        if(!e||e.assignmentRevision!==String(revision)||e.auditPersisted!==false||
           !(e.reportSha256===null||hash(e.reportSha256))||!(e.kositReportSha256===null||hash(e.kositReportSha256))||
           typeof e.resourceVerification!=='boolean'||typeof e.technicalAccepted!=='boolean'||typeof e.manualVisualConfirmationRequired!=='boolean'||
           (result.status==='READY_FOR_REVIEW'&&(!hash(e.reportSha256)||!hash(e.kositReportSha256)||!e.resourceVerification||!e.technicalAccepted)))throw Error('INVALID_PREVIEW_EVIDENCE')
        previewEvidence={assignmentRevision:e.assignmentRevision,reportSha256:e.reportSha256,kositReportSha256:e.kositReportSha256,
          resourceVerification:e.resourceVerification,technicalAccepted:e.technicalAccepted,manualVisualConfirmationRequired:e.manualVisualConfirmationRequired,auditPersisted:false}
      }
      const payload = { schemaVersion: 1, connectorId, scope, revision, sourceSha256: result.sourceSha256, status: result.status, blockerCodes: [...result.blockerCodes], ...(previewEvidence?{previewEvidence}:{}), requiresApproval: true, releaseAllowed: false, execution: 'not_executed' }
      const after = await authorize(scope)
      if (!same(after,scope) || after.revision !== revision) throw Error('SCOPE_CHANGED')
      return { ...payload, envelopeSha256: createHash('sha256').update(JSON.stringify(payload)).digest('hex') }
    }
  })
}
// Trusted, in-process preview handler; request factory must bind authenticated actor.
export function createPetraPlanConnector({ preview, requestForScope }) {
  return { id: 'petraplan', mode: 'read-only', async read(scope,revision) {
    const response = await preview(await requestForScope(scope))
    if (!response.ok) throw Error('PREVIEW_REJECTED')
    const body = await response.json()
    if (body.success !== true || body.preview !== true || body.handoffReady !== false || body.execution !== 'not_executed' || body.audit?.persisted !== false) throw Error('INVALID_PREVIEW')
    if (!Number.isSafeInteger(revision)||revision<1||body.assignmentRevision!==String(revision))throw Error('PREVIEW_REVISION_MISMATCH')
    if (body.data?.status==='READY_FOR_REVIEW'&&(!hash(body.data.reportSha256)||!hash(body.data.kositReportSha256)||body.data.resourceVerification!==true||body.data.technicalAccepted!==true))throw Error('PREVIEW_EVIDENCE_MISSING')
    return { scope: { actorId: body.audit?.actorId, clientId: body.clientId, caseId: body.caseId, documentId: body.documentId }, sourceSha256: body.data?.inputSha256, status: body.data?.status, blockerCodes: body.data?.blockerCodes, requiresApproval: body.data?.requiresApproval, releaseAllowed: body.data?.releaseAllowed,
      previewEvidence:{assignmentRevision:body.assignmentRevision,reportSha256:body.data?.reportSha256??null,kositReportSha256:body.data?.kositReportSha256??null,
      resourceVerification:body.data?.resourceVerification,technicalAccepted:body.data?.technicalAccepted,manualVisualConfirmationRequired:body.data?.manualVisualConfirmationRequired,auditPersisted:false} }
  } }
}
