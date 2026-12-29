import {test} from 'node:test'
import assert from 'node:assert/strict'
import {randomBytes} from 'node:crypto'
import {createBridgeAudit} from '../lib/mila-core/bridge-audit.mjs'
import {signBridgeCheckpoint,verifyBridgeCheckpoint} from '../lib/mila-core/bridge-checkpoint.mjs'
const key=randomBytes(32), tenant='c';const record={id:'q',revision:1};
function fixture(){const a=createBridgeAudit();a.append('A',record);return a}
test('valid checkpoint and extension',()=>{const a=fixture(),c=signBridgeCheckpoint(a.snapshot(),tenant,key);assert.ok(verifyBridgeCheckpoint(a.snapshot(),c,tenant,key));a.append('B',record);assert.ok(verifyBridgeCheckpoint(a.snapshot(),c,tenant,key))})
test('rewritten valid chain rejected',()=>{const a=fixture(),c=signBridgeCheckpoint(a.snapshot(),tenant,key),b=createBridgeAudit();b.append('X',record);assert.equal(verifyBridgeCheckpoint(b.snapshot(),c,tenant,key),false)})
test('rollback rejected',()=>{const a=fixture(),old=a.snapshot();a.append('B',record);assert.equal(verifyBridgeCheckpoint(old,signBridgeCheckpoint(a.snapshot(),tenant,key),tenant,key),false)})
test('wrong key and tenant rejected',()=>{const a=fixture(),c=signBridgeCheckpoint(a.snapshot(),tenant,key);assert.equal(verifyBridgeCheckpoint(a.snapshot(),c,tenant,randomBytes(32)),false);assert.equal(verifyBridgeCheckpoint(a.snapshot(),c,'other',key),false)})
test('forged checkpoint rejected',()=>{const a=fixture(),c=signBridgeCheckpoint(a.snapshot(),tenant,key);assert.equal(verifyBridgeCheckpoint(a.snapshot(),{...c,sequence:0},tenant,key),false)})

test('strict checkpoint rejects unsigned extension',async()=>{const {verifyExactBridgeCheckpoint}=await import('../lib/mila-core/bridge-checkpoint.mjs');const a=fixture(),c=signBridgeCheckpoint(a.snapshot(),tenant,key);assert.ok(verifyExactBridgeCheckpoint(a.snapshot(),c,tenant,key));a.append('B',record);assert.equal(verifyExactBridgeCheckpoint(a.snapshot(),c,tenant,key),false);assert.ok(verifyExactBridgeCheckpoint(a.snapshot(),signBridgeCheckpoint(a.snapshot(),tenant,key),tenant,key))})
