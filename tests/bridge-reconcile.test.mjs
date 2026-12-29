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
test('match remains candidate only',async()=>{const r=await run(await pair());assert.equal(r.status,'MATCH_CANDIDATE');assert.equal(r.identityVerified,false);assert.equal(r.releaseAllowed,false);assert.equal(r.observations.length,2)})
test('conflict preserves both values',async()=>{const r=await run(await pair('0012','12'));assert.equal(r.status,'CONFLICT');assert.deepEqual(r.observations.map(x=>x.value),['12','0012'])})
test('foreign tenant rejected',async()=>assert.rejects(run([await source('sap','1'),await source('excel','1',{...scope,clientId:'other'})]),/SCOPE_OR_REVISION/))
test('mixed revision rejected',async()=>assert.rejects(run([await source('sap','1'),await source('excel','1',scope,2)]),/SCOPE_OR_REVISION/))
test('duplicate connector rejected',async()=>{const a=await source('sap','1');await assert.rejects(run([a,a]),/DUPLICATE/)})
test('tampered source rejected',async()=>{const s=await pair();s[0].record.CustomerID='2';await assert.rejects(run(s),/SOURCE_MISMATCH/)})
test('authorization revoked during comparison',async()=>{let n=0;await assert.rejects(reconcileCustomers(await pair(),{authorize:async s=>({...s,revision:++n})}),/SCOPE_CHANGED/)})
test('deterministic result across input order',async()=>{const s=await pair();assert.deepEqual(await run(s),await run(s.reverse()))})
test('single source rejected',async()=>assert.rejects(run([await source('sap','1')]),/SOURCE_COUNT/))
test('missing authorizer rejected',async()=>assert.rejects(reconcileCustomers(await pair()),/AUTHORIZER_REQUIRED/))
