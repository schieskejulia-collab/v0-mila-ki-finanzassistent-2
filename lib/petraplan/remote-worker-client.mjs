// Netlify-side only. No fallback to a local/unguarded engine or third-party AI.
import { sha256 } from './petraplan-local-runner.mjs'
import { isPilotFixtureHash } from './pilot-fixtures.mjs'
import { safeResult } from './standalone-check.mjs'
import { WORKER_PATH, MAX_REMOTE_BYTES, MAX_REMOTE_RESULT, validKey, validIsolation, requestProof, matches, sign, boundedBody } from './remote-protocol.mjs'
export function remoteConfig(env){
  // Explicit context-scoped Netlify runtime marker is required when the
  // platform does not export its build-only CONTEXT at runtime.
  const context=env.MILA_PETRAPLAN_NETLIFY_CONTEXT??env.CONTEXT
  if(env.MILA_PETRAPLAN_REMOTE_ENABLED!=='1'||env.NODE_ENV!=='production'||
     (env.CONTEXT&&env.CONTEXT!==context)||(env.NETLIFY!==undefined&&env.NETLIFY!=='true')||
     (env.NETLIFY!=='true'&&!env.MILA_PETRAPLAN_NETLIFY_CONTEXT))return null
  const fixtureOnly=env.MILA_PETRAPLAN_REMOTE_MODE==='fixture'
  if(fixtureOnly?context!=='deploy-preview':context!=='production'||(env.MILA_PETRAPLAN_REMOTE_MODE&&env.MILA_PETRAPLAN_REMOTE_MODE!=='pilot'))return null
  if(!validKey(env.MILA_PETRAPLAN_WORKER_KEY)||!/^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/.test(env.MILA_PETRAPLAN_PILOT_UID??''))return null
  try{
    const endpoint=new URL(env.MILA_PETRAPLAN_WORKER_URL),origin=new URL(env.MILA_PETRAPLAN_UI_ORIGIN)
    if(endpoint.protocol!=='https:'||endpoint.pathname!==WORKER_PATH||endpoint.username||endpoint.password||endpoint.search||endpoint.hash||
       (endpoint.port&&endpoint.port!=='443')||origin.protocol!=='https:'||origin.href!==origin.origin+'/'||origin.username||origin.password||
       endpoint.origin===origin.origin)return null
    // Never use the fixture preview as the production upload endpoint.
    const preview=/^deploy-preview-[1-9][0-9]*--[a-z0-9-]+\.netlify\.app$/.test(origin.hostname)
    if(fixtureOnly!==preview||origin.port)return null
    return {endpoint:endpoint.href,origin:origin.origin,key:env.MILA_PETRAPLAN_WORKER_KEY,pilot:env.MILA_PETRAPLAN_PILOT_UID,fixtureOnly}
  }catch{return null}
}
export async function inspectRemoteInvoice(bytes,config,{fetcher=fetch,now=Date.now}={}){
  if(!(bytes instanceof Uint8Array)||!bytes.length||bytes.length>MAX_REMOTE_BYTES||!config||!validKey(config.key))throw Error('REMOTE_WORKER_UNAVAILABLE')
  const p=requestProof(config.key,bytes,now())
  if(config.fixtureOnly&&!isPilotFixtureHash(p.hash))throw Error('REMOTE_FIXTURE_ONLY')
  const response=await fetcher(config.endpoint,{method:'POST',redirect:'error',cache:'no-store',signal:AbortSignal.timeout(50_000),body:bytes,headers:{
    'content-type':'application/octet-stream','content-length':String(bytes.length),'x-mila-timestamp':p.ts,'x-mila-nonce':p.nonce,'x-mila-input-sha256':p.hash,'x-mila-signature':p.signature,
  }})
  if(response.status!==200||response.headers.get('content-type')!=='application/json')throw Error('REMOTE_WORKER_UNAVAILABLE')
  const data=await boundedBody(response.body,MAX_REMOTE_RESULT)
  if(!matches(response.headers.get('x-mila-response-signature'),sign(config.key,'response',p.ts,p.nonce,p.hash,sha256(data))))throw Error('REMOTE_WORKER_UNAVAILABLE')
  const value=JSON.parse(data.toString('utf8'))
  if(value.success!==true||value.releaseAllowed!==false||!validIsolation(value.isolation))throw Error('REMOTE_WORKER_UNAVAILABLE')
  return safeResult(value.data,p.hash,Buffer.from(bytes.subarray(0,5)).toString()==='%PDF-')
}
