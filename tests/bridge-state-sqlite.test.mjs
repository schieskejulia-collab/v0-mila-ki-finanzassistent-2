import {test} from 'node:test'
import assert from 'node:assert/strict'
import {createHash} from 'node:crypto'
import {createBridgeConnectorRegistry} from '../lib/mila-core/bridge-connect.mjs'
import {reconcileCustomers} from '../lib/mila-core/bridge-reconcile.mjs'
const scope={actorId:'u',clientId:'c',caseId:'a',documentId:'d'}
const authorize=async s=>({...s,revision:1})
async function source(id,value,s=scope,rev=1){const record={[id==='sap'?'CustomerID':'Kundennummer']:value};const r=createBridgeConnectorRegistry({authorize:async x=>({...x,revision:rev})});r.register({id,mode:'read-only',read:async()=>({scope:s,sourceSha256:createHash('sha256').update(JSON.stringify(record)).digest('hex'),status:'READY_FOR_REVIEW',blockerCodes:[],requiresApproval:true,releaseAllowed:false})});return {record,envelope:await r.connect(id,s)}}
const pair=async(a='0012',b='0012')=>[await source('sap',a),await source('excel',b)]
const run=s=>reconcileCustomers(s,{authorize})
import {createBridgeAsk} from '../lib/mila-core/bridge-ask.mjs'
const make=(review=async()=>true)=>createBridgeAsk({authorize,authorizeReviewer:review})
const decision={reviewerId:'reviewer',choice:'continue_review',reason:'check original',connectorId:'sap'}
async function setup(a=make(),choice=decision){const s=await pair(),q=await a.request(s);const d=await a.decide(q.id,s,choice);return {a,s,q,d}}
import {openBridgeAudit} from '../lib/mila-core/bridge-audit-sqlite.mjs'
import {mkdtempSync,rmSync} from 'node:fs'
import {tmpdir} from 'node:os'
import {join} from 'node:path'
import {DatabaseSync} from 'node:sqlite'
function fixture(t){const dir=mkdtempSync(join(tmpdir(),'bridge-state-'));t.after(()=>rmSync(dir,{recursive:true,force:true}));const path=join(dir,'state.db');return {path,open(){const audit=openBridgeAudit(path,'c');return {audit,a:createBridgeAsk({authorize,authorizeReviewer:async()=>true,audit})}}}}
test('question decision and task survive restart; replay blocked',async t=>{const f=fixture(t),s=await pair();let {a,audit}=f.open();const q=await a.request(s);audit.close();({a,audit}=f.open());await a.decide(q.id,s,decision);audit.close();({a,audit}=f.open());const task=await a.act(q.id,s);audit.close();({a,audit}=f.open());assert.equal(audit.getState(q.id,'completed').id,task.id);await assert.rejects(a.act(q.id,s),/CONSUMED/);assert.equal(audit.snapshot().entries.length,3);audit.close()})
test('two handles consume decision once',async t=>{const f=fixture(t),x=f.open(),y=f.open(),s=await pair(),q=await x.a.request(s);await x.a.decide(q.id,s,decision);const results=await Promise.allSettled([x.a.act(q.id,s),y.a.act(q.id,s)]);assert.equal(results.filter(r=>r.status==='fulfilled').length,1);assert.equal(x.audit.snapshot().entries.length,3);x.audit.close();y.audit.close()})
test('tampered state rejected',async t=>{const f=fixture(t),x=f.open(),s=await pair(),q=await x.a.request(s);const db=new DatabaseSync(f.path);db.prepare('UPDATE bridge_state SET record=? WHERE id=?').run(JSON.stringify({...q,releaseAllowed:true}),q.id);db.close();await assert.rejects(x.a.decide(q.id,s,decision),/STATE_INTEGRITY_FAILURE/);x.audit.close()})
test('failed transition leaves audit unchanged',async t=>{const f=fixture(t),x=f.open(),s=await pair(),q=await x.a.request(s);assert.throws(()=>x.audit.append('INTERNAL_REVIEW_CREATED',{...q,questionId:q.id}),/CONSUMED/);assert.equal(x.audit.snapshot().entries.length,1);x.audit.close()})
