// Adapted from the saved Mila v0.9 preview contract: direct file input only.
// No VA identifiers, storage object lookups, writes, releases or external send.
import { MAX_INPUT_BYTES, sha256 } from './petraplan-local-runner.mjs'
const noStore = { 'Cache-Control': 'no-store, max-age=0' }
const isHash = value => typeof value === 'string' && /^[a-f0-9]{64}$/.test(value)
const code = value => typeof value === 'string' && /^[A-Z][A-Z0-9_-]{1,100}$/.test(value)
const error = (status, reason) => Response.json({
  success: false, code: reason, releaseAllowed: false,
}, { status, headers: noStore })
export function isStandaloneLocalEnabled(env, requestUrl) {
  if (env.NODE_ENV !== 'development' || env.MILA_PETRAPLAN_STANDALONE_LOCAL !== '1' ||
      env.NETLIFY || env.VERCEL || env.CONTEXT) return false
  try {
    const url = new URL(requestUrl)
    return ['localhost', '127.0.0.1', '[::1]'].includes(url.hostname) &&
      ['http:', 'https:'].includes(url.protocol)
  } catch { return false }
}
async function readFile(req, limit) {
  const size = req.headers.get('content-length')
  if (size !== null && (!/^\d+$/.test(size) || Number(size) > limit)) throw Error('SIZE')
  const reader = req.body?.getReader()
  if (!reader) throw Error('SIZE')
  const chunks = []
  let length = 0
  try {
    while (true) {
      const { done, value } = await reader.read()
      if (done) break
      length += value.byteLength
      if (length > limit) { void reader.cancel().catch(() => {}); throw Error('SIZE') }
      chunks.push(Buffer.from(value))
    }
  } finally { reader.releaseLock() }
  if (!length) throw Error('SIZE')
  return Buffer.concat(chunks, length)
}
export function safeResult(result, hash, pdf) {
  if (!result || !['BLOCKED','READY_FOR_REVIEW'].includes(result.status) ||
      result.releaseAllowed !== false || result.requiresApproval !== true || result.inputSha256 !== hash ||
      !Array.isArray(result.blockerCodes) || result.blockerCodes.length > 200 ||
      !result.blockerCodes.every(code) ||
      (result.status === 'BLOCKED') !== (result.blockerCodes.length > 0)) throw Error('RESULT_CONTRACT')
  if ((result.technicalAccepted===true && (result.resourceVerification!==true || !isHash(result.kositReportSha256))) ||
      (result.pdfaAccepted===true && (!pdf || !isHash(result.pdfaReportSha256))) ||
      (result.hybridMatched===true && (!pdf || result.manualVisualConfirmationRequired!==true))) throw Error('RESULT_CONTRACT')
  if (result.status === 'READY_FOR_REVIEW' &&
      (!isHash(result.reportSha256) || !isHash(result.kositReportSha256) ||
       result.resourceVerification !== true || result.technicalAccepted !== true ||
       (pdf && (!isHash(result.pdfaReportSha256) || result.pdfaAccepted !== true || result.hybridMatched !== true || result.manualVisualConfirmationRequired !== true)))) throw Error('RESULT_CONTRACT')
  // Only an allowlisted summary, not raw reports, private paths or invoice fields.
  return {
    status: result.status, inputSha256: hash,
    blockerCodes: [...new Set(result.blockerCodes)],
    reportSha256: isHash(result.reportSha256) ? result.reportSha256 : null,
    kositReportSha256: isHash(result.kositReportSha256) ? result.kositReportSha256 : null,
    pdfaReportSha256: isHash(result.pdfaReportSha256) ? result.pdfaReportSha256 : null,
    resourceVerification: result.resourceVerification === true,
    technicalAccepted: result.technicalAccepted === true,
    pdfaAccepted: typeof result.pdfaAccepted==='boolean' ? result.pdfaAccepted : null,
    hybridMatched: typeof result.hybridMatched==='boolean' ? result.hybridMatched : null,
    manualVisualConfirmationRequired: pdf,
    requiresApproval: true, releaseAllowed: false,
  }
}
export function makeStandaloneInvoiceHandler({ enabled, authenticate, inspect, checkContent, maxInputBytes=MAX_INPUT_BYTES, mode='local' }) {
  let active = false
  return async function POST(req) {
    if (!enabled(req)) return error(503,'LOCAL_ENGINE_DISABLED')
    try {
      const origin = req.headers.get('origin')
      if (origin && origin !== new URL(req.url).origin) return error(403,'ORIGIN_NOT_ALLOWED')
      const auth = await authenticate(req)
      if (auth?.error || typeof auth?.user?.id !== 'string' || !auth.user.id) return error(401,'AUTH_REQUIRED')
      const mime = req.headers.get('content-type')?.trim().toLowerCase()
      if (!['application/pdf','application/xml','text/xml'].includes(mime)) return error(415,'UNSUPPORTED_FORMAT')
      const expected = req.headers.get('x-mila-input-sha256')
      if (!isHash(expected)) return error(400,'INPUT_HASH_REQUIRED')
      if (active) return error(429,'ENGINE_BUSY')
      active = true
      try {
        let bytes
        try { bytes = await readFile(req,maxInputBytes) } catch { return error(413,'INVALID_FILE_SIZE') }
        const hash = sha256(bytes)
        if (hash !== expected) return error(409,'INPUT_HASH_MISMATCH')
        const pdf = mime === 'application/pdf'
        if (!checkContent(bytes, pdf ? 'application/pdf' : 'application/xml')) return error(415,'FILE_KIND_MISMATCH')
        const result = await inspect(bytes)
        let data
        try { data = safeResult(result, hash, pdf) } catch { return error(502,'INVALID_ENGINE_RESULT') }
        const current = await authenticate(req)
        if (current?.error || current?.user?.id !== auth.user.id) return error(401,'SESSION_CHANGED')
        return Response.json({ success: true, localPilot: mode==='local', remotePilot: mode==='remote', data, releaseAllowed: false,
          auditPersisted: false, execution: 'not_executed' }, { headers: noStore })
      } finally { active = false }
    } catch { return error(503,'LOCAL_ENGINE_FAILED') }
  }
}
