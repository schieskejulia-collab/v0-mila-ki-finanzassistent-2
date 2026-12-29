import {test} from 'node:test'
import assert from 'node:assert/strict'
import {mkdtempSync,rmSync} from 'node:fs'
import {tmpdir} from 'node:os'
import {join} from 'node:path'
import {DatabaseSync} from 'node:sqlite'
import {openBridgeAudit} from '../lib/mila-core/bridge-audit-sqlite.mjs'
const record={id:'q',scope:{clientId:'c'},revision:1}
function fixture(t){const dir=mkdtempSync(join(tmpdir(),'bridge-audit-'));t.after(()=>rmSync(dir,{recursive:true,force:true}));return join(dir,'audit.db')}
test('audit survives reopen',t=>{const p=fixture(t);let a=openBridgeAudit(p,'c');a.append('QUESTION_CREATED',record);const expected=a.snapshot();a.close();a=openBridgeAudit(p,'c');assert.deepEqual(a.snapshot(),expected);a.close()})
test('wrong tenant rejected',t=>{const p=fixture(t);const a=openBridgeAudit(p,'c');assert.throws(()=>a.append('QUESTION_CREATED',{...record,scope:{clientId:'other'}}),/TENANT_MISMATCH/);a.close();assert.throws(()=>openBridgeAudit(p,'other'),/TENANT_MISMATCH/)})
test('two handles preserve sequence',t=>{const p=fixture(t);const a=openBridgeAudit(p,'c'),b=openBridgeAudit(p,'c');a.append('A',record);b.append('B',record);assert.equal(a.snapshot().entries.length,2);a.close();b.close()})
test('deleted entry detected on reopen',t=>{const p=fixture(t);const a=openBridgeAudit(p,'c');a.append('A',record);a.close();const db=new DatabaseSync(p);db.exec('DELETE FROM evidence');db.close();assert.throws(()=>openBridgeAudit(p,'c'),/AUDIT_INTEGRITY_FAILURE/)})
