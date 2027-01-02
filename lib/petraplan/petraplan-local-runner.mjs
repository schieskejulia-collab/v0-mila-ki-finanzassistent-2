import { spawn } from 'node:child_process'
import { createHash } from 'node:crypto'
import { mkdtemp, writeFile, readFile, readdir, lstat, rm } from 'node:fs/promises'
import { isAbsolute, join, dirname } from 'node:path'
import { tmpdir } from 'node:os'
import { createRamWorkspace } from './petraplan-workspace.mjs'

export const MAX_INPUT_BYTES = 8 * 1024 * 1024
const MAX_REPORT_BYTES = 32 * 1024 * 1024
const VERSION = 'local-pilot-v1.2 / e9c10290 + local review'
const VERA_SHA = '442bf0d7f53f9ce30caa7b4d350ca9b0d86084b8cafe60ed4e6d67778a597c22'
const MAX_PDFA_REPORT = 4 * 1024 * 1024
export const sha256 = bytes => createHash('sha256').update(bytes).digest('hex')
const isHash = value => typeof value === 'string' && /^[a-f0-9]{64}$/.test(value)
const fail = code => { throw new Error(code) }
const blocked = (code, inputSha256 = null) => ({
  status: 'BLOCKED', releaseAllowed: false, requiresApproval: true, inputSha256,
  reportSha256: null, kositReportSha256: null, blockerCodes: [code], resourceVerification: false,
  technicalAccepted: false, pdfaAccepted:null, hybridMatched:null, manualVisualConfirmationRequired: false,
})

function blockerCode(text) {
  // Avoid returning raw invoice data, internal paths or exception messages.
  return text.match(/^(?:[A-Z][A-Z0-9_-]{1,100})(?=[:\s]|$)/)?.[0] ?? 'ENGINE_FINDING'
}

export function validateReport({ report, hash, exitCode, pdf, kositHash = null }) {
  const d = report?.decision
  if (report?.version !== VERSION || !isHash(hash) || report.inputSha256 !== hash ||
      d?.releaseAllowed !== false || !['BLOCKED','READY_FOR_REVIEW'].includes(d.status) ||
      !Array.isArray(d.blockers) || !d.blockers.every(b => typeof b === 'string' && b.length > 0) ||
      exitCode !== (d.status === 'BLOCKED' ? 1 : 0) ||
      (d.status === 'BLOCKED') !== (d.blockers.length > 0)) fail('REPORT_CONTRACT')

  let pdfaReportSha256 = null
  const pdfa = report.pdfaEvidence
  if (pdfa != null) {
    if (!pdf || pdfa.pdfSha256 !== hash || pdfa.validator !== 'veraPDF' ||
        pdfa.version !== '1.28.2' || pdfa.profile !== '3b' || typeof pdfa.accepted !== 'boolean') fail('PDFA_EVIDENCE_INVALID')
    if (pdfa.reportSha256 != null) {
      if (!isHash(pdfa.reportSha256) || pdfa.jarSha256 !== VERA_SHA ||
          typeof pdfa.reportBase64 !== 'string' || pdfa.reportBase64.length > Math.ceil(MAX_PDFA_REPORT/3)*4) fail('PDFA_EVIDENCE_INVALID')
      const raw=Buffer.from(pdfa.reportBase64,'base64')
      if (!raw.length || raw.length>MAX_PDFA_REPORT || raw.toString('base64')!==pdfa.reportBase64 ||
          sha256(raw)!==pdfa.reportSha256) fail('PDFA_EVIDENCE_INVALID')
      pdfaReportSha256=pdfa.reportSha256
      if (pdfa.code !== (pdfa.accepted ? null : 'PDFA_NOT_COMPLIANT')) fail('PDFA_EVIDENCE_INVALID')
    } else if (pdfa.accepted || pdfa.reportBase64 != null) fail('PDFA_EVIDENCE_INVALID')
  }
  const hybrid=report.hybridEvidence, visual=report.pdfEvidence, projection=report.projection
  const names={'XRECHNUNG':'xrechnung.xml','EN 16931':'factur-x.xml'}
  const hybridMatched=!!(pdf && projection?.syntax==='CII' && isHash(projection.sourceSha256) &&
      visual?.pdfSha256===hash && visual.xmlSha256===projection.sourceSha256 &&
      visual.status==='NEEDS_VISUAL_CONFIRMATION' && report.manualVisualConfirmationRequired===true &&
      hybrid?.policy==='MILA-PP-HYBRID-PILOT-1' && hybrid.status==='MATCHED' && hybrid.pdfSha256===hash &&
      hybrid.xmlSha256===projection.sourceSha256 && Array.isArray(hybrid.codes) && !hybrid.codes.length &&
      Object.hasOwn(names,hybrid.profile) && hybrid.attachmentName===names[hybrid.profile] &&
      visual.attachmentName===hybrid.attachmentName)
  if (hybrid?.status==='MATCHED' && !hybridMatched) fail('PDF_EVIDENCE_MISSING')
  if (d.status === 'READY_FOR_REVIEW') {
    const e = report.technicalEvidence
    const t = report.technicalDecision
    const p = report.projection
    if (t?.status !== 'READY_FOR_REVIEW' || t.releaseAllowed !== false ||
        !Array.isArray(t.blockers) || t.blockers.length !== 0 ||
        report.resourceVerification !== true || e?.accepted !== true ||
        e.validatorDecision !== 'accept' || e.reportContract?.status !== 'MATCHED' ||
        !isHash(p?.sourceSha256) || e.invoiceSha256 !== p.sourceSha256 ||
        !isHash(kositHash) || e.reportSha256 !== kositHash ||
        !isHash(e.validatorJarSha256) || !isHash(e.scenariosSha256) || !isHash(e.ruleResourcesSha256) ||
        report.localReview?.applicable !== true ||
        !Array.isArray(report.localReview?.findings) || report.localReview.findings.length !== 0 ||
        !Array.isArray(report.references) || report.references.length !== 0) fail('EVIDENCE_MISSING')
    if (pdf) {
      if (!hybridMatched || pdfa?.accepted!==true || pdfa.code!==null || !isHash(pdfaReportSha256)) fail('PDF_EVIDENCE_MISSING')
    } else if (!['UBL','CII'].includes(p.syntax) || p.sourceSha256 !== hash || report.pdfEvidence !== null) {
      fail('XML_EVIDENCE_MISMATCH')
    }
  }

  return {
    status: d.status, releaseAllowed: false, requiresApproval: true,
    inputSha256: hash, kositReportSha256: kositHash,
    blockerCodes: [...new Set(d.blockers.map(blockerCode))],
    ...(pdfaReportSha256 ? {pdfaReportSha256} : {}),
    resourceVerification: report.resourceVerification === true,
    technicalAccepted: report.technicalEvidence?.accepted === true,
    pdfaAccepted: pdfa ? pdfa.accepted : null, hybridMatched: hybrid ? hybridMatched : null,
    manualVisualConfirmationRequired: pdf,
  }
}

async function readBoundedFile(file, limit) {
  const st = await lstat(file)
  if (!st.isFile() || st.isSymbolicLink() || st.size < 1 || st.size > limit) fail('REPORT_INVALID')
  const bytes = await readFile(file)
  if (bytes.length > limit || bytes.length < 1) fail('REPORT_INVALID')
  return bytes
}

// Local Linux pilot only. Never pass the web server's Supabase or other secrets
// to the document parser. The process receives only a minimal executable environment.
function runEngine(executable, args, dir, timeoutMs) {
  return new Promise((resolve, reject) => {
    const child = spawn(executable, args, {
      cwd: dir, shell: false, detached: true, stdio: 'ignore',
      env: {
        PATH: '/usr/bin:/bin',
        HOME: dir, TMPDIR: dir, LANG: 'C.UTF-8',
        PYTHONNOUSERSITE: '1', PYTHONDONTWRITEBYTECODE: '1',
        JAVA_TOOL_OPTIONS: '-XX:ActiveProcessorCount=2 -Xmx512m',
      },
    })
    let timedOut = false
    const timer = setTimeout(() => {
      timedOut = true
      try { process.kill(-child.pid, 'SIGKILL') } catch { child.kill('SIGKILL') }
    }, timeoutMs)
    child.once('error', () => { clearTimeout(timer); reject(new Error('ENGINE_START_FAILED')) })
    child.once('close', (code) => {
      clearTimeout(timer)
      if (timedOut) reject(new Error('ENGINE_TIMEOUT'))
      else if (code !== 0 && code !== 1) reject(new Error('ENGINE_FAILED'))
      else resolve(code)
    })
  })
}

// Bubblewrap is a mandatory outer boundary whenever a guard is configured.
// Host deployment must provision trusted, dedicated engine/resource directories.
export function isolatedWorkerCommand({python,workerGuard,argv,dir,engineRoot,resources,verapdfJar}) {
  const paths=[python,workerGuard,dir,engineRoot,resources,...(verapdfJar?[verapdfJar]:[])]
  if(paths.some(p=>typeof p!=='string'||!/^\/(?:[^/]+\/)*[^/]+$/.test(p)||p.split('/').some(x=>x==='.'||x==='..'))) fail('ENGINE_SANDBOX_CONFIG')
  if(python!=='/usr/bin/python3'||!dir.startsWith('/dev/shm/mila-petraplan-')) fail('ENGINE_SANDBOX_CONFIG')
  const protectedRoots=['/etc','/proc','/dev','/sys','/run','/usr','/bin','/lib','/lib64','/var','/tmp','/home','/root']
  const mounts=[engineRoot,resources,workerGuard,...(verapdfJar?[verapdfJar]:[])]
  if(mounts.some(p=>protectedRoots.some(r=>p===r||p.startsWith(r+'/'))||p===dir||dir.startsWith(p+'/')||p.startsWith(dir+'/'))) fail('ENGINE_SANDBOX_CONFIG')
  const args=['--unshare-all','--die-with-parent','--new-session','--cap-drop','ALL','--clearenv',
    '--ro-bind','/usr','/usr','--symlink','usr/bin','/bin','--symlink','usr/lib','/lib','--symlink','usr/lib64','/lib64',
    '--proc','/proc','--dev','/dev','--tmpfs','/tmp', '--dir','/etc',
    '--setenv','PATH','/usr/bin:/bin','--setenv','HOME',dir,'--setenv','TMPDIR',dir,
    '--setenv','LANG','C.UTF-8','--setenv','PYTHONNOUSERSITE','1','--setenv','PYTHONDONTWRITEBYTECODE','1',
    '--setenv','JAVA_TOOL_OPTIONS','-XX:ActiveProcessorCount=2 -Xmx512m']
  for(const p of new Set(mounts)) args.push('--ro-bind',p,p)
  args.push('--bind',dir,dir,'--chdir',dir,'--',python,workerGuard,python,...argv)
  return {executable:'/usr/bin/bwrap',args}
}

let busy = false
export async function inspectLocalInvoice(bytes, config = {}) {
  if (!(bytes instanceof Uint8Array) || bytes.length < 1 || bytes.length > MAX_INPUT_BYTES) return blocked('INVALID_FILE')
  const input = Buffer.from(bytes)
  const hash = sha256(input)
  if (busy) return blocked('ENGINE_BUSY', hash)
  const { engineRoot, resources, python = '/usr/bin/python3', timeoutMs = 120000, verapdfJar, workerGuard, requireWorkerGuard=false, requireRamWorkspace=false } = config
  if (process.platform !== 'linux' || ![engineRoot, resources, python].every(x => typeof x === 'string' && isAbsolute(x)) ||
      !Number.isInteger(timeoutMs) || timeoutMs < 1 || timeoutMs > 120000) return blocked('ENGINE_NOT_CONFIGURED', hash)
  if((requireWorkerGuard||workerGuard!=null)&&(typeof workerGuard!=='string'||!isAbsolute(workerGuard)))return blocked('WORKER_GUARD_NOT_CONFIGURED',hash)
  busy = true
  let dir
  let result
  try {
    dir = requireRamWorkspace ? await createRamWorkspace() : await mkdtemp(join(tmpdir(), 'mila-petraplan-'))
    const pdf = input.subarray(0,5).toString() === '%PDF-'
    const source = join(dir, pdf ? 'input.pdf' : 'input.xml')
    await writeFile(source, input, { flag: 'wx', mode: 0o600 })
    const argv=[join(engineRoot, 'pruefen.py'), 'check', source, '--resources', resources, '--out', dir]
    if(pdf && config.captureEvidence===true) argv.push('--capture-embedded')
    if(pdf && typeof verapdfJar==='string' && isAbsolute(verapdfJar)) argv.push('--verapdf-jar',verapdfJar)
    const launch = workerGuard ? isolatedWorkerCommand({python, workerGuard, argv, dir, engineRoot, resources, verapdfJar: pdf ? verapdfJar : undefined}) : {executable:python,args:argv}
    const exitCode = await runEngine(launch.executable,launch.args,dir,timeoutMs)
    const entries = (await readdir(dir, { withFileTypes: true })).filter(e => e.name.startsWith('pruefung-'))
    if (entries.length !== 1 || !entries[0].isDirectory()) fail('REPORT_MISSING')
    const reportDir = join(dir, entries[0].name)
    const raw = await readBoundedFile(join(reportDir, 'pruefbericht.json'), MAX_REPORT_BYTES)
    const report = JSON.parse(raw.toString('utf8'))
    let kositHash = null
    let kositBytes = null
    if (report.technicalEvidence?.reportSha256) {
      kositBytes = await readBoundedFile(join(reportDir, 'kosit-original.xml'), MAX_REPORT_BYTES)
      kositHash = sha256(kositBytes)
      if (report.technicalEvidence.reportSha256 !== kositHash) fail('KOSIT_HASH_MISMATCH')
    }
    result = { ...validateReport({ report, hash, exitCode, pdf, kositHash }), reportSha256: sha256(raw) }
    // Never sent by the old preview route. The sealed-review route saves these exact bytes.
    if (config.captureEvidence === true) {
      let invoiceBytes=null
      if(pdf && report.pdfEvidence && report.projection?.sourceSha256) {
        invoiceBytes=await readBoundedFile(join(reportDir,'embedded-original.xml'),MAX_INPUT_BYTES)
        if(sha256(invoiceBytes)!==report.projection.sourceSha256 || report.pdfEvidence.xmlSha256!==sha256(invoiceBytes)) fail('XML_EVIDENCE_MISMATCH')
      }
      result.evidence={ reportBytes:raw,kositBytes,exitCode,...(pdf?{invoiceBytes}:{}) }
    }
  } catch (error) {
    const code = error instanceof Error && /^(?:ENGINE_[A-Z_]+|REPORT_[A-Z_]+|EVIDENCE_MISSING|PDF_EVIDENCE_MISSING|PDFA_EVIDENCE_INVALID|XML_EVIDENCE_MISMATCH|KOSIT_HASH_MISMATCH)$/.test(error.message)
      ? error.message : 'ENGINE_OR_REPORT_ERROR'
    result = blocked(code, hash)
  } finally {
    try { if (dir) await rm(dir, { recursive: true, force: true }) }
    catch { result = blocked('TEMP_CLEANUP_FAILED', hash) }
    finally { busy = false }
  }
  return result
}
