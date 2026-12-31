// No listener, database client, provider token or remote call.
// One container per document. The original runner runs only AFTER isolation
// checks. The local HTTP route still requires its own separate bubblewrap guard.
import { inspectIsolation } from './isolation.mjs'
import { inspectLocalInvoice, MAX_INPUT_BYTES, sha256 } from './lib/petraplan-local-runner.mjs'
const blocked=code=>({success:false,status:'BLOCKED',releaseAllowed:false,code})
async function readOriginal() {
  const chunks=[]
  let total=0
  for await (const chunk of process.stdin) {
    total+=chunk.length
    if(total>MAX_INPUT_BYTES) throw Error('INPUT_LIMIT')
    chunks.push(chunk)
  }
  if(!total) throw Error('INPUT_LIMIT')
  return Buffer.concat(chunks,total)
}
try {
  const isolation=await inspectIsolation()
  const input=await readOriginal()
  const result=await inspectLocalInvoice(input,{
    engineRoot:'/opt/petraplan/engine',
    resources:'/opt/petraplan/resources',
    python:'/opt/invoice-python/bin/python',
    verapdfJar:'/opt/verapdf/greenfield-apps-1.28.2.jar',
    requireRamWorkspace:true,
    timeoutMs:120000,
  })
  if(result.inputSha256!==sha256(input)||result.releaseAllowed!==false||result.requiresApproval!==true) throw Error('ENGINE_RESULT_INVALID')
  // Only original runner's bounded, sanitized metadata; no raw document/PII.
  process.stdout.write(JSON.stringify({success:true,isolation,data:result,releaseAllowed:false})+'\n')
} catch(error) {
  const code=['INPUT_LIMIT','ENGINE_RESULT_INVALID','WORKER_ISOLATION_REQUIRED'].includes(error?.message)?error.message:'WORKER_ISOLATION_REQUIRED'
  process.stdout.write(JSON.stringify(blocked(code))+'\n')
  process.exitCode=1
}
