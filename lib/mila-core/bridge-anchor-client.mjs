import {createPublicKey,randomBytes} from 'node:crypto'
import {spawnSync} from 'node:child_process'
import {fileURLToPath} from 'node:url'
import {isAbsolute,resolve} from 'node:path'
import {MAX_FRAME,id,makeAnchorRequest,validateAnchorResponse,sameCheckpoint,validExtension,verifyAnchorReceipt,receiptHash} from './bridge-anchor-protocol.mjs'
const service=fileURLToPath(new URL('../../tools/bridge-anchor-service.mjs',import.meta.url))

// This synchronous adapter is for the local SQLite transaction gate only.
// Private receipt key is NOT present in the client. A pinned service public
// key and per-tenant access secret are required. No alternate transport fallback.
// Local same-UID pilot: the OS does not prevent the parent from accessing the service config.
export function createBridgeAnchorClient({tenantId,serviceConfigPath,accessKey,pinnedPublicKey,minimumReceipt}){
 if(!id(tenantId)||typeof serviceConfigPath!=='string'||!isAbsolute(serviceConfigPath)||resolve(serviceConfigPath)!==serviceConfigPath||
 !Buffer.isBuffer(accessKey)||accessKey.length!==32)throw Error('ANCHOR_CLIENT_CONFIG_INVALID')
 let publicKey
 if(pinnedPublicKey?.type==='private'||(typeof pinnedPublicKey==='string'&&pinnedPublicKey.includes('PRIVATE KEY'))||
    (Buffer.isBuffer(pinnedPublicKey)&&pinnedPublicKey.toString('utf8').includes('PRIVATE KEY')))throw Error('ANCHOR_CLIENT_CONFIG_INVALID')
 try{publicKey=pinnedPublicKey?.type==='public'?pinnedPublicKey:createPublicKey(pinnedPublicKey)}catch{throw Error('ANCHOR_CLIENT_CONFIG_INVALID')}
 if(publicKey.asymmetricKeyType!=='ed25519')throw Error('ANCHOR_CLIENT_CONFIG_INVALID')
 const secret=Buffer.from(accessKey)
 // Optional independently retained signed receipt. Never decrease the floor
 // during this client instance; persist a captured receipt outside both DBs
 // to carry the protection across a process restart.
 if(minimumReceipt!==undefined&&!verifyAnchorReceipt(minimumReceipt,tenantId,publicKey))throw Error('ANCHOR_WITNESS_INVALID')
 let floor=minimumReceipt===undefined?null:{sequence:minimumReceipt.checkpoint.sequence,receiptSha256:receiptHash(minimumReceipt)}
 function remember(receipt){
  const next={sequence:receipt.checkpoint.sequence,receiptSha256:receiptHash(receipt)}
  if(floor&&(next.sequence<floor.sequence||(next.sequence===floor.sequence&&next.receiptSha256!==floor.receiptSha256)))throw Error('ANCHOR_WITNESS_DENIED')
  floor=next
 }
 function call(tenant,operation,previous,next,event){
  if(tenant!==tenantId)throw Error('ANCHOR_TENANT_DENIED')
  const nonce=randomBytes(32).toString('hex')
  const request=makeAnchorRequest({tenant,operation,nonce,witness:floor,...(operation==='advance'?{previous,next,event}:{})},secret)
  const input=JSON.stringify(request)
  if(Buffer.byteLength(input)>MAX_FRAME)throw Error('ANCHOR_REQUEST_DENIED')
  const result=spawnSync(process.execPath,[service,'rpc',serviceConfigPath],{input,encoding:'utf8',timeout:8500,maxBuffer:MAX_FRAME,env:{LANG:'C.UTF-8',PATH:'/usr/bin:/bin'},stdio:['pipe','pipe','ignore']})
  if(result.error||result.status!==0)throw Error('ANCHOR_UNAVAILABLE')
  let response;try{response=JSON.parse(result.stdout)}catch{throw Error('ANCHOR_RESPONSE_INVALID')}
  if(!validateAnchorResponse(response,request,publicKey))throw Error('ANCHOR_RESPONSE_INVALID')
  if(response.status==='denied')throw Error('ANCHOR_TRANSITION_DENIED')
  remember(response.receipt)
  return response
 }
 function readReceipt(tenant){const r=call(tenant,'read');if(r.status!=='ok')throw Error('ANCHOR_RESPONSE_INVALID');return r.receipt}
 return Object.freeze({
  readReceipt,
  read(tenant){return readReceipt(tenant).checkpoint},
  compareAndSet(tenant,previous,next,event){
   if(!validExtension(previous,next,event))throw Error('ANCHOR_TRANSITION_DENIED')
   const response=call(tenant,'advance',previous,next,event)
   if(response.status==='stale')return false
   if(response.status!=='ok'||!sameCheckpoint(response.receipt.checkpoint,next))throw Error('ANCHOR_RESPONSE_INVALID')
   return true
  },
 })
}
