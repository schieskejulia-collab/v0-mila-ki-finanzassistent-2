import { sha256 } from './petraplan-local-runner.mjs'

export const BUSINESS_POLICY='MILA-PP-BUSINESS-PILOT-1'
const HASH=/^[a-f0-9]{64}$/
const ID=/^[A-Za-z0-9_-]{1,128}$/
const CURRENCY=/^[A-Z]{3}$/
const clean=(v,max=256)=>typeof v==='string'&&v.trim().length>0&&v.length<=max&&!/[\p{Cc}\p{Cf}]/u.test(v)?v.trim():null
const name=v=>clean(v)?.normalize('NFC').replace(/\s+/gu,' ').toUpperCase()??null
const isId=v=>typeof v==='string'&&ID.test(v)
const isHash=v=>typeof v==='string'&&HASH.test(v)
const digest=v=>sha256(Buffer.from(JSON.stringify(v)))
const uniq=arr=>[...new Set(arr)]
function check(ok,code='REFERENCE_INVALID'){if(!ok)throw Object.assign(Error(code),{code})}
const list=(v,max,min=0)=>Array.isArray(v)&&v.length>=min&&v.length<=max
const exact=(v,keys)=>v&&typeof v==='object'&&!Array.isArray(v)&&Object.keys(v).length===keys.length&&keys.every(k=>Object.hasOwn(v,k))

export function normalizeAmount(v) {
  if(typeof v!=='string'||!/^\d{1,18}(?:\.\d{1,6})?$/.test(v.trim()))return null
  let [i,f='']=v.trim().split('.');i=i.replace(/^0+(?=\d)/,'');f=f.replace(/0+$/,'')
  const s=i+(f?'.'+f:'');return s==='0'?null:s
}
// Deliberately limited to German IBANs in the first pilot. A checksum is not account ownership.
export function normalizeGermanIban(v) {
  if(typeof v!=='string'||v.length>80||!/^[A-Za-z0-9 ]+$/.test(v))return null
  const i=v.replace(/ /g,'').toUpperCase()
  if(!/^DE\d{20}$/.test(i))return null
  let rem=0
  for(const char of i.slice(4)+i.slice(0,4)) {
    const s=/[A-Z]/.test(char)?String(char.charCodeAt(0)-55):char
    for(const n of s)rem=(rem*10+Number(n))%97
  }
  return rem===1?i:null
}
function identity(i) {
  if(!i||typeof i.kind!=='string')return null
  let val=clean(i.value,128)
  if(val===null)return null
  if(i.kind==='vat') {
    val=val.replace(/\s/g,'').toUpperCase()
    if(!/^[A-Z]{2}[A-Z0-9]{2,30}$/.test(val))return null
  }else if(!/^legal:[A-Za-z0-9_-]{1,16}$/.test(i.kind))return null
  return JSON.stringify([i.kind,val])
}
function ids(v) {
  if(!list(v,8,1))return null
  const i=v.map(identity)
  return i.every(Boolean)&&uniq(i).length===i.length?i:null
}
const sourceRef=v=>clean(v,200)!==null
const party=p=>clean(p?.name)!==null&&ids(p.identifiers)!==null&&sourceRef(p.verificationRef)

export function validateReference(r,scope) {
  check(exact(r,['schema','scope','revision','verifiedAt','historyConfirmed','buyer','suppliers','orders','history']))
  check(r.schema===1&&exact(r.scope,['actorId','clientId'])&&r.scope.actorId===scope.actorId&&r.scope.clientId===scope.clientId&&isId(scope.actorId)&&isId(scope.clientId))
  check(Number.isSafeInteger(r.revision)&&r.revision>=1&&typeof r.verifiedAt==='string'&&/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/.test(r.verifiedAt)&&Number.isFinite(Date.parse(r.verifiedAt)))
  check(typeof r.historyConfirmed==='boolean'&&exact(r.buyer,['name','identifiers','verificationRef'])&&party(r.buyer))
  check(list(r.suppliers,250)&&list(r.orders,1000)&&list(r.history,3000))
  const supplierIds=new Set(),identityKeys=new Set()
  for(const s of r.suppliers){
    check(exact(s,['id','name','identifiers','contactEntityId','accounts','verificationRef'])&&isId(s.id)&&isId(s.contactEntityId)&&party(s)&&list(s.accounts,10,1)&&!supplierIds.has(s.id))
    supplierIds.add(s.id)
    for(const key of ids(s.identifiers)){check(!identityKeys.has(key));identityKeys.add(key)}
    const accounts=new Set()
    for(const a of s.accounts){
      check(exact(a,['iban','payeeName','verificationRef'])&&typeof a.iban==='string'&&normalizeGermanIban(a.iban)===a.iban&&clean(a.payeeName)!==null&&sourceRef(a.verificationRef))
      const k=JSON.stringify([a.iban,name(a.payeeName)]);check(!accounts.has(k));accounts.add(k)
    }
  }
  const orderIds=new Set()
  for(const o of r.orders){
    check(exact(o,['id','supplierId','projectEntityId','projectName','amount','currency','status','verificationRef'])&&clean(o.id,256)===o.id&&o.id!==null&&supplierIds.has(o.supplierId)&&isId(o.projectEntityId)&&clean(o.projectName)!==null&&normalizeAmount(o.amount)===o.amount&&o.amount!==null&&typeof o.currency==='string'&&CURRENCY.test(o.currency)&&['invoice_expected','closed'].includes(o.status)&&sourceRef(o.verificationRef)&&!orderIds.has(o.id))
    orderIds.add(o.id)
  }
  for(const h of r.history){
    check(exact(h,['supplierId','number','orderId','inputSha256','xmlSha256','amount','currency','verificationRef'])&&supplierIds.has(h.supplierId)&&clean(h.number)===h.number&&h.number!==null&&clean(h.orderId)===h.orderId&&h.orderId!==null&&isHash(h.inputSha256)&&isHash(h.xmlSha256)&&normalizeAmount(h.amount)===h.amount&&h.amount!==null&&typeof h.currency==='string'&&CURRENCY.test(h.currency)&&sourceRef(h.verificationRef))
  }
  return r
}

const NS_UBL='urn:oasis:names:specification:ubl:schema:xsd:Invoice-2'
const NS_CAC='urn:oasis:names:specification:ubl:schema:xsd:CommonAggregateComponents-2'
const NS_CBC='urn:oasis:names:specification:ubl:schema:xsd:CommonBasicComponents-2'
const NS_RSM='urn:un:unece:uncefact:data:standard:CrossIndustryInvoice:100'
const NS_RAM='urn:un:unece:uncefact:data:standard:ReusableAggregateBusinessInformationEntity:100'
const segment=(ns,tag)=>'Q{'+ns+'}'+tag
const orderPaths={
  UBL:[segment(NS_UBL,'Invoice'),segment(NS_CAC,'OrderReference'),segment(NS_CBC,'ID')],
  CII:[segment(NS_RSM,'CrossIndustryInvoice'),segment(NS_RSM,'SupplyChainTradeTransaction'),segment(NS_RAM,'ApplicableHeaderTradeAgreement'),segment(NS_RAM,'BuyerOrderReferencedDocument'),segment(NS_RAM,'IssuerAssignedID')],
}
function orderReferences(p) {
  if(!Array.isArray(p?.observations)||p.observations.length>500000||!orderPaths[p.syntax])return null
  const wanted=orderPaths[p.syntax]
  const found=[]
  for(const obs of p.observations){
    if(typeof obs?.path!=='string'||obs.path.length>2000)continue
    const parts=obs.path.slice(1).split(/\/(?=Q\{)/)
    // Namespace URIs contain slashes; only Q{ segments delimit element path components.
    if(parts.length===wanted.length&&parts.every((part,i)=>part.replace(/\[[1-9]\d*\]$/,'')===wanted[i]&&/\[[1-9]\d*\]$/.test(part)))found.push(clean(obs.original))
  }
  return found
}
const predecessorPaths={
 UBL:[segment(NS_UBL,'Invoice'),segment(NS_CAC,'BillingReference'),segment(NS_CAC,'InvoiceDocumentReference'),segment(NS_CBC,'ID')],
 CII:[segment(NS_RSM,'CrossIndustryInvoice'),segment(NS_RSM,'SupplyChainTradeTransaction'),segment(NS_RAM,'ApplicableHeaderTradeSettlement'),segment(NS_RAM,'InvoiceReferencedDocument'),segment(NS_RAM,'IssuerAssignedID')],
}
function precedingInvoiceReferences(p){
 if(!Array.isArray(p?.observations)||p.observations.length>500000||!predecessorPaths[p.syntax])return null
 const wanted=predecessorPaths[p.syntax]
 return p.observations.filter(o=>typeof o?.path==='string'&&o.path.length<=2000&&
  (()=>{const parts=o.path.slice(1).split(/\/(?=Q\{)/);return parts.length===wanted.length&&parts.every((part,i)=>part.replace(/\[[1-9]\d*\]$/,'')===wanted[i]&&/\[[1-9]\d*\]$/.test(part))})()).map(o=>clean(o.original))
}
function singleField(p,key) {
  const f=p?.fields?.[key]
  return f?.status==='observed'&&Array.isArray(f.values)&&f.values.length===1?f.values[0]:null
}
function claimsFrom(report, inputSha256) {
  const p=report?.projection,d=p?.duplicateSignals
  if(!p||!['UBL','CII'].includes(p.syntax)||report.inputSha256!==inputSha256||!isHash(p.sourceSha256)||
      d?.contract!=='invoice-duplicate-signals-v1'||d?.authority!=='DOCUMENT_CLAIMS_ONLY'||d.sourceSha256!==p.sourceSha256||
      !list(d.issues,100)||d.issues.some(x=>typeof x!=='string'))return null
  const number=clean(singleField(p,'BT-1')?.original)
  const amount=normalizeAmount(singleField(p,'BT-115')?.original)
  const currency=clean(singleField(p,'BT-5')?.original,3)
  if(!number||number!==d.number||!amount||normalizeAmount(d.amount)!==amount||!currency||!CURRENCY.test(currency)||
      currency!==d.currency||singleField(p,'BT-115')?.currency?.value!==currency)return null
  const bank=singleField(p,'BT-84')
  const payeeField=p.fields?.['BT-59']
  return {syntax:p.syntax,xmlSha256:p.sourceSha256,number,amount,currency,invoiceType:d.invoiceType,
    sellerName:clean(singleField(p,'BT-27')?.original),sellerSignalName:clean(d.seller?.name),sellerIds:ids(d.seller?.identifiers),
    buyerName:clean(d.buyer?.name),buyerIds:ids(d.buyer?.identifiers),
    iban:bank&&(! (p.syntax==='CII')||typeof bank.path==='string'&&bank.path.endsWith('}IBANID[1]'))?normalizeGermanIban(bank.original):null,
    ibanObserved:bank!==null,
    payeeName:payeeField?.status==='missing'?null:clean(singleField(p,'BT-59')?.original),
    payeeAmbiguous:payeeField?.status!=='missing'&&!clean(singleField(p,'BT-59')?.original),
    orderRefs:orderReferences(p),signalIssues:d.issues}
}
function partyMatches(observed, expected) {
  const keys=ids(expected.identifiers)
  return Array.isArray(observed)&&keys&&observed.some(k=>keys.includes(k))&&observed.every(k=>keys.includes(k))
}
export function historyKeys(h) {
  return {invoiceKey:digest([h.supplierId,h.number]),orderKey:digest(h.orderId),
    inputSha256:h.inputSha256,xmlSha256:h.xmlSha256,amount:h.amount,currency:h.currency}
}

// The actual invoice report is the only source of invoice claims. References are separately sealed by the local operator.
// No confidence score guessing, automatic learning, or statement of fraud.
export async function assessBusiness({reportBytes,technicalStatus,inputSha256,reportSha256,reference,reservations,proofId,loadEntity,resolutionContext=null,documentContext=null}) {
  const codes=[]
  const add=code=>{if(!codes.includes(code))codes.push(code)}
  let claims=null,supplier=null,order=null,contact=null,project=null,matchingAccount=null,duplicates=[]
  let keys={invoiceKey:null,orderKey:null,inputSha256,xmlSha256:null,amount:null,currency:null}
  const referenceSha256=digest(reference)
  let resolutionEvidence=null
  if(resolutionContext?.kind==='source')add('ORIGINAL_RESERVATION_RETIRED')
  if(technicalStatus!=='READY_FOR_REVIEW')add('TECHNICAL_CHECK_BLOCKED')
  else {
    let report=null
    try { if(reportBytes instanceof Uint8Array&&sha256(reportBytes)===reportSha256)report=JSON.parse(Buffer.from(reportBytes).toString('utf8')) }catch{}
    claims=claimsFrom(report,inputSha256)
    if(!claims)add('INVOICE_CLAIMS_UNAVAILABLE')
    if(claims) {
      keys={...keys,xmlSha256:claims.xmlSha256,amount:claims.amount,currency:claims.currency}
      if(claims.invoiceType!=='380')add('INVOICE_TYPE_REVIEW_REQUIRED')
      if(claims.signalIssues.length)add('INVOICE_CLAIMS_AMBIGUOUS')
      if(!claims.sellerIds)add('SUPPLIER_ID_UNCLEAR')
      else {
        const matched=reference.suppliers.filter(s=>partyMatches(claims.sellerIds,s))
        if(matched.length!==1)add('SUPPLIER_NOT_VERIFIED')
        else {
          supplier=matched[0]
          keys.invoiceKey=digest([supplier.id,claims.number])
          if(name(claims.sellerName)!==name(supplier.name)||name(claims.sellerSignalName)!==name(supplier.name))add('SUPPLIER_NAME_CONFLICT')
          contact=await loadEntity(supplier.contactEntityId,'contact')
          if(!contact||name(contact.name)!==name(supplier.name))add('MILA_CONTACT_NOT_CONFIRMED')
        }
      }
      if(!partyMatches(claims.buyerIds,reference.buyer)||name(claims.buyerName)!==name(reference.buyer.name))add('BUYER_CONTEXT_CONFLICT')
      if(!claims.ibanObserved)add('BANK_ACCOUNT_UNCLEAR')
      else if(!claims.iban)add('IBAN_UNSUPPORTED_OR_INVALID')
      else if(supplier){
        if(claims.payeeAmbiguous)add('PAYEE_UNCLEAR')
        const expectedPayee=claims.payeeName??claims.sellerName
        matchingAccount=supplier.accounts.find(a=>a.iban===claims.iban&&name(a.payeeName)===name(expectedPayee))??null
        if(!supplier.accounts.some(a=>a.iban===claims.iban))add('IBAN_NOT_VERIFIED')
        else if(!matchingAccount||claims.payeeAmbiguous)add('PAYEE_NOT_VERIFIED')
      }
      if(!claims.orderRefs||claims.orderRefs.length!==1||!claims.orderRefs[0])add('ORDER_REFERENCE_UNCLEAR')
      else {
        const orderId=claims.orderRefs[0]
        keys.orderKey=digest(orderId)
        order=reference.orders.find(o=>o.id===orderId)??null
        if(!order)add('ORDER_NOT_VERIFIED')
        else {
          if(!supplier||order.supplierId!==supplier.id)add('ORDER_SUPPLIER_CONFLICT')
          if(order.status!=='invoice_expected')add('ORDER_NOT_OPEN')
          if(order.amount!==claims.amount)add('ORDER_AMOUNT_CONFLICT')
          if(order.currency!==claims.currency)add('ORDER_CURRENCY_CONFLICT')
          project=await loadEntity(order.projectEntityId,'project')
          if(!project||name(project.name)!==name(order.projectName))add('MILA_PROJECT_NOT_CONFIRMED')
        }
      }
      if(!reference.historyConfirmed)add('HISTORY_COVERAGE_UNCONFIRMED')
      let allowedOldProof=null
      if(resolutionContext?.kind==='target'){
        const {change,source}=resolutionContext,p=change.plan,t=p.target
        const preceding=precedingInvoiceReferences(report.projection)
        resolutionEvidence={planSha256:change.planSha256,sourceProofId:p.sourceProofId,precedingInvoiceReferences:preceding}
        if(!source||referenceSha256!==p.referenceSha256||!documentContext||documentContext.caseId!==t.caseId||documentContext.documentId!==t.documentId||
           documentContext.bindingSha256!==t.bindingSha256||inputSha256!==t.inputSha256||keys.orderKey!==p.orderKey||
           supplier?.id!==p.sourceSupplierId||keys.invoiceKey===source.invoiceKey||keys.xmlSha256===source.xmlSha256||keys.currency!==source.currency||
           !Array.isArray(preceding)||preceding.length!==1||preceding[0]!==p.sourceNumber)add('CORRECTION_BINDING_CONFLICT')
        else allowedOldProof=p.sourceProofId
      }
      const previous=[...reference.history.map(h=>({...historyKeys(h),source:'verified-history',ref:h.verificationRef})),
        ...reservations.filter(r=>r.proofId!==proofId).map(r=>({...r,source:'local-reservation',ref:r.proofId}))]
      for(const prev of previous){
        const matched=[]
        if(keys.inputSha256===prev.inputSha256||keys.xmlSha256===prev.xmlSha256)matched.push('POSSIBLE_DUPLICATE_BYTES')
        if(keys.invoiceKey&&keys.invoiceKey===prev.invoiceKey)matched.push(keys.amount!==prev.amount||keys.currency!==prev.currency?'DUPLICATE_NUMBER_AMOUNT_CONFLICT':'POSSIBLE_DUPLICATE_NUMBER')
        if(keys.orderKey&&keys.orderKey===prev.orderKey&&!(prev.source==='local-reservation'&&prev.ref===allowedOldProof))matched.push('ORDER_ALREADY_REFERENCED')
        if(matched.length){matched.forEach(add);duplicates.push({source:prev.source,ref:prev.ref,codes:matched})}
      }
    }
  }
  const facts={policy:BUSINESS_POLICY,referenceSha256,revision:reference.revision,inputSha256,reportSha256,
    claims,supplier,order,contact,project,matchingAccount,buyer:reference.buyer,duplicates,codes:[...codes].sort(),...(resolutionEvidence?{resolution:resolutionEvidence}:{})}
  const evidence=Buffer.from(JSON.stringify(facts))
  // Return only safe codes/hashes in the normal response; full comparison evidence stays in the private proof directory.
  const summary={policy:BUSINESS_POLICY,status:codes.length?'BLOCKED':'MATCHED',codes:facts.codes,referenceSha256,reportSha256,
    ...keys,evidenceSha256:sha256(evidence),...(resolutionEvidence?{resolutionPlanSha256:resolutionEvidence.planSha256}:{})}
  return {summary,evidence}
}
