#!/usr/bin/env node
import {createPrivateKey} from 'node:crypto'
import {lstatSync,readFileSync,readSync} from 'node:fs'
import {dirname,isAbsolute,resolve,relative} from 'node:path'
import {assertPrivateAnchorDirectory,assertPrivateAnchorFile,provisionBridgeAnchor,openDurableBridgeAnchor} from '../lib/mila-core/bridge-anchor-store.mjs'
import {MAX_FRAME,exact,id,hex,validateAnchorRequest,signAnchorResponse} from '../lib/mila-core/bridge-anchor-protocol.mjs'

function readConfig(path){
 if(typeof path!=='string'||!isAbsolute(path)||resolve(path)!==path)throw Error('ANCHOR_CONFIG_INVALID')
 assertPrivateAnchorDirectory(dirname(path));assertPrivateAnchorFile(path)
 const stat=lstatSync(path);if(stat.size<1||stat.size>65536)throw Error('ANCHOR_CONFIG_INVALID')
 const cfg=JSON.parse(readFileSync(path,'utf8'))
 if(!exact(cfg,['version','anchorDirectory','signingPrivateKeyPem','tenants'])||cfg.version!==1||
 !Array.isArray(cfg.tenants)||cfg.tenants.length<1||cfg.tenants.length>128||typeof cfg.signingPrivateKeyPem!=='string')throw Error('ANCHOR_CONFIG_INVALID')
 assertPrivateAnchorDirectory(cfg.anchorDirectory)
 const rel=relative(cfg.anchorDirectory,dirname(path))
 if(rel===''||(!rel.startsWith('../')&&rel!=='..'))throw Error('ANCHOR_CONFIG_NOT_SEPARATE')
 const signingKey=createPrivateKey(cfg.signingPrivateKeyPem),tenants=new Map()
 for(const item of cfg.tenants){
  if(!exact(item,['tenant','checkpointKeyHex','accessKeyHex'])||!id(item.tenant)||!hex(item.checkpointKeyHex)||!hex(item.accessKeyHex)||tenants.has(item.tenant))throw Error('ANCHOR_CONFIG_INVALID')
  tenants.set(item.tenant,{checkpointKey:Buffer.from(item.checkpointKeyHex,'hex'),accessKey:Buffer.from(item.accessKeyHex,'hex')})
 }
 return {directory:cfg.anchorDirectory,signingKey,tenants}
}
function boundedInput(){
 const bytes=Buffer.alloc(MAX_FRAME+1);let length=0
 while(length<bytes.length){const count=readSync(0,bytes,length,bytes.length-length,null);if(!count)break;length+=count}
 if(length<1||length>MAX_FRAME)throw Error('ANCHOR_FRAME_INVALID')
 return JSON.parse(new TextDecoder('utf-8',{fatal:true}).decode(bytes.subarray(0,length)))
}
// One request per separate process, no network listener. The caller supplies
// only a bounded authenticated request. Explicit provision is out-of-band.
function rpc(cfg){
 const request=boundedInput()
 const keys=cfg.tenants.get(request?.tenant)
 if(!keys||!validateAnchorRequest(request,keys.accessKey)){process.stdout.write(JSON.stringify({error:'ANCHOR_REQUEST_DENIED'}));return}
 let store
 try{
  store=openDurableBridgeAnchor(cfg)
  const result=request.operation==='read'?{status:'ok',receipt:store.read(request.tenant,request.witness)}:
    store.advance(request.tenant,request.previous,request.next,request.event,request.witness)
  process.stdout.write(JSON.stringify(signAnchorResponse(request,result.status,result.receipt,cfg.signingKey)))
 }catch{
  process.stdout.write(JSON.stringify(signAnchorResponse(request,'denied',null,cfg.signingKey)))
 }finally{if(store)store.close()}
}
function main(){
 const [command,path,...extra]=process.argv.slice(2)
 if(extra.length||!['provision','check','rpc'].includes(command))throw Error('ANCHOR_COMMAND_INVALID')
 const cfg=readConfig(path)
 if(command==='provision'){provisionBridgeAnchor(cfg);process.stdout.write('ANCHOR_PROVISIONED\n')}
 else if(command==='check'){const store=openDurableBridgeAnchor(cfg);store.close();process.stdout.write('ANCHOR_READY\n')}
 else rpc(cfg)
}
try{main()}catch{process.stderr.write('ANCHOR_SERVICE_OR_CONFIG_DENIED\n');process.exitCode=1}
