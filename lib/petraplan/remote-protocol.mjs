// Server-only authenticated transport. A service key must never be exposed to a browser.
import { createHmac, timingSafeEqual, randomBytes } from 'node:crypto'
import { sha256 } from './petraplan-local-runner.mjs'
export const MAX_REMOTE_BYTES=4*1024*1024
export const MAX_REMOTE_RESULT=64*1024
export const WORKER_PATH='/v1/check'
export const SKEW_MS=30_000
export const isHash=v=>typeof v==='string' && /^[a-f0-9]{64}$/.test(v)
export const isNonce=v=>typeof v==='string' && /^[a-f0-9]{32}$/.test(v)
export const validKey=isHash
const fail=()=>{throw Error('WORKER_PROTOCOL_INVALID')}
export function sign(key,direction,ts,nonce,originalHash,payloadHash){
  if(!validKey(key)||!['request','response'].includes(direction)||!/^\d{13}$/.test(ts)||!isNonce(nonce)||!isHash(originalHash)||!isHash(payloadHash))fail()
  return createHmac('sha256',Buffer.from(key,'hex')).update(JSON.stringify(['MILA-PETRAPLAN-1',direction,WORKER_PATH,ts,nonce,originalHash,payloadHash])).digest('hex')
}
export function matches(signature,expected){
  return isHash(signature)&&isHash(expected)&&timingSafeEqual(Buffer.from(signature,'hex'),Buffer.from(expected,'hex'))
}
export function requestProof(key,bytes,now=Date.now()){
  const ts=String(now),nonce=randomBytes(16).toString('hex'),hash=sha256(bytes)
  return {ts,nonce,hash,signature:sign(key,'request',ts,nonce,hash,hash)}
}
export function checkRequestProof(headers,key,now=Date.now()){
  const ts=headers.get('x-mila-timestamp'),nonce=headers.get('x-mila-nonce'),hash=headers.get('x-mila-input-sha256'),signature=headers.get('x-mila-signature')
  if(!/^\d{13}$/.test(ts??'')||Math.abs(now-Number(ts))>SKEW_MS||!isNonce(nonce)||!isHash(hash)||
     !matches(signature,sign(key,'request',ts,nonce,hash,hash)))fail()
  return {ts,nonce,hash}
}
export async function boundedBody(body,max,expected=null){
  if(!body?.getReader)fail()
  const r=body.getReader(),chunks=[];let total=0
  try{
    while(true){const {done,value}=await r.read();if(done)break;total+=value.byteLength;if(total>max){void r.cancel().catch(()=>{});fail()}chunks.push(Buffer.from(value))}
  }finally{r.releaseLock()}
  if(!total||(expected!==null&&total!==expected))fail()
  return Buffer.concat(chunks,total)
}
const isolationKeys=['nonRoot','noCapabilities','noNewPrivileges','seccomp','noExternalInterfaces','readOnlyRoot','ramWorkspace','noSwap','boundedMemory','boundedPids','boundedCPU']
export const validIsolation=value=>!!value&&typeof value==='object'&&Object.keys(value).length===isolationKeys.length&&isolationKeys.every(k=>value[k]===true)
