import test from 'node:test'
import assert from 'node:assert/strict'
import {readFile,mkdtemp,rm} from 'node:fs/promises'
import {tmpdir} from 'node:os'
import {join,resolve} from 'node:path'
import {makeWorkerGateway} from '../worker/petraplan/host/gateway.mjs'
import {argsFor} from '../worker/petraplan/host/isolated-launch.mjs'
import {inspectLocalInvoice,sha256} from '../lib/petraplan/petraplan-local-runner.mjs'
import {captureRequestProof,makeCaptureArtifact,inspectSharedCapture} from '../worker/petraplan/engine/scripts/invoice-worker/shared-capture-protocol.mjs'
const key='a'.repeat(64),ck='b'.repeat(64),image='sha256:'+'1'.repeat(64)
const pdf=Buffer.from('%PDF-1.7')
function request(){
 const p=captureRequestProof(ck,pdf)
 return new Request('https://worker.example.invalid/v1/capture',{method:'POST',body:pdf,headers:{
 'content-type':'application/octet-stream','content-length':String(pdf.length),'x-petraplan-timestamp':p.ts,'x-petraplan-nonce':p.nonce,'x-petraplan-input-sha256':p.hash,'x-petraplan-signature':p.signature}})
}
test('PDF capture host is separately opt-in and only server selects fixed hybrid mode',async()=>{
 let calls=0
 const c={key:ck,image,allowHash:()=>true,inspect:async()=>{calls++;return {success:false}}}
 const check=()=>assert.fail('wrong mode')
 assert.equal((await makeWorkerGateway({key,inspect:check,capture:c})(request())).status,415)
 assert.equal(calls,0)
 const gateway=makeWorkerGateway({key,inspect:check,capture:{...c,allowPdf:true}})
 assert.equal((await gateway(request())).status,503);assert.equal(calls,1)
 assert.throws(()=>makeWorkerGateway({key,inspect:check,capture:{...c,allowPdf:'true'}}))
 const name='mila-petra-'+'c'.repeat(32)
 assert.deepEqual(argsFor(image,name,'capture-hybrid'),[...argsFor(image,name),'capture-hybrid'])
 assert.throws(()=>argsFor(image,name,'--privileged'))
 await assert.rejects(inspectSharedCapture(pdf,{key:ck,image,endpoint:'https://worker.example.invalid/v1/capture'},{fetcher:()=>assert.fail('PDF client disabled')}))
});
const engine=process.env.TEST_PETRAPLAN_ROOT,python=process.env.TEST_PETRAPLAN_PYTHON
test('actual archived PDF exact attachment is retained only for capture; missing validators stop artifact export',{skip:!engine||!python},async()=>{
 const dir=await mkdtemp(join(tmpdir(),'hybrid-capture-fixture-'))
 try{
   const bytes=await readFile(new URL('../worker/petraplan/fixtures/valid-xrechnung.pdf',import.meta.url));
   const pins=JSON.parse(await readFile(new URL('../worker/petraplan/fixtures/sha256.json',import.meta.url)))
   assert.equal(sha256(bytes),pins['valid-xrechnung.pdf'])
   const config={engineRoot:resolve(engine),resources:dir,python}
   const summary=await inspectLocalInvoice(bytes,config)
   assert.equal(summary.status,'BLOCKED');assert.equal(summary.evidence,undefined)
   const capture=await inspectLocalInvoice(bytes,{...config,captureEvidence:true})
   assert.equal(capture.status,'BLOCKED');assert.ok(Buffer.isBuffer(capture.evidence.invoiceBytes))
   const r=JSON.parse(capture.evidence.reportBytes)
   assert.equal(sha256(capture.evidence.invoiceBytes),r.projection.sourceSha256)
   assert.equal(sha256(bytes),r.pdfEvidence.pdfSha256)
   assert.equal(capture.evidence.kositBytes,null);assert.throws(()=>makeCaptureArtifact(bytes,capture))
 }finally{await rm(dir,{recursive:true,force:true})}
})
