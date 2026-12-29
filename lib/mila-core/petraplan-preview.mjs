import { MAX_INPUT_BYTES, sha256 } from './petraplan-local-runner.mjs'

const id = value => typeof value === 'string' && /^[a-zA-Z0-9_-]{1,128}$/.test(value)
const noStore = { 'Cache-Control': 'no-store, max-age=0' }
const error = (status, code) => Response.json({
  success: false, code, releaseAllowed: false, handoffReady: false,
}, { status, headers: noStore })
const isHash = value => typeof value === 'string' && /^[a-f0-9]{64}$/.test(value)

export { isLocalPreviewEnabled } from './petraplan-flags.mjs'

export async function readRequest(req) {
  const reader = req.body?.getReader()
  if (!reader) throw Error('EMPTY_REQUEST')
  const chunks = []
  let length = 0
  try {
    while (true) {
      const { done, value } = await reader.read()
      if (done) break
      length += value.byteLength
      if (length > 4096) { await reader.cancel(); throw Error('REQUEST_TOO_LARGE') }
      chunks.push(Buffer.from(value))
    }
    return JSON.parse(Buffer.concat(chunks).toString('utf8'))
  } finally { reader.releaseLock() }
}

async function row(client, table, columns, filters) {
  let query = client.from(table).select(columns)
  for (const [key, value] of Object.entries(filters)) query = query.eq(key, value)
  const { data, error: dbError } = await query.maybeSingle()
  if (dbError) throw Error('SCOPE_LOOKUP_FAILED')
  return data ?? null
}

export async function scopedDocument(client, actor, args) {
  const { clientId, caseId, documentId } = args
  const owner = { user_id: actor }
  const customer = await row(client, 'clients', 'id,user_id', { ...owner, id: clientId })
  if (!customer || customer.id !== clientId || customer.user_id !== actor) return null
  const scope = { ...owner, client_id: clientId }
  const currentCase = await row(client, 'mila_intake_cases', 'id,user_id,client_id', { ...scope, id: caseId })
  if (!currentCase || currentCase.id !== caseId || currentCase.user_id !== actor || currentCase.client_id !== clientId) return null
  const doc = await row(client, 'documents', 'id,user_id,client_id,case_id,file_url,file_name,assignment_revision', { ...scope, case_id: caseId, id: documentId })
  if (!doc || doc.id !== documentId || doc.user_id !== actor || doc.client_id !== clientId || doc.case_id !== caseId) return null
  const parts = typeof doc.file_url === 'string' ? doc.file_url.split('/') : []
  // Only the verified existing client-portal storage layout is admitted.
  // Never fetch a URL or accept a path from the request.
  if (parts.length !== 3 || parts[0] !== actor || parts[1] !== clientId ||
      !/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}-[a-zA-Z0-9._-]{1,120}$/i.test(parts[2])) return null
  return { ...doc }
}

// No database write, no case status change, no booking/export, no automatic approval.
export function makePetraPlanPreviewHandler({ enabled, authenticate, downloadObject, inspect }) {
  let active = false
  return async function POST(req) {
    if (!enabled()) return error(503, 'LOCAL_PREVIEW_DISABLED')
    try {
      const { user, client, error: authError } = await authenticate(req)
      if (authError || !id(user?.id)) return error(401, 'AUTH_REQUIRED')
      let args
      try { args = await readRequest(req) } catch { return error(400, 'INVALID_REQUEST') }
      if (!args || typeof args !== 'object' || Array.isArray(args) ||
          Object.keys(args).length !== 3 ||
          !['clientId','caseId','documentId'].every(k => Object.hasOwn(args,k) && id(args[k])))
        return error(400, 'INVALID_SCOPE')

      if (active) return error(429, 'PREVIEW_BUSY')
      active = true
      try {
        const document = await scopedDocument(client, user.id, args)
        if (!document) return error(404, 'DOCUMENT_NOT_IN_SCOPE')
        if (typeof document.assignment_revision !== 'string' || !/^[1-9][0-9]{0,18}$/.test(document.assignment_revision)) return error(409, 'ASSIGNMENT_REVISION_REQUIRED')
        if (typeof document.file_name !== 'string' || !/\.(?:pdf|xml)$/i.test(document.file_name))
          return error(415, 'UNSUPPORTED_FILE_TYPE')
        const initialRevision = document.assignment_revision
        const events = [{ type: 'SCOPE_CHECKED', at: new Date().toISOString() }]
        const blob = await downloadObject(document.file_url)
        if (!blob) return error(404, 'FILE_NOT_FOUND')
        if (!(blob instanceof Blob) || blob.size < 1 || blob.size > MAX_INPUT_BYTES)
          return error(413, 'INVALID_FILE_SIZE')
        const bytes = Buffer.from(await blob.arrayBuffer())
        if (bytes.length < 1 || bytes.length > MAX_INPUT_BYTES) return error(413, 'INVALID_FILE_SIZE')
        const hash = sha256(bytes)
        const pdf = bytes.subarray(0,5).toString() === '%PDF-'
        if (pdf !== /\.pdf$/i.test(document.file_name)) return error(415, 'FILE_KIND_MISMATCH')
        events.push({ type: 'ORIGINAL_HASHED', at: new Date().toISOString() })

        const result = await inspect(bytes)
        if (!['BLOCKED','READY_FOR_REVIEW'].includes(result?.status) ||
            result.releaseAllowed !== false || result.requiresApproval !== true ||
            result.inputSha256 !== hash ||
            !Array.isArray(result.blockerCodes) ||
            !result.blockerCodes.every(x => typeof x === 'string' && /^[A-Z][A-Z0-9_-]{1,100}$/.test(x)) ||
            (result.status === 'BLOCKED') !== (result.blockerCodes.length > 0) ||
            (result.status === 'READY_FOR_REVIEW' && (!isHash(result.reportSha256) ||
              !isHash(result.kositReportSha256) || result.resourceVerification !== true ||
              result.technicalAccepted !== true || (pdf && result.manualVisualConfirmationRequired !== true))))
          return error(502, 'INVALID_ENGINE_RESULT')

        // Refuse to return a result for a case/document reassigned during the check.
        const current = await scopedDocument(client, user.id, args)
        if (!current || current.file_url !== document.file_url || current.file_name !== document.file_name || current.assignment_revision !== initialRevision)
          return error(409, 'SCOPE_CHANGED')
        // Same path is not a content version. Re-read bounded bytes before
        // returning any preview, then recheck the document assignment again.
        const reread = await downloadObject(current.file_url)
        if (!(reread instanceof Blob) || reread.size !== bytes.length || sha256(Buffer.from(await reread.arrayBuffer())) !== hash)
          return error(409, 'ORIGINAL_CHANGED')
        const final = await scopedDocument(client, user.id, args)
        if (!final || final.file_url !== document.file_url || final.file_name !== document.file_name || final.assignment_revision !== initialRevision)
          return error(409, 'SCOPE_CHANGED')
        events.push({ type: 'ORIGINAL_RECHECKED', at: new Date().toISOString() })
        events.push({ type: 'SCOPE_RECHECKED', at: new Date().toISOString() })
        events.push({ type: result.status, at: new Date().toISOString() })
        events.push({ type: 'HUMAN_REVIEW_REQUIRED', at: new Date().toISOString() })
        return Response.json({
          success: true, preview: true, ...args, assignmentRevision: initialRevision,
          data: {
            status: result.status, blockerCodes: result.blockerCodes,
            inputSha256: hash, reportSha256: isHash(result.reportSha256) ? result.reportSha256 : null,
            kositReportSha256: isHash(result.kositReportSha256) ? result.kositReportSha256 : null,
            resourceVerification: result.resourceVerification === true,
            technicalAccepted: result.technicalAccepted === true,
            manualVisualConfirmationRequired: pdf,
            requiresApproval: true, releaseAllowed: false,
          },
          audit: { persisted: false, actorId: user.id, events },
          handoffReady: false, execution: 'not_executed',
        }, { headers: noStore })
      } finally { active = false }
    } catch { return error(503, 'PREVIEW_FAILED') }
  }
}
