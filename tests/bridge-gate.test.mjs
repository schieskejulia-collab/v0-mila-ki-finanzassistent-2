import {test} from 'node:test'
import assert from 'node:assert/strict'
import {openBridgeAudit} from '../lib/mila-core/bridge-audit-sqlite.mjs'
import {signBridgeCheckpoint} from '../lib/mila-core/bridge-checkpoint.mjs'
import {mkdtempSync,rmSync} from 'node:fs'
import {tmpdir} from 'node:os'
import {join} from 'node:path'
function fixture(t){const dir=mkdtempSync(join(tmpdir(),'gate-'));t.after(()=>rmSync(dir,{recursive:true,force:true}));const key=Buffer.alloc(32,7);let cp=signBridgeCheckpoint({entries:[],head:'0'.repeat(64)},'c',key);let deny=false;const anchor={read:()=>cp,compareAndSet:(tenant,old,next)=>{if(deny||old.mac!==cp?.mac)return false;cp=next;return true}};return {open:()=>openBridgeAudit(join(dir,'db'),'c',{key,anchor}),set:v=>{cp=v},deny:()=>{deny=true},read:()=>cp}}
const q={id:'q',scope:{clientId:'c'},revision:1}
test('anchored append and reopen',t=>{const f=fixture(t),a=f.open();a.append('QUESTION_CREATED',q);a.close();const b=f.open();assert.equal(b.getState('q','pending').id,'q');assert.equal(f.read().sequence,1);b.close()})
test('missing anchor blocks opening',t=>{const f=fixture(t);f.set(null);assert.throws(f.open,/GATE_DENIED/)})
test('stale anchor blocks reads and writes',t=>{const f=fixture(t),old=f.read(),a=f.open();a.append('QUESTION_CREATED',q);f.set(old);assert.throws(()=>a.snapshot(),/GATE_DENIED/);assert.throws(()=>a.append('QUESTION_CREATED',{...q,id:'r'}),/GATE_DENIED/);a.close()})
test('anchor refusal rolls back state and evidence',t=>{const f=fixture(t),a=f.open();f.deny();assert.throws(()=>a.append('QUESTION_CREATED',q),/UPDATE_DENIED/);assert.equal(a.snapshot().entries.length,0);assert.equal(a.getState('q','pending'),undefined);a.close()})
