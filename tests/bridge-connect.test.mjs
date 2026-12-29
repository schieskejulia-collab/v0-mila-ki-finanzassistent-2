import { test } from 'node:test'
import assert from 'node:assert/strict'
import { createBridgeConnectorRegistry, createPetraPlanConnector } from '../lib/mila-core/bridge-connect.mjs'
const scope = {actorId:'u',clientId:'c',caseId:'a',documentId:'d'}
const valid = {scope,sourceSha256:'a'.repeat(64),status:'READY_FOR_REVIEW',blockerCodes:[],requiresApproval:true,releaseAllowed:false}
function setup(result=valid, authorize=async s=>({...s,revision:1})) { const registry=createBridgeConnectorRegistry({authorize}); registry.register({id:'demo',mode:'read-only',read:async()=>result}); return registry }
test('read only envelope and digest',async()=>{const r=await setup().connect('demo',scope); assert.equal(r.releaseAllowed,false);assert.equal(r.execution,'not_executed');assert.match(r.envelopeSha256,/^[a-f0-9]{64}$/)})
test('unknown connector',async()=>assert.rejects(setup().connect('other',scope),/UNKNOWN/))
test('foreign tenant before read',async()=>assert.rejects(setup(valid,async s=>({...s,clientId:'other',revision:1})).connect('demo',scope),/DENIED/))
test('foreign result',async()=>assert.rejects(setup({...valid,scope:{...scope,clientId:'other'}}).connect('demo',scope),/INVALID_CONNECTOR_RESULT/))
test('release claim rejected',async()=>assert.rejects(setup({...valid,releaseAllowed:true}).connect('demo',scope),/INVALID_CONNECTOR_RESULT/))
test('revision changes during read',async()=>{let revision=0;await assert.rejects(setup(valid,async s=>({...s,revision:++revision})).connect('demo',scope),/SCOPE_CHANGED/)})
test('missing revision',async()=>assert.rejects(setup(valid,async s=>s).connect('demo',scope),/DENIED/))
test('blocked result retained',async()=>assert.equal((await setup({...valid,status:'BLOCKED',blockerCodes:['INVALID_XML']}).connect('demo',scope)).status,'BLOCKED'))
test('duplicate and write adapter rejected',()=>{const r=setup();assert.throws(()=>r.register({id:'demo',mode:'read-only',read(){}}));assert.throws(()=>r.register({id:'write',mode:'write',read(){}}))})
test('PetraPlan preview adapter contract',async()=>{const r=createBridgeConnectorRegistry({authorize:async s=>({...s,revision:1})});r.register(createPetraPlanConnector({requestForScope:async s=>s,preview:async s=>Response.json({success:true,preview:true,...s,assignmentRevision:'1',audit:{actorId:s.actorId,persisted:false},handoffReady:false,execution:'not_executed',data:{...valid,inputSha256:valid.sourceSha256,reportSha256:'b'.repeat(64),kositReportSha256:'c'.repeat(64),resourceVerification:true,technicalAccepted:true,manualVisualConfirmationRequired:false}})}));assert.equal((await r.connect('petraplan',scope)).connectorId,'petraplan')})
