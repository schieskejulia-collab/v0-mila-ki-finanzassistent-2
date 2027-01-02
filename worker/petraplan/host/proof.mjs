// CI only, synthetic PDF, real Docker and loopback transport, no production secrets.
import assert from 'node:assert/strict'
import {spawn} from 'node:child_process'
import {randomBytes} from 'node:crypto'
import {readFile} from 'node:fs/promises'
import {inspectRemoteInvoice} from '../../../lib/petraplan/remote-worker-client.mjs'
import {sha256} from '../../../lib/petraplan/petraplan-local-runner.mjs'
import {inspectSharedCapture,boundedCaptureBody,CAPTURE_LIMIT,validateCaptureArtifact} from '../engine/scripts/invoice-worker/shared-capture-protocol.mjs'
const image=process.env.CI_PETRAPLAN_IMAGE_ID
assert.match(image??'',/^sha256:[a-f0-9]{64}$/)
const key=randomBytes(32).toString('hex'),captureKey=randomBytes(32).toString('hex')
const child=spawn(process.execPath,[new URL('./server.mjs',import.meta.url).pathname],{stdio:'ignore',env:{PATH:process.env.PATH,HOME:process.env.HOME,MILA_WORKER_IMAGE_ID:image,MILA_WORKER_KEY:key,MILA_WORKER_GATEWAY_ENABLED:'1',MILA_WORKER_MODE:'fixture',PETRAPLAN_CAPTURE_ENABLED:'1',PETRAPLAN_CAPTURE_KEY:captureKey,PETRAPLAN_CAPTURE_PDF_ENABLED:'1'}})
const loopback='http://127.0.0.1:8787/v1/check'
try{
  let running=false
  for(let i=0;i<30;i++){
    try{const r=await fetch(loopback,{signal:AbortSignal.timeout(300)});running=r.status===404;if(running)break}catch{}
    await new Promise(r=>setTimeout(r,200))
  }
  assert.ok(running,'loopback gateway unavailable')
  const bytes=await readFile(new URL('../fixtures/valid-xrechnung.pdf',import.meta.url))
  const unauth=await fetch(loopback,{method:'POST',body:bytes,headers:{'content-type':'application/octet-stream'}})
  assert.equal(unauth.status,401)
  await assert.rejects(inspectRemoteInvoice(Buffer.from('<Invoice/>'),{endpoint:loopback,key},{fetcher:(_url,options)=>fetch(loopback,options)}),/REMOTE_WORKER_UNAVAILABLE/)
  const result=await inspectRemoteInvoice(bytes,{fixtureOnly:true,endpoint:'https://test.example.invalid/v1/check',key},{fetcher:(_url,options)=>fetch(loopback,options)})
  assert.equal(result.inputSha256,sha256(bytes));assert.equal(result.status,'READY_FOR_REVIEW')
  assert.equal(result.pdfaAccepted,true);assert.equal(result.hybridMatched,true);assert.equal(result.technicalAccepted,true)
  assert.equal(result.releaseAllowed,false);assert.equal(result.requiresApproval,true)
  const conflict=await readFile(new URL('../fixtures/visible-amount-conflict.pdf',import.meta.url))
  const blocked=await inspectRemoteInvoice(conflict,{endpoint:loopback,key,fixtureOnly:true},{fetcher:(_url,options)=>fetch(loopback,options)})
  assert.equal(blocked.inputSha256,sha256(conflict));assert.equal(blocked.status,'BLOCKED');assert.equal(blocked.hybridMatched,false)
  assert.ok(blocked.blockerCodes.includes('PDF_XML_PAYABLE_DIFFERENT'));assert.equal(blocked.releaseAllowed,false)
  const manifest=JSON.parse(await readFile(new URL('../engine/tests/invoice-resources.json',import.meta.url)))
  const captureUrl='http://127.0.0.1:8787/v1/capture'
  const config={endpoint:'https://test.example.invalid/v1/capture',key:captureKey,image}
  const fetcher=(_url,options)=>fetch(captureUrl,options)
  for(const name of ['0114-ubl.xml','0114-uncefact.xml']){
    const fixture=manifest.inputs.find(i=>i.filename===name)
    const response=await fetch(fixture.url,{signal:AbortSignal.timeout(45_000)})
    assert.equal(response.status,200)
    const xml=await boundedCaptureBody(response.body,CAPTURE_LIMIT)
    assert.equal(sha256(xml),fixture.sha256)
    // Prove both modes against the very same immutable image. The fixture
    // gateway retains Mila's existing two-PDF summary allowlist.
    const {launchIsolated}=await import('./isolated-launch.mjs')
    const summary=await launchIsolated(xml,image)
    const capture=await inspectSharedCapture(xml,config,{fetcher})
    assert.equal(summary.success,true);assert.equal(summary.releaseAllowed,false)
    assert.equal(summary.data.inputSha256,capture.result.sourceSha256)
    assert.equal(summary.data.status,capture.result.decision.status)
    assert.equal(summary.data.technicalAccepted,capture.result.technicalEvidence.accepted)
    // KoSIT reports contain runtime timestamps, so do not equate reports from
    // distinct executions; validate each against its own source and report.
    assert.equal(capture.result.technicalEvidence.reportSha256,sha256(capture.report))
    assert.equal(capture.result.decision.releaseAllowed,false)
    assert.equal(summary.artifact,undefined);assert.equal(summary.data.evidence,undefined)
    assert.equal(capture.result.technicalEvidence.accepted,true)
    if(name==='0114-ubl.xml'){
      const source=xml.toString('utf8')
      const bad=Buffer.from(source.replace(/(<(?:[\w.-]+:)?PayableAmount\b[^>]*>)[^<]+(<\/[^>]*PayableAmount>)/,(_m,open,close)=>open+'999999.99'+close))
      assert.notEqual(sha256(bad),sha256(xml),'fixture payable perturbation required')
      // Local CI mode only: the external fixture gate rejects modified XML.
      const badResult=await launchIsolated(bad,image,'capture-xml')
      assert.equal(badResult.success,true)
      assert.equal(badResult.artifact.result.sourceSha256,sha256(bad))
      assert.equal(badResult.artifact.result.decision.status,'BLOCKED')
      assert.equal(badResult.artifact.result.decision.releaseAllowed,false)
      assert.equal(badResult.artifact.result.technicalEvidence.accepted,false)
      await assert.rejects(inspectSharedCapture(bad,config,{fetcher}))
    }
  }
  await assert.rejects(inspectSharedCapture(Buffer.from('<Invoice/>'),config,{fetcher}))
  const pins=JSON.parse(await readFile(new URL('../fixtures/sha256.json',import.meta.url)))
  const pdfConfig={...config,allowPdf:true}
  for(const [name,summary] of [['valid-xrechnung.pdf',result],['visible-amount-conflict.pdf',blocked]]){
    const original=await readFile(new URL('../fixtures/'+name,import.meta.url))
    assert.equal(sha256(original),pins[name])
    // Exact bytes are returned from the existing isolated parser, with BOTH
    // real original validator reports, bound to the same original document.
    const capture=await inspectSharedCapture(original,pdfConfig,{fetcher})
    const r=capture.result,h=r.strictHybrid
    assert.deepEqual(capture.pdf,original)
    assert.equal(r.sourceSha256,sha256(capture.invoice))
    assert.equal(r.pdfComparison.xmlSha256,r.sourceSha256)
    assert.equal(r.pdfComparison.pdfSha256,sha256(original))
    assert.equal(r.technicalEvidence.reportSha256,sha256(capture.report))
    assert.equal(h.pdfaEvidence.reportSha256,sha256(Buffer.from(h.reportBase64,'base64')))
    assert.equal(h.pdfaEvidence.accepted,summary.pdfaAccepted)
    assert.equal(h.hybridEvidence.status,summary.hybridMatched?'MATCHED':'BLOCKED')
    assert.equal(r.decision.status,summary.status)
    assert.equal(r.decision.releaseAllowed,false);assert.equal(h.manualVisualConfirmationRequired,true)
  }
  const {launchIsolated}=await import('./isolated-launch.mjs')
  const ordinary=await readFile(new URL('../fixtures/ordinary-pdf-with-xml.pdf',import.meta.url))
  assert.equal(sha256(ordinary),pins['ordinary-pdf-with-xml.pdf'])
  const negative=validateCaptureArtifact(ordinary,(await launchIsolated(ordinary,image,'capture-hybrid')).artifact)
  assert.equal(negative.result.decision.status,'BLOCKED')
  assert.equal(negative.result.strictHybrid.pdfaEvidence.accepted,false)
  assert.equal(negative.result.strictHybrid.pdfaEvidence.code,'PDFA_NOT_COMPLIANT')
  assert.equal(negative.result.decision.releaseAllowed,false)
  await assert.rejects(inspectSharedCapture(ordinary,pdfConfig,{fetcher}))
  const malformed=await readFile(new URL('../fixtures/no-xml.pdf',import.meta.url))
  await assert.rejects(launchIsolated(malformed,image,'capture-hybrid'))
  console.log('Strict PDF capture: valid, visual conflict, noncompliant PDF/A and missing XML counterchecks passed; exact embedded XML and both real validator proof hashes checked.')
  console.log('Dual-mode shared image XML capture and summary verified; no database or release authority.')
  console.log('Signed loopback gateway + immutable image + real KoSIT/veraPDF/OCR: passed; no release authority.')
}finally{child.kill('SIGTERM')}
