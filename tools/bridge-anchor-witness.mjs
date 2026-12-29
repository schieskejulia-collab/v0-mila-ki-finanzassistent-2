#!/usr/bin/env node
// Operator-only export of a signed receipt. Save a copy OUTSIDE both databases
// and their backup domain, then configure it as minimumReceiptPath.
import {createPublicKey} from 'node:crypto'
import {constants,openSync,closeSync,fsyncSync,writeFileSync,readFileSync,lstatSync} from 'node:fs'
import {dirname,isAbsolute,resolve} from 'node:path'
import {assertPrivateAnchorDirectory,assertPrivateAnchorFile} from '../lib/mila-core/bridge-anchor-store.mjs'
import {createBridgeAnchorClient} from '../lib/mila-core/bridge-anchor-client.mjs'
import {MAX_FRAME,exact,id,hex,verifyAnchorReceipt,receiptHash} from '../lib/mila-core/bridge-anchor-protocol.mjs'
function jsonPrivate(path){
 if(typeof path!=='string'||!isAbsolute(path)||resolve(path)!==path)throw Error('WITNESS_PATH_INVALID')
 assertPrivateAnchorDirectory(dirname(path));assertPrivateAnchorFile(path)
 const stat=lstatSync(path);if(stat.size<1||stat.size>65536)throw Error('WITNESS_SIZE_INVALID')
 return JSON.parse(readFileSync(path,'utf8'))
}
function run(){
 const [command,...args]=process.argv.slice(2)
 // Offline auditors need ONLY the pinned public key, expected tenant, and
 // receipt. They do not need either secret or a connection to the service.
 if(command==='verify'){
  const [publicKeyPath,tenant,path,...extra]=args
  if(extra.length||!id(tenant)||typeof publicKeyPath!=='string'||!isAbsolute(publicKeyPath)||resolve(publicKeyPath)!==publicKeyPath)throw Error('WITNESS_COMMAND_INVALID')
  const st=lstatSync(publicKeyPath)
  if(!st.isFile()||st.isSymbolicLink()||st.size<1||st.size>4096)throw Error('WITNESS_PUBLIC_KEY_INVALID')
  const pem=readFileSync(publicKeyPath,'utf8')
  if(!pem.includes('BEGIN PUBLIC KEY')||pem.includes('PRIVATE KEY'))throw Error('WITNESS_PUBLIC_KEY_INVALID')
  const publicKey=createPublicKey(pem),receipt=jsonPrivate(path)
  if(!verifyAnchorReceipt(receipt,tenant,publicKey))throw Error('WITNESS_SIGNATURE_INVALID')
  process.stdout.write(JSON.stringify({signatureValid:true,latestVerified:false,sequence:receipt.checkpoint.sequence,receiptSha256:receiptHash(receipt)})+'\n');return
 }
 const [configPath,path,...extra]=args
 if(command!=='capture'||extra.length||typeof path!=='string'||!isAbsolute(path)||resolve(path)!==path)throw Error('WITNESS_COMMAND_INVALID')
 const cfg=jsonPrivate(configPath)
 if(!exact(cfg,['version','tenantId','serviceConfigPath','accessKeyHex','pinnedPublicKeyPem','minimumReceiptPath'])||cfg.version!==1||!id(cfg.tenantId)||!hex(cfg.accessKeyHex)||typeof cfg.pinnedPublicKeyPem!=='string'||
 !(cfg.minimumReceiptPath===null||typeof cfg.minimumReceiptPath==='string'))throw Error('WITNESS_CONFIG_INVALID')
 if(!cfg.pinnedPublicKeyPem.includes('BEGIN PUBLIC KEY')||cfg.pinnedPublicKeyPem.includes('PRIVATE KEY'))throw Error('WITNESS_CONFIG_INVALID')
 const publicKey=createPublicKey(cfg.pinnedPublicKeyPem)
 if(publicKey.asymmetricKeyType!=='ed25519')throw Error('WITNESS_CONFIG_INVALID')
 const minimumReceipt=cfg.minimumReceiptPath===null?undefined:jsonPrivate(cfg.minimumReceiptPath)
 const client=createBridgeAnchorClient({tenantId:cfg.tenantId,serviceConfigPath:cfg.serviceConfigPath,accessKey:Buffer.from(cfg.accessKeyHex,'hex'),pinnedPublicKey:publicKey,minimumReceipt})
 const receipt=client.readReceipt(cfg.tenantId)
 assertPrivateAnchorDirectory(dirname(path))
 const data=Buffer.from(JSON.stringify(receipt,null,2)+'\n');if(data.length>MAX_FRAME)throw Error('WITNESS_SIZE_INVALID')
 const fd=openSync(path,constants.O_WRONLY|constants.O_CREAT|constants.O_EXCL|constants.O_NOFOLLOW,0o600)
 try{writeFileSync(fd,data);fsyncSync(fd)}finally{closeSync(fd)}
 const dirFd=openSync(dirname(path),constants.O_RDONLY|constants.O_DIRECTORY)
 try{fsyncSync(dirFd)}finally{closeSync(dirFd)}
 process.stdout.write(JSON.stringify({captured:true,sequence:receipt.checkpoint.sequence,receiptSha256:receiptHash(receipt)})+'\n')
}
try{run()}catch{process.stderr.write('ANCHOR_WITNESS_DENIED\n');process.exitCode=1}
