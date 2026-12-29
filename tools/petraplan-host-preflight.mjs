import { readFile, rm } from 'node:fs/promises'
import { createRamWorkspace } from '../lib/mila-core/petraplan-workspace.mjs'
import { inspectLocalInvoice, sha256 } from '../lib/mila-core/petraplan-local-runner.mjs'
const env = process.env
let dir
try {
  dir = await createRamWorkspace()
  await rm(dir, {recursive:true,force:true})
  const config = {
    engineRoot: env.MILA_PETRAPLAN_ENGINE_ROOT, resources: env.MILA_PETRAPLAN_RESOURCES,
    python: env.MILA_PETRAPLAN_PYTHON, workerGuard: env.MILA_PETRAPLAN_WORKER_GUARD,
    verapdfJar: env.MILA_PETRAPLAN_VERAPDF_JAR,
    requireRamWorkspace: true, requireWorkerGuard: true,
  }
  // No external input, credentials or customer documents.
  const tests = [
    ['synthetic-cii.xml', '89bd13f0cb606bee50efccfb8aac2dab42dfc8263a577c6bfdf594564e970193', true],
    ['valid-xrechnung.pdf', '45c1a736996bbb1ad8be968d18b6b8f481f110b335308d4bc5e69dc8149a07e2', true],
  ]
  for (const [file, hash, accepted] of tests) {
    const bytes=await readFile(new URL('../fixtures/'+file,import.meta.url))
    if(sha256(bytes)!==hash) throw Error('FIXTURE_HASH_MISMATCH')
    const result=await inspectLocalInvoice(bytes,config)
    if(result.status!=='READY_FOR_REVIEW'||result.technicalAccepted!==accepted||result.resourceVerification!==true||result.releaseAllowed!==false) {
      console.log(JSON.stringify({file,status:'BLOCKED',codes:result.blockerCodes}))
      throw Error('STRICT_TECHNICAL_CHECK_FAILED')
    }
    console.log(JSON.stringify({file,status:'TECHNICAL_CHECK_OK',releaseAllowed:false}))
  }
  console.log('STRICT_HOST_TECHNICAL_PREFLIGHT_OK (no production approval)')
} catch (error) {
  console.error('BLOCKED: '+(error instanceof Error && /^[A-Z_]+$/.test(error.message)?error.message:'STRICT_HOST_NOT_READY'))
  process.exitCode=1
}
