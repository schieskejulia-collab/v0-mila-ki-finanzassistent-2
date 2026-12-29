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
test('question retains conflict',async()=>{const q=await make().request(await pair('1','2'));assert.equal(q.status,'CONFLICT');assert.equal(q.releaseAllowed,false)})
test('decision cannot release or verify identity',async()=>{const a=make(),s=await pair(),q=await a.request(s);const d=await a.decide(q.id,s,decision);assert.equal(d.releaseAllowed,false);assert.equal(d.identityVerified,false);assert.equal(d.execution,'not_executed')})
test('changed source invalidates question',async()=>{const a=make(),q=await a.request(await pair());await assert.rejects(a.decide(q.id,await pair('2','3'),decision),/STALE/)})
test('unauthorized reviewer denied',async()=>{const a=make(async()=>false),s=await pair(),q=await a.request(s);await assert.rejects(a.decide(q.id,s,decision),/DENIED/)})
test('replay denied',async()=>{const a=make(),s=await pair(),q=await a.request(s);await a.decide(q.id,s,decision);await assert.rejects(a.decide(q.id,s,decision),/CONSUMED/)})
test('parallel decisions only one succeeds',async()=>{const a=make(),s=await pair(),q=await a.request(s);const r=await Promise.allSettled([a.decide(q.id,s,decision),a.decide(q.id,s,decision)]);assert.equal(r.filter(x=>x.status==='fulfilled').length,1)})
test('unknown observation denied',async()=>{const a=make(),s=await pair(),q=await a.request(s);await assert.rejects(a.decide(q.id,s,{...decision,connectorId:'fake'}),/UNKNOWN_OBSERVATION/)})
test('missing reason denied',async()=>{const a=make(),s=await pair(),q=await a.request(s);await assert.rejects(a.decide(q.id,s,{...decision,reason:''}),/INVALID/)})
test('returned question mutation cannot alter stored question',async()=>{const a=make(),s=await pair(),q=await a.request(s);q.observations.length=0;assert.equal((await a.decide(q.id,s,decision)).choice,'continue_review')})
test('rejection does not execute',async()=>{const a=make(),s=await pair(),q=await a.request(s);assert.equal((await a.decide(q.id,s,{...decision,choice:'reject'})).execution,'not_executed')})
