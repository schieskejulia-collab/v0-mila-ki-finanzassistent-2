// Local loopback only. Public TLS termination/firewall must be deployed separately.
import http from 'node:http'
import { Readable } from 'node:stream'
import { makeWorkerGateway } from './gateway.mjs'
import { isPilotFixtureHash } from '../../../lib/petraplan/pilot-fixtures.mjs'
import { argsFor, launchIsolated, assertRootlessHost } from './isolated-launch.mjs'
const {MILA_WORKER_GATEWAY_ENABLED,MILA_WORKER_IMAGE_ID,MILA_WORKER_KEY,MILA_WORKER_MODE,MILA_WORKER_ROOTLESS}=process.env
if(MILA_WORKER_GATEWAY_ENABLED!=='1')throw Error('GATEWAY_DISABLED')
argsFor(MILA_WORKER_IMAGE_ID,'mila-petra-'+'0'.repeat(32))
if(!['fixture','pilot'].includes(MILA_WORKER_MODE))throw Error('WORKER_MODE_REQUIRED')
if(MILA_WORKER_ROOTLESS!==undefined&&!['0','1'].includes(MILA_WORKER_ROOTLESS))throw Error('WORKER_ROOTLESS_INVALID')
if(MILA_WORKER_MODE==='pilot'&&MILA_WORKER_ROOTLESS!=='1')throw Error('ROOTLESS_HOST_REQUIRED')
if(MILA_WORKER_ROOTLESS==='1'){
  assertRootlessHost()
}
const handle=makeWorkerGateway({key:MILA_WORKER_KEY,allowHash:MILA_WORKER_MODE==='fixture'?isPilotFixtureHash:()=>true,inspect:bytes=>launchIsolated(bytes,MILA_WORKER_IMAGE_ID)})
const server=http.createServer({maxHeaderSize:8192,requestTimeout:20_000,headersTimeout:10_000},async(req,res)=>{
  try{
    const url=new URL(req.url,'http://127.0.0.1:8787')
    if(url.origin!=='http://127.0.0.1:8787'||req.method!=='POST'){res.writeHead(404,{'connection':'close'});res.end();return}
    const request=new Request(url,{method:'POST',headers:req.headers,body:Readable.toWeb(req),duplex:'half'})
    const out=await handle(request)
    res.writeHead(out.status,{...Object.fromEntries(out.headers),'connection':'close'})
    res.end(Buffer.from(await out.arrayBuffer()))
  }catch{if(!res.headersSent)res.writeHead(503,{'connection':'close'});res.end()}
})
server.maxConnections=8;server.keepAliveTimeout=1000
server.listen(8787,'127.0.0.1')
