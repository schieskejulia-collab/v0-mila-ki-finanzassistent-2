// Authenticated outer trust boundary; parser itself runs in a separate no-network container.
import { sha256 } from '../../../lib/petraplan/petraplan-local-runner.mjs'
import { safeResult } from '../../../lib/petraplan/standalone-check.mjs'
import { WORKER_PATH, MAX_REMOTE_BYTES, MAX_REMOTE_RESULT, SKEW_MS, validKey, checkRequestProof, sign, validIsolation, boundedBody } from '../../../lib/petraplan/remote-protocol.mjs'
const error=(status,code)=>Response.json({success:false,code,releaseAllowed:false},{status,headers:{'cache-control':'no-store'}})
export function makeWorkerGateway({key,inspect,allowHash=()=>true,now=Date.now}){
  if(!validKey(key)||typeof inspect!=='function')throw Error('GATEWAY_NOT_CONFIGURED')
  let busy=false;const used=new Map()
  return async req=>{
    const url=new URL(req.url)
    if(req.method!=='POST'||url.pathname!==WORKER_PATH||url.search||req.headers.get('content-type')!=='application/octet-stream')return error(404,'NOT_FOUND')
    let p;try{p=checkRequestProof(req.headers,key,now())}catch{return error(401,'UNAUTHORIZED')}
    if(!allowHash(p.hash))return error(403,'FIXTURE_ONLY')
    for(const [k,v] of used)if(v<now())used.delete(k)
    if(used.has(p.nonce))return error(409,'REPLAY')
    if(busy||used.size>=1000)return error(429,'WORKER_BUSY')
    const length=req.headers.get('content-length')
    if(!/^\d+$/.test(length??'')||Number(length)<1||Number(length)>MAX_REMOTE_BYTES)return error(413,'INVALID_FILE_SIZE')
    used.set(p.nonce,Number(p.ts)+SKEW_MS+1);busy=true
    try{
      const bytes=await boundedBody(req.body,MAX_REMOTE_BYTES,Number(length))
      if(sha256(bytes)!==p.hash)return error(409,'INPUT_HASH_MISMATCH')
      const result=await inspect(bytes)
      if(result?.success!==true||result.releaseAllowed!==false||!validIsolation(result.isolation))return error(503,'WORKER_ISOLATION_REQUIRED')
      const data=safeResult(result.data,p.hash,bytes.subarray(0,5).toString()==='%PDF-')
      const body=Buffer.from(JSON.stringify({success:true,releaseAllowed:false,isolation:result.isolation,data}))
      if(body.length>MAX_REMOTE_RESULT)return error(502,'INVALID_ENGINE_RESULT')
      return new Response(body,{status:200,headers:{'content-type':'application/json','cache-control':'no-store','x-mila-response-signature':sign(key,'response',p.ts,p.nonce,p.hash,sha256(body))}})
    }catch{return error(503,'WORKER_FAILED')}finally{busy=false}
  }
}
