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
import {verifyBridgeAudit} from '../lib/mila-core/bridge-audit.mjs'
test('end to end two sources through all six stages',async()=>{const {a,s,q}=await setup();await a.act(q.id,s);const {entries,head}=a.auditSnapshot();assert.deepEqual(entries.map(e=>e.type),['QUESTION_CREATED','DECISION_RECORDED','INTERNAL_REVIEW_CREATED']);assert.ok(entries.every(e=>e.questionId===q.id));assert.ok(verifyBridgeAudit(entries,head))})
test('tampering detected',async()=>{const {a}=await setup();const {entries,head}=a.auditSnapshot();entries[0].revision=99;assert.equal(verifyBridgeAudit(entries,head),false)})
test('truncation detected with original head',async()=>{const {a}=await setup();const {entries,head}=a.auditSnapshot();assert.equal(verifyBridgeAudit(entries.slice(0,1),head),false)})
test('snapshot mutation does not alter internal chain',async()=>{const {a}=await setup();a.auditSnapshot().entries[0].type='fake';const {entries,head}=a.auditSnapshot();assert.ok(verifyBridgeAudit(entries,head));assert.equal(entries[0].type,'QUESTION_CREATED')})
test('rejected decision creates no task evidence',async()=>{const {a,s,q}=await setup(make(),{...decision,choice:'reject'});await assert.rejects(a.act(q.id,s));assert.equal(a.auditSnapshot().entries.length,2)})
