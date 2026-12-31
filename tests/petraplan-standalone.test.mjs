import test from 'node:test'
import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import { makeStandaloneInvoiceHandler, isStandaloneLocalEnabled } from '../lib/petraplan/standalone-check.mjs'
import { inspectLocalInvoice, sha256, MAX_INPUT_BYTES } from '../lib/petraplan/petraplan-local-runner.mjs'
import { hasMatchingUploadContent } from '../lib/client-portal-upload.ts'

const xml = Buffer.from('<Invoice xmlns="urn:oasis:names:specification:ubl:schema:xsd:Invoice-2" xmlns:cbc="urn:oasis:names:specification:ubl:schema:xsd:CommonBasicComponents-2"><cbc:ID>TEST</cbc:ID></Invoice>')
const H = 'a'.repeat(64)
const blocked = b => ({ status:'BLOCKED', inputSha256:sha256(b), releaseAllowed:false, requiresApproval:true,
  blockerCodes:['KOSIT_EVIDENCE_MISSING'], technicalAccepted:false, resourceVerification:false, reportSha256:H })
const request = (bytes=xml,mime='application/xml',headers={}) => new Request('http://localhost:3000/api/mila/petraplan/standalone',{
  method:'POST', body:bytes, headers:{'content-type':mime,'x-mila-input-sha256':sha256(bytes),...headers}
})
function mock(options={}) {
  const calls=[]
  let count=0
  const handler=makeStandaloneInvoiceHandler({
    enabled:()=>options.enabled!==false,
    authenticate:async()=>{calls.push('auth'); count++;return {user: options.noAuth ? null : {id:count===2&&options.changed?'other':'synthetic'},error:null}},
    checkContent:hasMatchingUploadContent,
    inspect:async b=>{calls.push('inspect');return options.inspect ? options.inspect(b) : {...blocked(b), secret:'private fake path'}},
  })
  return {handler,calls}
}
test('local explicitly enabled and hosted environments always disabled',()=>{
  const env={NODE_ENV:'development',MILA_PETRAPLAN_STANDALONE_LOCAL:'1'}
  assert.equal(isStandaloneLocalEnabled(env,'http://localhost:3000/api'),true)
  for(const e of [{...env,NODE_ENV:'production'},{...env,NETLIFY:'true'},{...env,CONTEXT:'deploy-preview'},{...env,VERCEL:'1'},{}]) assert.equal(isStandaloneLocalEnabled(e,'http://localhost:3000/api'),false)
  assert.equal(isStandaloneLocalEnabled(env,'https://public.invalid/api'),false)
})
test('disabled and unauthenticated requests never reach parser',async()=>{
  for(const [options,status,calls] of [[{enabled:false},503,[]],[{noAuth:true},401,['auth']]]) {
    const m=mock(options);assert.equal((await m.handler(request())).status,status);assert.deepEqual(m.calls,calls)
  }
})
test('rejects origin, wrong format, inconsistent hash, DTD and oversize before parser',async()=>{
  const m=mock()
  for(const [req,status] of [[request(xml,'application/xml',{origin:'https://other.invalid'}),403],
    [request(xml,'image/png'),415],[request(xml,'application/xml',{'x-mila-input-sha256':H}),409],
    [request(Buffer.from('<!DOCTYPE Invoice><Invoice/>')),415],[request(Buffer.alloc(MAX_INPUT_BYTES+1)),413]]) {
    assert.equal((await m.handler(req)).status,status)
  }
  assert.ok(!m.calls.includes('inspect'))
})
test('bound result is read-only and sanitized; rechecks same account',async()=>{
  const m=mock(),r=await m.handler(request()),body=await r.json()
  assert.equal(r.status,200);assert.match(r.headers.get('cache-control'),/no-store/)
  assert.equal(body.data.inputSha256,sha256(xml));assert.equal(body.data.status,'BLOCKED')
  assert.equal(body.releaseAllowed,false);assert.equal(body.data.releaseAllowed,false)
  assert.equal(body.auditPersisted,false);assert.ok(!JSON.stringify(body).includes('secret'))
  assert.deepEqual(m.calls,['auth','inspect','auth'])
})
test('account changes and untrusted engine results are fail-closed',async()=>{
  assert.equal((await mock({changed:true}).handler(request())).status,401)
  for(const patch of [{inputSha256:H},{releaseAllowed:true},{requiresApproval:false},{blockerCodes:[]},{status:'READY_FOR_REVIEW',blockerCodes:[]}]) {
    const m=mock({inspect:b=>({...blocked(b),...patch})})
    assert.equal((await m.handler(request())).status,502)
  }
})
test('simulated accepted XML/XML and PDF decisions remain review-only; PDF needs PDF/A evidence',async()=>{
  const positive=b=>({...blocked(b), status:'READY_FOR_REVIEW', blockerCodes:[],kositReportSha256:H,technicalAccepted:true,resourceVerification:true})
  const m=mock({inspect:positive}),r=await m.handler(request());assert.equal(r.status,200);assert.equal((await r.json()).data.releaseAllowed,false)
  const pdf=Buffer.from('%PDF-1.7')
  assert.equal((await m.handler(request(pdf,'application/pdf'))).status,502)
  assert.equal((await mock({inspect:b=>({...positive(b),pdfaReportSha256:H,pdfaAccepted:true,hybridMatched:true,manualVisualConfirmationRequired:true})}).handler(request(pdf,'application/pdf'))).status,200)
})
test('new API requires worker isolation and ephemeral RAM workspace; never uses VA storage or admin',async()=>{
  const s=await readFile(new URL('../app/api/mila/petraplan/standalone/route.ts',import.meta.url),'utf8')
  assert.match(s,/requireWorkerGuard: true/);assert.match(s,/requireRamWorkspace: true/)
  assert.match(s,/authenticate: requireSupabaseUser/)
  assert.doesNotMatch(s,/storage\.|supabase-admin|service_role|clientId|caseId|documentId/)
})
test('original engine is not executable without required worker guard',async()=>{
  const r=await inspectLocalInvoice(xml,{engineRoot:'/opt/petra/engine',resources:'/opt/petra/resources',requireWorkerGuard:true,requireRamWorkspace:true})
  assert.equal(r.status,'BLOCKED');assert.deepEqual(r.blockerCodes,['WORKER_GUARD_NOT_CONFIGURED'])
})

// Explicit local regression with generated synthetic bytes only. The actual
// HTTP route never uses this unguarded test configuration.
const engineRoot = process.env.TEST_PETRAPLAN_ROOT
const python = process.env.TEST_PETRAPLAN_PYTHON
test('real standalone XML and PDF/XML discrepancy with missing KoSIT stay blocked', {skip:!engineRoot||!python}, async()=>{
  const { mkdtemp, rm, readFile } = await import('node:fs/promises')
  const { join, resolve } = await import('node:path')
  const { tmpdir } = await import('node:os')
  const { execFileSync } = await import('node:child_process')
  const dir=await mkdtemp(join(tmpdir(),'mila-synthetic-bridge-'))
  try {
    const m=mock({inspect:b=>inspectLocalInvoice(b,{engineRoot:resolve(engineRoot),resources:dir,python})})
    const r=await m.handler(request())
    const body=await r.json()
    assert.equal(r.status,200);assert.equal(body.data.status,'BLOCKED')
    assert.ok(body.data.blockerCodes.includes('KOSIT_UNAVAILABLE_OR_FAILED'))
    assert.equal(body.data.inputSha256,sha256(xml))
    const fakeCii='<rsm:CrossIndustryInvoice xmlns:rsm="urn:un:unece:uncefact:data:standard:CrossIndustryInvoice:100" xmlns:ram="urn:un:unece:uncefact:data:standard:ReusableAggregateBusinessInformationEntity:100"><rsm:ExchangedDocument><ram:ID>SYNTHETIC</ram:ID></rsm:ExchangedDocument><rsm:SupplyChainTradeTransaction><ram:ApplicableHeaderTradeSettlement><ram:InvoiceCurrencyCode>EUR</ram:InvoiceCurrencyCode><ram:SpecifiedTradeSettlementHeaderMonetarySummation><ram:DuePayableAmount>119.00</ram:DuePayableAmount></ram:SpecifiedTradeSettlementHeaderMonetarySummation></ram:ApplicableHeaderTradeSettlement></rsm:SupplyChainTradeTransaction></rsm:CrossIndustryInvoice>'
    for (const [amount, discrepancy] of [['119.00',false],['120.00',true]]) {
      const file=join(dir,amount+'.pdf')
      execFileSync(python,['-c','import fitz,sys; d=fitz.open(); p=d.new_page(); p.insert_text((72,100),"Zahlbetrag: "+sys.argv[2]+" EUR",fontsize=24); d.embfile_add("factur-x.xml",sys.argv[3].encode()); d.save(sys.argv[1])',file,amount,fakeCii])
      const pdf=await readFile(file)
      const result=await m.handler(request(pdf,'application/pdf'))
      const data=(await result.json()).data
      assert.equal(result.status,200);assert.equal(data.status,'BLOCKED');assert.equal(data.inputSha256,sha256(pdf))
      assert.equal(data.releaseAllowed,false);assert.equal(data.manualVisualConfirmationRequired,true)
      assert.ok(data.blockerCodes.includes('KOSIT_UNAVAILABLE_OR_FAILED'))
      assert.equal(data.blockerCodes.includes('PDF_XML_PAYABLE_DIFFERENT'),discrepancy)
      assert.ok(!data.blockerCodes.includes('PDF_XML_PAYABLE_NOT_COMPARABLE'))
    }
  } finally { await rm(dir,{recursive:true,force:true}) }
})
