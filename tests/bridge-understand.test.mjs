import {test} from 'node:test'
import assert from 'node:assert/strict'
import {createHash} from 'node:crypto'
import {createBridgeConnectorRegistry} from '../lib/mila-core/bridge-connect.mjs'
import {understandCustomer} from '../lib/mila-core/bridge-understand.mjs'
const scope={actorId:'u',clientId:'c',caseId:'a',documentId:'d'}
async function envelope(id,record,blocked=false){const r=createBridgeConnectorRegistry({authorize:async s=>({...s,revision:1})});r.register({id,mode:'read-only',read:async()=>({scope,sourceSha256:createHash('sha256').update(JSON.stringify(record)).digest('hex'),status:blocked?'BLOCKED':'READY_FOR_REVIEW',blockerCodes:blocked?['INVALID_SOURCE']:[],requiresApproval:true,releaseAllowed:false})});return r.connect(id,scope)}
for(const [id,field] of [['sap','CustomerID'],['excel','Kundennummer'],['crm','client_id']]) test(id+' maps with provenance',async()=>{const record={[field]:'0012'};const r=understandCustomer(await envelope(id,record),record);assert.equal(r.fields.customerId.value,'0012');assert.equal(r.fields.customerId.provenance.sourceField,field);assert.equal(r.releaseAllowed,false)})
test('changed record rejected',async()=>{const e=await envelope('sap',{CustomerID:'1'});assert.throws(()=>understandCustomer(e,{CustomerID:'2'}),/SOURCE_MISMATCH/)})
test('changed envelope rejected',async()=>{const record={CustomerID:'1'};const e=await envelope('sap',record);e.revision=2;assert.throws(()=>understandCustomer(e,record),/INVALID_ENVELOPE/)})
test('unknown mapping rejected',async()=>{const r={CustomerID:'1'};const e=await envelope('other',r);assert.throws(()=>understandCustomer(e,r),/MAPPING_REQUIRED/)})
test('numeric identifiers rejected',async()=>{const r={CustomerID:12};const e=await envelope('sap',r);assert.throws(()=>understandCustomer(e,r),/INVALID_CUSTOMER_ID/)})
test('blocked source rejected',async()=>{const r={CustomerID:'1'};const e=await envelope('sap',r,true);assert.throws(()=>understandCustomer(e,r),/SOURCE_BLOCKED/)})
