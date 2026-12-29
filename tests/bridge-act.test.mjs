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
test('ACT creates internal review only',async()=>{const {a,s,q,d}=await setup();const t=await a.act(q.id,s);assert.equal(t.type,'INTERNAL_REVIEW');assert.equal(t.releaseAllowed,false);assert.equal(t.execution,'not_executed');assert.equal(t.decisionSha256,d.decisionSha256)})
test('ACT rejects unknown decision',async()=>{await assert.rejects(make().act('fake',await pair()),/UNKNOWN/)})
test('ACT rejects rejected decision',async()=>{const {a,s,q}=await setup(make(),{...decision,choice:'reject'});await assert.rejects(a.act(q.id,s),/REJECTED/)})
test('ACT rejects changed source',async()=>{const {a,q}=await setup();await assert.rejects(a.act(q.id,await pair('2','3')),/STALE/)})
test('ACT rejects replay',async()=>{const {a,s,q}=await setup();await a.act(q.id,s);await assert.rejects(a.act(q.id,s),/CONSUMED/)})
test('ACT concurrent calls create one task',async()=>{const {a,s,q}=await setup();const r=await Promise.allSettled([a.act(q.id,s),a.act(q.id,s)]);assert.equal(r.filter(x=>x.status==='fulfilled').length,1)})
test('ACT rechecks reviewer',async()=>{let allowed=true;const {a,s,q}=await setup(make(async()=>allowed));allowed=false;await assert.rejects(a.act(q.id,s),/DENIED/)})
test('ACT ignores mutated returned decision',async()=>{const {a,s,q,d}=await setup();d.connectorId='fake';d.releaseAllowed=true;const t=await a.act(q.id,s);assert.equal(t.connectorId,'sap');assert.equal(t.releaseAllowed,false)})
