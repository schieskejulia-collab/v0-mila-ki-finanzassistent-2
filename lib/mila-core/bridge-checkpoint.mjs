import {createHmac,timingSafeEqual} from 'node:crypto'
import {verifyBridgeAudit} from './bridge-audit.mjs'
function validate(tenant,key){if(typeof tenant!=='string'||!tenant.trim()||!Buffer.isBuffer(key)||key.length<32)throw Error('CHECKPOINT_SCOPE_OR_KEY_INVALID')}
const mac=(body,key)=>createHmac('sha256',key).update(JSON.stringify(body)).digest('hex')
// Store the returned checkpoint independently of the audit database.
export function signBridgeCheckpoint(snapshot,tenant,key){
 validate(tenant,key);if(!verifyBridgeAudit(snapshot.entries,snapshot.head))throw Error('AUDIT_INTEGRITY_FAILURE');
 const body={version:1,tenant,sequence:snapshot.entries.length,head:snapshot.head};return {...body,mac:mac(body,key)}
}
export function authenticateBridgeCheckpoint(checkpoint,tenant,key){
 validate(tenant,key);if(!checkpoint||Object.keys(checkpoint).length!==5||checkpoint.version!==1||checkpoint.tenant!==tenant||!Number.isSafeInteger(checkpoint.sequence)||checkpoint.sequence<0||typeof checkpoint.head!=='string'||typeof checkpoint.mac!=='string'||! /^[a-f0-9]{64}$/.test(checkpoint.head)||! /^[a-f0-9]{64}$/.test(checkpoint.mac))return false;
 const {version,sequence,head}=checkpoint;const body={version,tenant,sequence,head};
 return timingSafeEqual(Buffer.from(checkpoint.mac,'hex'),Buffer.from(mac(body,key),'hex'));
}
export function verifyBridgeCheckpoint(snapshot,checkpoint,tenant,key){
 if(!authenticateBridgeCheckpoint(checkpoint,tenant,key))return false;
 const {sequence,head}=checkpoint;
 if(!verifyBridgeAudit(snapshot.entries,snapshot.head)||snapshot.entries.length<sequence)return false;
 return (sequence===0?'0'.repeat(64):snapshot.entries[sequence-1].sha256)===head;
}

// Strict verification for release gates; prefix verification remains useful for recovery.
export function verifyExactBridgeCheckpoint(snapshot,checkpoint,tenant,key){
 return verifyBridgeCheckpoint(snapshot,checkpoint,tenant,key) && snapshot.entries.length===checkpoint.sequence && snapshot.head===checkpoint.head;
}
