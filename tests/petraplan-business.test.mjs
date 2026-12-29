import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtemp, rm, readFile, writeFile, readdir } from 'node:fs/promises'
import { randomBytes } from 'node:crypto'
import { tmpdir } from 'node:os'
import { join,resolve } from 'node:path'
import { execFileSync } from 'node:child_process'
import { sha256, inspectLocalInvoice } from '../lib/mila-core/petraplan-local-runner.mjs'
import { makePetraPlanReviewHandler } from '../lib/mila-core/petraplan-review.mjs'
import { makeProofLedger } from '../lib/mila-core/petraplan-proof-ledger.mjs'
import { makeBusinessStore } from '../lib/mila-core/petraplan-business-store.mjs'
import { normalizeGermanIban, normalizeAmount, validateReference } from '../lib/mila-core/petraplan-business-policy.mjs'

const actor='user-1',clientId='client-1',scope={actorId:actor,clientId}
const args={clientId,caseId:'case-1',documentId:'doc-1'}
const H='a'.repeat(64)
const root=process.env.TEST_PETRAPLAN_ROOT,python=process.env.TEST_PETRAPLAN_PYTHON
function testIban(account){
  // Synthetic BBAN with nonexistent bank-code 00000000, never a payment destination.
  const bban='00000000'+String(account).padStart(10,'0')
  const digits=String(98n-(BigInt(bban+'131400')%97n)).padStart(2,'0')
  return 'DE'+digits+bban
}
const IBAN=testIban(1),IBAN2=testIban(2)
const seller='Fiktiver Lieferant GmbH',buyer='Fiktiver Mandant GmbH'
const sellerId={kind:'legal:TEST',value:'SELLER-1'},buyerId={kind:'legal:TEST',value:'BUYER-1'}
const exampleRef=()=>({schema:1,scope,revision:1,verifiedAt:'2026-12-28T15:00:00.000Z',historyConfirmed:true,
  buyer:{name:buyer,identifiers:[buyerId],verificationRef:'synthetic-buyer'},
  suppliers:[{id:'supplier-1',name:seller,identifiers:[sellerId],contactEntityId:'contact-1',
    accounts:[{iban:IBAN,payeeName:seller,verificationRef:'synthetic-independent-bank-record'}],verificationRef:'synthetic-supplier'}],
  orders:[
    {id:'PO-1',supplierId:'supplier-1',projectEntityId:'project-1',projectName:'Fiktives Projekt',amount:'119',currency:'EUR',status:'invoice_expected',verificationRef:'synthetic-order-1'},
    {id:'PO-2',supplierId:'supplier-1',projectEntityId:'project-1',projectName:'Fiktives Projekt',amount:'119',currency:'EUR',status:'invoice_expected',verificationRef:'synthetic-order-2'},
  ],history:[]})
function ubl({number='INV-1',order='PO-1',iban=IBAN,amount='119.00',currency='EUR',sellerName=seller,buyerName=buyer,sellerIdentifier=sellerId.value,
  buyerIdentifier=buyerId.value,payee=null,extraOrder='',extraBank='',invoiceType='380'}={}){
  return Buffer.from(`<Invoice xmlns="urn:oasis:names:specification:ubl:schema:xsd:Invoice-2" xmlns:cac="urn:oasis:names:specification:ubl:schema:xsd:CommonAggregateComponents-2" xmlns:cbc="urn:oasis:names:specification:ubl:schema:xsd:CommonBasicComponents-2">
  <cbc:CustomizationID>synthetic</cbc:CustomizationID><cbc:ID>${number}</cbc:ID><cbc:IssueDate>2026-12-28</cbc:IssueDate><cbc:InvoiceTypeCode>${invoiceType}</cbc:InvoiceTypeCode><cbc:DocumentCurrencyCode>${currency}</cbc:DocumentCurrencyCode>
  ${order===null?'':`<cac:OrderReference><cbc:ID>${order}</cbc:ID></cac:OrderReference>`}${extraOrder}
  <cac:AccountingSupplierParty><cac:Party><cac:PartyLegalEntity><cbc:RegistrationName>${sellerName}</cbc:RegistrationName><cbc:CompanyID schemeID="TEST">${sellerIdentifier}</cbc:CompanyID></cac:PartyLegalEntity></cac:Party></cac:AccountingSupplierParty>
  <cac:AccountingCustomerParty><cac:Party><cac:PartyLegalEntity><cbc:RegistrationName>${buyerName}</cbc:RegistrationName><cbc:CompanyID schemeID="TEST">${buyerIdentifier}</cbc:CompanyID></cac:PartyLegalEntity></cac:Party></cac:AccountingCustomerParty>
  ${payee===null?'':`<cac:PayeeParty><cac:PartyName><cbc:Name>${payee}</cbc:Name></cac:PartyName></cac:PayeeParty>`}
  ${iban===null?'':`<cac:PaymentMeans><cac:PayeeFinancialAccount><cbc:ID>${iban}</cbc:ID>${extraBank}</cac:PayeeFinancialAccount></cac:PaymentMeans>`}
  <cac:TaxTotal><cbc:TaxAmount currencyID="${currency}">19</cbc:TaxAmount></cac:TaxTotal>
  <cac:LegalMonetaryTotal><cbc:TaxExclusiveAmount>100</cbc:TaxExclusiveAmount><cbc:TaxInclusiveAmount>${amount}</cbc:TaxInclusiveAmount><cbc:PayableAmount>${amount}</cbc:PayableAmount></cac:LegalMonetaryTotal>
  <cac:InvoiceLine><cbc:ID>1</cbc:ID><cbc:InvoicedQuantity unitCode="C62">1</cbc:InvoicedQuantity><cbc:LineExtensionAmount>100</cbc:LineExtensionAmount><cac:Item><cbc:Name>Test</cbc:Name><cac:ClassifiedTaxCategory><cbc:ID>S</cbc:ID><cbc:Percent>19</cbc:Percent></cac:ClassifiedTaxCategory></cac:Item></cac:InvoiceLine>
  </Invoice>`)
}
function cii(){
  return Buffer.from(`<rsm:CrossIndustryInvoice xmlns:rsm="urn:un:unece:uncefact:data:standard:CrossIndustryInvoice:100" xmlns:ram="urn:un:unece:uncefact:data:standard:ReusableAggregateBusinessInformationEntity:100" xmlns:udt="urn:un:unece:uncefact:data:standard:UnqualifiedDataType:100">
    <rsm:ExchangedDocumentContext><ram:GuidelineSpecifiedDocumentContextParameter><ram:ID>synthetic</ram:ID></ram:GuidelineSpecifiedDocumentContextParameter></rsm:ExchangedDocumentContext>
    <rsm:ExchangedDocument><ram:ID>INV-1</ram:ID><ram:TypeCode>380</ram:TypeCode><ram:IssueDateTime><udt:DateTimeString format="102">20261228</udt:DateTimeString></ram:IssueDateTime></rsm:ExchangedDocument>
    <rsm:SupplyChainTradeTransaction>
      <ram:IncludedSupplyChainTradeLineItem><ram:AssociatedDocumentLineDocument><ram:LineID>1</ram:LineID></ram:AssociatedDocumentLineDocument><ram:SpecifiedTradeProduct><ram:Name>Test</ram:Name></ram:SpecifiedTradeProduct><ram:SpecifiedLineTradeDelivery><ram:BilledQuantity unitCode="C62">1</ram:BilledQuantity></ram:SpecifiedLineTradeDelivery><ram:SpecifiedLineTradeSettlement><ram:ApplicableTradeTax><ram:TypeCode>VAT</ram:TypeCode><ram:CategoryCode>S</ram:CategoryCode><ram:RateApplicablePercent>19</ram:RateApplicablePercent></ram:ApplicableTradeTax><ram:SpecifiedTradeSettlementLineMonetarySummation><ram:LineTotalAmount>100</ram:LineTotalAmount></ram:SpecifiedTradeSettlementLineMonetarySummation></ram:SpecifiedLineTradeSettlement></ram:IncludedSupplyChainTradeLineItem>
      <ram:ApplicableHeaderTradeAgreement><ram:SellerTradeParty><ram:Name>${seller}</ram:Name><ram:SpecifiedLegalOrganization><ram:ID schemeID="TEST">SELLER-1</ram:ID></ram:SpecifiedLegalOrganization></ram:SellerTradeParty>
      <ram:BuyerTradeParty><ram:Name>${buyer}</ram:Name><ram:SpecifiedLegalOrganization><ram:ID schemeID="TEST">BUYER-1</ram:ID></ram:SpecifiedLegalOrganization></ram:BuyerTradeParty>
      <ram:BuyerOrderReferencedDocument><ram:IssuerAssignedID>PO-1</ram:IssuerAssignedID></ram:BuyerOrderReferencedDocument></ram:ApplicableHeaderTradeAgreement>
      <ram:ApplicableHeaderTradeSettlement><ram:InvoiceCurrencyCode>EUR</ram:InvoiceCurrencyCode><ram:SpecifiedTradeSettlementPaymentMeans><ram:PayeePartyCreditorFinancialAccount><ram:IBANID>${IBAN}</ram:IBANID></ram:PayeePartyCreditorFinancialAccount></ram:SpecifiedTradeSettlementPaymentMeans>
      <ram:SpecifiedTradeSettlementHeaderMonetarySummation><ram:TaxBasisTotalAmount>100</ram:TaxBasisTotalAmount><ram:TaxTotalAmount currencyID="EUR">19</ram:TaxTotalAmount><ram:GrandTotalAmount>119</ram:GrandTotalAmount><ram:DuePayableAmount>119</ram:DuePayableAmount></ram:SpecifiedTradeSettlementHeaderMonetarySummation></ram:ApplicableHeaderTradeSettlement>
    </rsm:SupplyChainTradeTransaction></rsm:CrossIndustryInvoice>`)
}
function project(bytes) {
  return JSON.parse(execFileSync(python,['-c','import json,sys; from backend.ingestion.invoice import project_invoice; print(json.dumps(project_invoice(sys.stdin.buffer.read())))'],
    {cwd:resolve(root),input:bytes,maxBuffer:8*1024*1024}).toString())
}
// Real unchanged Python projection, but the technical PASS is deliberately simulated:
// proves wiring of business rules, not a conformant invoice or successful KoSIT.
function simulatedPass(original) {
  const projection=project(original),inputSha256=sha256(original)
  const kositBytes=Buffer.from('<simulation>NOT KOSIT</simulation>'),kositReportSha256=sha256(kositBytes)
  const report={version:'local-pilot-v1.2 / e9c10290 + local review',inputSha256,pdfEvidence:null,
    projection,resourceVerification:true,technicalEvidence:{accepted:true,invoiceSha256:projection.sourceSha256,
      reportSha256:kositReportSha256,validatorDecision:'accept',reportContract:{status:'MATCHED'},
      validatorJarSha256:H,scenariosSha256:H,ruleResourcesSha256:H},
    technicalDecision:{status:'READY_FOR_REVIEW',releaseAllowed:false,blockers:[]},
    localReview:{applicable:true,findings:[]},references:[],
    decision:{status:'READY_FOR_REVIEW',releaseAllowed:false,blockers:[]}}
  const reportBytes=Buffer.from(JSON.stringify(report))
  return {status:'READY_FOR_REVIEW',releaseAllowed:false,requiresApproval:true,inputSha256,reportSha256:sha256(reportBytes),
    kositReportSha256,blockerCodes:[],evidence:{reportBytes,kositBytes,exitCode:0}}
}
const ref=r=>({proofId:r.proofId,inputSha256:r.review.inputSha256,reportSha256:r.review.reportSha256,proofEventHash:r.proofEventHash})
const affirmative={approved:true,businessConfirmed:true,visualConfirmed:false}
const expect=(r,status,code)=>{assert.equal(r.status,status,JSON.stringify(r));assert.equal(r.code,code)}
async function harness(t,{reference=exampleRef(),provision=true}={}){
  const dir=await mkdtemp(join(tmpdir(),'mila-business-test-'))
  const {mkdir}=await import('node:fs/promises')
  const ledgerRoot=join(dir,'ledger'),contextRoot=join(dir,'context')
  await mkdir(ledgerRoot,{mode:0o700});await mkdir(contextRoot,{mode:0o700})
  t.after(()=>rm(dir,{recursive:true,force:true}))
  const keyHex=randomBytes(32).toString('hex'),ctxKey=randomBytes(32).toString('hex')
  const business=()=>makeBusinessStore({root:contextRoot,keyHex:ctxKey})
  let version=provision?await business().provision(reference,{expectedReferenceSha256:null}):null
  const h={ledgerRoot,contextRoot,reference,version,actor,inspect:simulatedPass,auth:true,calls:[],blobs:new Map(),business,
    rows:{clients:[{id:clientId,user_id:actor}],mila_intake_cases:[],documents:[],
      mila_memory_entities:[
        {id:'contact-1',user_id:actor,client_id:clientId,entity_type:'contact',name:seller,active:true},
        {id:'project-1',user_id:actor,client_id:clientId,entity_type:'project',name:'Fiktives Projekt',active:true}
      ]}}
  // Only test IDs are used in synthetic storage keys, matching existing portal format.
  h.add=(scope,bytes)=>{
    const storage=actor+'/'+clientId+'/12345678-1234-1234-1234-123456789abc-'+scope.documentId+'.xml'
    h.rows.mila_intake_cases.push({id:scope.caseId,user_id:actor,client_id:clientId})
    h.rows.documents.push({id:scope.documentId,user_id:actor,client_id:clientId,case_id:scope.caseId,file_url:storage,assignment_revision:'1',file_name:scope.documentId+'.xml'})
    h.blobs.set(storage,new Blob([bytes]))
  }
  h.add(args,ubl())
  const client={from(table){return{select(){const filters={};const q={eq(k,v){filters[k]=v;return q},async maybeSingle(){
    h.calls.push({table,filters});return {error:null,data:h.rows[table]?.find(r=>Object.entries(filters).every(([k,v])=>r[k]===v))??null}
  }};return q}}}}
  h.handler=()=>makePetraPlanReviewHandler({enabled:()=>true,authenticate:async()=>({client,user:h.auth?{id:h.actor}:null,error:h.auth?null:'invalid'}),
    downloadObject:async path=>{h.calls.push({download:path});return h.blobs.get(path)??null},inspect:async b=>h.inspect(b),
    ledger:()=>makeProofLedger({root:ledgerRoot,keyHex,requireBusiness:true}),business})
  h.call=async(action,extra={},sc=args)=>{
    const r=await h.handler()(new Request('http://localhost/api/mila/petraplan/review',{method:'POST',
      body:JSON.stringify({action,...sc,...extra}),headers:{authorization:'Bearer test-token','content-type':'application/json'}}))
    const b=await r.json();assert.equal(b.releaseAllowed,false);assert.equal(b.handoffReady,false);assert.equal(b.execution,'not_executed')
    return {status:r.status,...b}
  }
  h.set=bytes=>h.blobs.set(h.rows.documents[0].file_url,new Blob([bytes]))
  h.check=async(sc=args)=>{const r=await h.call('check',{},sc);assert.equal(r.status,200,JSON.stringify(r));return r}
  h.approve=(c,sc=args)=>h.call('approve',{...ref(c),...affirmative},sc)
  h.prepare=(c,a,sc=args)=>h.call('prepare',{...ref(c),approvalId:a.approvalId},sc)
  h.package=(c,a,p,sc=args)=>h.call('package',{...ref(c),approvalId:a.approvalId,packetId:p.packetId,packetSha256:p.packetSha256},sc)
  h.update=async fn=>{const next=structuredClone(h.reference);next.revision++;fn(next);h.version=await business().provision(next,{expectedReferenceSha256:h.version.referenceSha256});h.reference=next}
  return h
}
const need={skip:!root||!python}
test('German IBAN checksum and exact decimal normalization do not establish ownership',()=>{
  assert.equal(normalizeGermanIban(IBAN),IBAN);assert.equal(normalizeGermanIban(IBAN.slice(0,-1)+'9'),null)
  assert.equal(normalizeGermanIban('FR1234567890'),null);assert.equal(normalizeAmount('000119.000'),'119')
  assert.equal(normalizeAmount('0.00'),null);assert.equal(normalizeAmount('1e2'),null)
})
test('unverified duplicate supplier identity makes reference manifest invalid',()=>{
  const r=exampleRef();r.suppliers.push({...r.suppliers[0],id:'supplier-2'});assert.throws(()=>validateReference(r,scope))
})
test('absent business config fails closed rather than silently using V0.3',async t=>{
  const h=await harness(t,{provision:false});expect(await h.call('check'),503,'BUSINESS_REFERENCE_MISSING')
  assert.deepEqual(await readdir(h.ledgerRoot),[])
})
test('real UBL projection + simulated PASS: complete context, exact proof and repeatable package retrieval',need,async t=>{
  const h=await harness(t),c=await h.check()
  assert.equal(c.business.status,'MATCHED',JSON.stringify(c.business));assert.equal(c.effectiveStatus,'READY_FOR_REVIEW')
  assert.ok(h.calls.some(x=>x.table==='mila_memory_entities'&&x.filters.user_id===actor&&x.filters.client_id===clientId&&x.filters.entity_type==='contact'))
  assert.ok(h.calls.some(x=>x.table==='mila_memory_entities'&&x.filters.entity_type==='project'))
  assert.ok(!JSON.stringify(c).includes(IBAN),'normal response must not expose raw IBAN')
  const a=await h.approve(c);assert.equal(a.status,200,JSON.stringify(a))
  const p=await h.prepare(c,a);assert.equal(p.status,200,JSON.stringify(p))
  const packet=await h.package(c,a,p);assert.equal(packet.status,200,JSON.stringify(packet))
  const body=JSON.parse(packet.packetText);assert.deepEqual(body.business,c.business)
  assert.equal(sha256(Buffer.from(body.originalBase64,'base64')),c.review.inputSha256)
  assert.equal(sha256(Buffer.from(packet.packetText)),p.packetSha256)
})
test('real CII projection uses correct order path and IBAN field',need,async t=>{
  const h=await harness(t);h.set(cii());const c=await h.check()
  assert.equal(c.business.status,'MATCHED',JSON.stringify(c.business))
})
const scenarios=[
  ['different checksum-valid IBAN',{iban:IBAN2},'IBAN_NOT_VERIFIED'],
  ['invalid IBAN',{iban:IBAN.slice(0,-1)+'9'},'IBAN_UNSUPPORTED_OR_INVALID'],
  ['no account',{iban:null},'BANK_ACCOUNT_UNCLEAR'],
  ['two account candidates',{extraBank:`<cbc:ID>${IBAN2}</cbc:ID>`},'BANK_ACCOUNT_UNCLEAR'],
  ['unverified alternate payee',{payee:'Fiktiver Dritter'},'PAYEE_NOT_VERIFIED'],
  ['unknown supplier id',{sellerIdentifier:'OTHER'},'SUPPLIER_NOT_VERIFIED'],
  ['copied supplier id, conflicting name',{sellerName:'Fiktiver Unbekannter'},'SUPPLIER_NAME_CONFLICT'],
  ['wrong buyer',{buyerIdentifier:'OTHER'},'BUYER_CONTEXT_CONFLICT'],
  ['unknown purchase order',{order:'PO-999'},'ORDER_NOT_VERIFIED'],
  ['missing order',{order:null},'ORDER_REFERENCE_UNCLEAR'],
  ['multiple purchase references',{extraOrder:'<cac:OrderReference><cbc:ID>PO-2</cbc:ID></cac:OrderReference>'},'ORDER_REFERENCE_UNCLEAR'],
  ['altered amount',{amount:'120.00'},'ORDER_AMOUNT_CONFLICT'],
  ['wrong currency',{currency:'USD'},'ORDER_CURRENCY_CONFLICT'],
  ['nonstandard invoice type',{invoiceType:'381'},'INVOICE_TYPE_REVIEW_REQUIRED'],
]
for(const [label,opts,code] of scenarios)test(label+' blocks review despite simulated technical PASS',need,async t=>{
  const h=await harness(t);h.set(ubl(opts));const c=await h.check()
  assert.equal(c.review.status,'READY_FOR_REVIEW');assert.equal(c.effectiveStatus,'BLOCKED')
  assert.ok(c.business.codes.includes(code),JSON.stringify(c.business))
  expect(await h.approve(c),409,'BUSINESS_BLOCKED')
})
test('independently verified alternate beneficiary is allowed, not automatically learned',need,async t=>{
  const r=exampleRef();r.suppliers[0].accounts.push({iban:IBAN2,payeeName:'Fiktives Factoring',verificationRef:'synthetic-factor-confirmation'})
  const h=await harness(t,{reference:r});h.set(ubl({iban:IBAN2,payee:'Fiktives Factoring'}))
  assert.equal((await h.check()).business.status,'MATCHED')
})
test('inactive contact or project cannot be used as approved business context',need,async t=>{
  const h=await harness(t);h.rows.mila_memory_entities[0].active=false;h.rows.mila_memory_entities[1].client_id='other'
  const c=await h.check();assert.ok(c.business.codes.includes('MILA_CONTACT_NOT_CONFIRMED'));assert.ok(c.business.codes.includes('MILA_PROJECT_NOT_CONFIRMED'))
})
test('unconfirmed history is a stand-alone stop',need,async t=>{
  const r=exampleRef();r.historyConfirmed=false;const h=await harness(t,{reference:r})
  assert.ok((await h.check()).business.codes.includes('HISTORY_COVERAGE_UNCONFIRMED'))
})
test('verified history: exact source, same number and same order stop',need,async t=>{
  const r=exampleRef(),original=ubl()
  r.history.push({supplierId:'supplier-1',number:'INV-1',orderId:'PO-1',inputSha256:sha256(original),xmlSha256:sha256(original),amount:'119',currency:'EUR',verificationRef:'synthetic-history'})
  const h=await harness(t,{reference:r}),c=await h.check()
  for(const code of ['POSSIBLE_DUPLICATE_BYTES','POSSIBLE_DUPLICATE_NUMBER','ORDER_ALREADY_REFERENCED'])assert.ok(c.business.codes.includes(code))
})
test('same sum and supplier but different invoice number and order does not itself block',need,async t=>{
  const r=exampleRef()
  r.history.push({supplierId:'supplier-1',number:'INV-0',orderId:'PO-2',inputSha256:H,xmlSha256:H,amount:'119',currency:'EUR',verificationRef:'synthetic-history'})
  const h=await harness(t,{reference:r});assert.equal((await h.check()).business.status,'MATCHED')
})
test('same number with different amount in verified history is a conflict',need,async t=>{
  const r=exampleRef()
  r.history.push({supplierId:'supplier-1',number:'INV-1',orderId:'PO-2',inputSha256:H,xmlSha256:H,amount:'100',currency:'EUR',verificationRef:'synthetic-history'})
  const h=await harness(t,{reference:r});assert.ok((await h.check()).business.codes.includes('DUPLICATE_NUMBER_AMOUNT_CONFLICT'))
})
test('independent reference update invalidates an already granted approval',need,async t=>{
  const h=await harness(t),c=await h.check(),a=await h.approve(c);assert.equal(a.status,200)
  await h.update(r=>{r.suppliers[0].accounts[0].iban=IBAN2})
  expect(await h.prepare(c,a),409,'BUSINESS_CONTEXT_CHANGED')
  expect(await h.prepare(c,a),409,'NO_CURRENT_PROOF')
})
test('Mila memory change invalidates approval; new checks require current data',need,async t=>{
  const h=await harness(t),c=await h.check(),a=await h.approve(c);assert.equal(a.status,200)
  h.rows.mila_memory_entities[1].active=false
  expect(await h.prepare(c,a),409,'BUSINESS_CONTEXT_CHANGED')
  h.rows.mila_memory_entities[1].active=true
  expect(await h.prepare(c,a),409,'NO_CURRENT_PROOF')
})
test('another document cannot prepare twice: independently approved documents, one reservation wins',need,async t=>{
  const h=await harness(t),d2={clientId,caseId:'case-2',documentId:'doc-2'};h.add(d2,ubl())
  const c1=await h.check(),c2=await h.check(d2)
  const a1=await h.approve(c1),a2=await h.approve(c2,d2)
  assert.equal(a1.status,200);assert.equal(a2.status,200)
  const p1=await h.prepare(c1,a1);assert.equal(p1.status,200)
  expect(await h.prepare(c2,a2,d2),409,'BUSINESS_CONTEXT_CHANGED')
  assert.equal((await h.package(c1,a1,p1)).status,200)
  const newCheck=await h.check(d2);assert.ok(newCheck.business.codes.includes('POSSIBLE_DUPLICATE_BYTES'))
})
test('parallel preparations from separate cases cannot both succeed',need,async t=>{
  const h=await harness(t),d2={clientId,caseId:'case-2',documentId:'doc-2'};h.add(d2,ubl())
  const c1=await h.check(),c2=await h.check(d2),a1=await h.approve(c1),a2=await h.approve(c2,d2)
  const both=await Promise.all([h.prepare(c1,a1),h.prepare(c2,a2,d2)])
  assert.equal(both.filter(r=>r.status===200).length,1,JSON.stringify(both))
  assert.ok(both.some(r=>[409,429].includes(r.status)))
})
test('reservation persists across reference revision; previously prepared doc remains blocked on new check',need,async t=>{
  const h=await harness(t),c=await h.check(),a=await h.approve(c);assert.equal((await h.prepare(c,a)).status,200)
  await h.update(()=>{})
  assert.ok((await h.check()).business.codes.includes('ORDER_ALREADY_REFERENCED'))
})
test('private business evidence tampering stops approval',need,async t=>{
  const h=await harness(t),c=await h.check()
  const scopeDir=join(h.ledgerRoot,sha256(Buffer.from(JSON.stringify({actorId:actor,...args}))))
  const file=join(scopeDir,c.proofId,'business-evidence.json')
  assert.equal(sha256(await readFile(file)),c.business.evidenceSha256)
  await writeFile(file,'{}')
  expect(await h.approve(c),503,'PROOF_TAMPERED')
})
test('unkeyed tampering with reference or reservations blocks all operations',need,async t=>{
  const h=await harness(t)
  const dir=join(h.contextRoot,sha256(Buffer.from(JSON.stringify(scope))))
  const path=join(dir,'state.json'),env=JSON.parse(await readFile(path,'utf8'))
  const state=JSON.parse(Buffer.from(env.payload,'base64'));state.reference.suppliers[0].accounts[0].iban=IBAN2
  env.payload=Buffer.from(JSON.stringify(state)).toString('base64');await writeFile(path,JSON.stringify(env))
  expect(await h.call('check'),503,'BUSINESS_STATE_TAMPERED')
})
test('real engine without KoSIT resources cannot be made positive by valid business references',need,async t=>{
  const h=await harness(t),resources=await mkdtemp(join(tmpdir(),'business-no-kosit-'));t.after(()=>rm(resources,{recursive:true,force:true}))
  h.inspect=b=>inspectLocalInvoice(b,{engineRoot:resolve(root),resources,python,captureEvidence:true})
  const c=await h.check();assert.equal(c.review.status,'BLOCKED');assert.equal(c.effectiveStatus,'BLOCKED')
  assert.ok(c.business.codes.includes('TECHNICAL_CHECK_BLOCKED'))
  expect(await h.approve(c),409,'BUSINESS_BLOCKED')
})
test('operator cannot re-key a supplier identity or discard prior verified history on revision',async t=>{
  const r=exampleRef()
  r.history.push({supplierId:'supplier-1',number:'INV-0',orderId:'PO-2',inputSha256:H,xmlSha256:H,amount:'119',currency:'EUR',verificationRef:'synthetic-history'})
  const h=await harness(t,{reference:r})
  const next=structuredClone(r);next.revision++
  next.suppliers[0].identifiers[0].value='NEW-ID'
  await assert.rejects(h.business().provision(next,{expectedReferenceSha256:h.version.referenceSha256}),e=>e.code==='BUSINESS_REFERENCE_IDENTITY_CHANGED')
  const dropped=structuredClone(r);dropped.revision++;dropped.history=[]
  await assert.rejects(h.business().provision(dropped,{expectedReferenceSha256:h.version.referenceSha256}),e=>e.code==='BUSINESS_REFERENCE_HISTORY_REMOVED')
})
test('deleted business state does not silently reinitialize an existing tenant directory',async t=>{
  const h=await harness(t),path=join(h.contextRoot,sha256(Buffer.from(JSON.stringify(scope))),'state.json')
  const {unlink}=await import('node:fs/promises');await unlink(path)
  await assert.rejects(h.business().provision(h.reference,{expectedReferenceSha256:null}),e=>e.code==='BUSINESS_REFERENCE_MISSING')
})
test('context change after packet preparation blocks even a previously prepared package',need,async t=>{
  const h=await harness(t),c=await h.check(),a=await h.approve(c),p=await h.prepare(c,a)
  assert.equal(p.status,200)
  await h.update(r=>{r.orders[0].status='closed'})
  expect(await h.package(c,a,p),409,'BUSINESS_CONTEXT_CHANGED')
  expect(await h.package(c,a,p),409,'PACKAGE_NOT_PREPARED')
})
