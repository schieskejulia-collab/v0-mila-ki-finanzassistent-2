// No listener, database client, provider token or remote call.
// One container per document. The original runner runs only AFTER isolation
// checks. The local HTTP route still requires its own separate bubblewrap guard.
import { inspectIsolation } from './isolation.mjs'
import { makeCaptureArtifact, isCaptureXML, isCapturePDF, CAPTURE_LIMIT } from './engine/scripts/invoice-worker/shared-capture-protocol.mjs'
import { inspectLocalInvoice, MAX_INPUT_BYTES, sha256 } from './lib/petraplan-local-runner.mjs'
const blocked=code=>({success:false,status:'BLOCKED',releaseAllowed:false,code})
async function readOriginal(limit) {
  const chunks=[]
  let total=0
  for await (const chunk of process.stdin) {
    total+=chunk.length
    if(total>limit) throw Error('INPUT_LIMIT')
    chunks.push(chunk)
  }
  if(!total) throw Error('INPUT_LIMIT')
  return Buffer.concat(chunks,total)
}
try {
  const mode=process.argv.slice(2)
  if(mode.length>1||(mode.length===1&&!['capture-xml','capture-hybrid'].includes(mode[0]))) throw Error('INPUT_LIMIT')
  const capture=mode.length===1
  const isolation=await inspectIsolation()
  const input=await readOriginal(capture?CAPTURE_LIMIT:MAX_INPUT_BYTES)
  if((mode[0]==='capture-xml'&&!isCaptureXML(input))||(mode[0]==='capture-hybrid'&&!isCapturePDF(input))) throw Error('INPUT_LIMIT')
  const result=await inspectLocalInvoice(input,{
    engineRoot:'/opt/petraplan/engine',
    resources:'/opt/petraplan/resources',
    python:'/opt/invoice-python/bin/python',
    verapdfJar:'/opt/verapdf/greenfield-apps-1.28.2.jar',
    requireRamWorkspace:true,
    timeoutMs:120000,
    captureEvidence:capture,
  })
  if(result.inputSha256!==sha256(input)||result.releaseAllowed!==false||result.requiresApproval!==true) throw Error('ENGINE_RESULT_INVALID')
  // Raw KoSIT proof exists only in the distinct server-selected capture mode.
  // Normal summary cannot emit it even when the runner changes.
  if(capture) {
    const artifact=makeCaptureArtifact(input,result)
    process.stdout.write(JSON.stringify({success:true,isolation,artifact,releaseAllowed:false})+'\n')
  } else {
    const {evidence,...data}=result
    process.stdout.write(JSON.stringify({success:true,isolation,data,releaseAllowed:false})+'\n')
  }
} catch(error) {
  const code=['INPUT_LIMIT','ENGINE_RESULT_INVALID','WORKER_ISOLATION_REQUIRED'].includes(error?.message)?error.message:'WORKER_ISOLATION_REQUIRED'
  process.stdout.write(JSON.stringify(blocked(code))+'\n')
  process.exitCode=1
}
