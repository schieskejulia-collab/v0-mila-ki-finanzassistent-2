import {test} from 'node:test'
import assert from 'node:assert/strict'
import {readFileSync} from 'node:fs'
import {execFileSync} from 'node:child_process'
import {resolve} from 'node:path'
import {assessBusiness} from '../lib/mila-core/petraplan-business-policy.mjs'
import {digest} from '../lib/mila-core/bridge-anchor-protocol.mjs'
import {sha256} from '../lib/mila-core/petraplan-local-runner.mjs'
const reference=JSON.parse(readFileSync(new URL('../fixtures/reference.json',import.meta.url)))
const base=readFileSync(new URL('../fixtures/synthetic-ubl.xml',import.meta.url))
const python=process.env.TEST_PETRAPLAN_PYTHON,root=resolve(process.env.TEST_PETRAPLAN_ROOT)
const loadEntity=async(id,kind)=>({id,kind,name:kind==='contact'?reference.suppliers[0].name:reference.orders[0].projectName})
async function run(bytes,{reservations=[],resolutionContext=null,documentContext=null,proofId='11111111-1111-4111-8111-111111111111'}={}){
 const projection=JSON.parse(execFileSync(python,['-c','import json,sys; from backend.ingestion.invoice import project_invoice; print(json.dumps(project_invoice(sys.stdin.buffer.read())))'],{cwd:root,input:bytes,maxBuffer:8*1024*1024}).toString())
 const inputSha256=sha256(bytes),reportBytes=Buffer.from(JSON.stringify({projection,inputSha256}))
 return assessBusiness({reportBytes,inputSha256,reportSha256:sha256(reportBytes),technicalStatus:'READY_FOR_REVIEW',reference,reservations,proofId,loadEntity,resolutionContext,documentContext})
}
const revised=refs=>Buffer.from(base.toString().replace('E2E-INV-UBL</cbc:ID>','E2E-INV-UBL-R1</cbc:ID>').replace('</cac:OrderReference>','</cac:OrderReference>'+refs.map(n=>'<cac:BillingReference><cac:InvoiceDocumentReference><cbc:ID>'+n+'</cbc:ID></cac:InvoiceDocumentReference></cac:BillingReference>').join('')))
test('V0.16 UBL exact namespace predecessor reference permits only the authorized replacement; multiple references remain blocked (policy-level)',async()=>{
 const original=await run(base);assert.equal(original.summary.status,'MATCHED',JSON.stringify(original.summary))
 const r={...original.summary,proofId:'11111111-1111-4111-8111-111111111111',caseId:'old-case',documentId:'old-doc'}
 const doc={caseId:'new-case',documentId:'new-doc',bindingSha256:'c'.repeat(64)}
 for(const refs of [['E2E-INV-UBL'],['E2E-INV-UBL','SECOND-REFERENCE'],['NOT-THE-OLD-INVOICE'],[]]){
  const bytes=revised(refs)
  const plan={referenceSha256:digest(reference),orderKey:r.orderKey,sourceSupplierId:reference.suppliers[0].id,sourceNumber:'E2E-INV-UBL',sourceProofId:r.proofId,target:{...doc,inputSha256:sha256(bytes)}}
  if(refs.length===1&&refs[0]==='E2E-INV-UBL'){
   const ordinary=await run(bytes,{reservations:[r],documentContext:{...doc,documentId:'unselected-doc'},proofId:'22222222-2222-4222-8222-222222222222'})
   assert.ok(ordinary.summary.codes.includes('ORDER_ALREADY_REFERENCED'))
  }
  const out=await run(bytes,{reservations:[r],resolutionContext:{kind:'target',source:r,change:{plan,planSha256:digest(plan)}},documentContext:doc,proofId:'22222222-2222-4222-8222-222222222222'})
  if(refs.length===1&&refs[0]==='E2E-INV-UBL')assert.equal(out.summary.status,'MATCHED',JSON.stringify(out.summary))
  else assert.ok(out.summary.codes.includes('CORRECTION_BINDING_CONFLICT'),JSON.stringify(out.summary))
 }
})
