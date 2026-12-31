import test from 'node:test'
import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import { stripTypeScriptTypes } from 'node:module'
import { MAX_PDF_BYTES, MAX_RECEIPT_BYTES, ScanInputError, readScanPdf, readScanImage } from '../lib/scan-input.ts'

const factory = async (path) => {
  const raw = await readFile(new URL(path, import.meta.url), 'utf8')
  const js = stripTypeScriptTypes(raw.replace(/^import .*\n/gm,'').replace(/^export /gm,''))
  return new Function('NextResponse','requireSupabaseUser','ScanInputError','readScanPdf','readScanImage','getDocumentProxy','extractText','detectCategory','classifyDocument','detectVendor','autoCategorizeVendor','classifyReceipt','fetch','process','console',js+'\nreturn POST')
}
const documentFactory = await factory('../app/api/mila/scan-document/route.ts')
const receiptFactory = await factory('../app/api/mila/scan-receipt/route.ts')
const json = (value, status=200) => Response.json(value,{status})
const providerResult = {choices:[{message:{content:JSON.stringify({title:'Synthetic sample',vendor:'Synthetic vendor',amount:12.5,documentType:'rechnung',suggestedCategory:'unklar'})}}]}
function mock({authorized=true,providerMode='valid',key='synthetic-provider-key',parserThrows=false}={}){
  const calls={auth:0,parse:0,provider:[],logs:[]}
  const auth=async()=>{calls.auth++;return authorized?{user:{id:'synthetic-user'},error:null}:{user:null,error:'synthetic-session-denied'}}
  const pdfProxy=async()=>{calls.parse++;if(parserThrows)throw new Error('synthetic-sensitive-parser-detail');return {}}
  const extract=async()=>({text:'Synthetic document test text with amount 12.50 EUR'})
  const category=()=> 'sonstiges'
  const classify=()=>({type:'rechnung',category:'sonstiges',message:'Unverified draft',priority:'normal',confidence:0.6})
  const detect=()=>({vendor:{name:'Synthetic vendor'},confidence:0.5,method:'test'})
  const provider=async(url,init)=>{
    calls.provider.push({url,headers:init.headers,body:JSON.parse(init.body),signal:init.signal,cache:init.cache})
    if(providerMode==='throw')throw new Error('synthetic-sensitive-provider-detail')
    if(providerMode==='error')return json({error:{message:'synthetic-sensitive-provider-detail'}},429)
    if(providerMode==='invalid')return json({choices:[{message:{content:'synthetic-sensitive-model-detail'}}]})
    if(providerMode==='empty')return json({})
    if(providerMode==='empty-object')return json({choices:[{message:{content:'{}'}}]})
    if(providerMode==='array')return json({choices:[{message:{content:'[]'}}]})
    return json(providerResult)
  }
  const logger={log:(...v)=>calls.logs.push(v),error:(...v)=>calls.logs.push(v)}
  const args=[{json:(v,init)=>Response.json(v,init)},auth,ScanInputError,readScanPdf,readScanImage,pdfProxy,extract,category,classify,detect,()=>({category:'sonstiges'}),classify,provider,{env:{GROQ_API_KEY:key}},logger]
  return {document:documentFactory(...args),receipt:receiptFactory(...args),calls}
}
const authHeader={Authorization:'Bearer synthetic-user-token'}
function pdfReq(content='%PDF-1.7\nSynthetic fixture',mime='application/pdf',name='synthetic.pdf',headers={}){
  const form=new FormData()
  form.append('file',new File([content],name,{type:mime}))
  return new Request('https://example.invalid/api/mila/scan-document',{method:'POST',headers:{...authHeader,...headers},body:form})
}
const jpeg='data:image/jpeg;base64,'+Buffer.from([255,216,255,224,0,2,255,217]).toString('base64')
const png='data:image/png;base64,'+Buffer.from([137,80,78,71,13,10,26,10,0]).toString('base64')
function receiptReq(imageBase64=jpeg,headers={}){
  return new Request('https://example.invalid/api/mila/scan-receipt',{method:'POST',headers:{...authHeader,'Content-Type':'application/json',...headers},body:JSON.stringify({imageBase64})})
}

test('both routes refuse unauthenticated requests before reading the body, parsing or using Groq',async()=>{
  for(const name of ['document','receipt']){
    const m=mock({authorized:false})
    const request=name==='document'?pdfReq():receiptReq()
    const response=await m[name](request)
    assert.equal(response.status,401)
    assert.equal(request.bodyUsed,false)
    assert.equal(m.calls.auth,1)
    assert.equal(m.calls.parse,0)
    assert.equal(m.calls.provider.length,0)
  }
})

test('PDF scanner accepts a bounded, authenticated synthetic fixture; only document text goes to Groq',async()=>{
  const m=mock()
  const response=await m.document(pdfReq())
  assert.equal(response.status,200)
  assert.equal((await response.json()).success,true)
  assert.equal(m.calls.parse,1)
  assert.equal(m.calls.provider.length,1)
  assert.match(JSON.stringify(m.calls.provider[0].body),/Synthetic document test text/)
  assert.doesNotMatch(JSON.stringify(m.calls.provider[0].body),/synthetic-user-token|synthetic-user/)
  assert.equal(m.calls.provider[0].headers.Authorization,'Bearer synthetic-provider-key')
  assert.equal(m.calls.provider[0].cache,'no-store')
  assert.ok(m.calls.provider[0].signal instanceof AbortSignal)
  assert.deepEqual(m.calls.logs,[])
})

test('PDF scanner refuses false magic, wrong MIME, empty content or wrong envelope before parser/provider',async()=>{
  for(const [request,status] of [
    [pdfReq('not a pdf'),415],
    [pdfReq('%PDF-1.7','image/png'),415],
    [pdfReq(''),400],
    [new Request('https://example.invalid/',{method:'POST',body:'garbage',headers:{'Content-Type':'text/plain'}}),415],
  ]){
    const m=mock()
    assert.equal((await m.document(request)).status,status)
    assert.equal(m.calls.parse,0)
    assert.equal(m.calls.provider.length,0)
  }
})

test('PDF limit checks declared body size and actual file size',async()=>{
  let m=mock()
  assert.equal((await m.document(pdfReq('%PDF-1.7','application/pdf','test.pdf',{'Content-Length':String(MAX_PDF_BYTES+65537)}))).status,413)
  assert.equal(m.calls.parse,0)
  m=mock()
  assert.equal((await m.document(pdfReq('%PDF-'+ 'x'.repeat(MAX_PDF_BYTES)))).status,413)
  assert.equal(m.calls.parse,0)
  assert.equal(m.calls.provider.length,0)
})

test('receipt scanner accepts embedded JPEG and PNG preflight fixtures only after auth',async()=>{
  for(const image of [jpeg,png]){
    const m=mock()
    const response=await m.receipt(receiptReq(image))
    assert.equal(response.status,200)
    assert.equal((await response.json()).success,true)
    assert.equal(m.calls.provider.length,1)
    assert.match(JSON.stringify(m.calls.provider[0].body),/data:image\//)
    assert.doesNotMatch(JSON.stringify(m.calls.provider[0].body),/synthetic-user-token|synthetic-user/)
    assert.equal(m.calls.provider[0].cache,'no-store')
    assert.ok(m.calls.provider[0].signal instanceof AbortSignal)
    assert.deepEqual(m.calls.logs,[])
  }
})

test('receipt scanner refuses arbitrary URLs, SVG, mismatched MIME, invalid Base64 and JSON',async()=>{
  for(const [req,status] of [
    [receiptReq('https://example.invalid/image.jpg'),415],
    [receiptReq('data:image/svg+xml;base64,PHN2Zz4='),415],
    [receiptReq(jpeg.replace('image/jpeg','image/png')),415],
    [receiptReq('data:image/jpeg;base64,!!!='),400],
    [receiptReq('data:image/jpeg;base64,AAAA'),415],
    [receiptReq(12),400],
    [new Request('https://example.invalid/',{method:'POST',headers:{'Content-Type':'application/json'},body:'{'}),400],
  ]){
    const m=mock()
    assert.equal((await m.receipt(req)).status,status)
    assert.equal(m.calls.provider.length,0)
  }
})

test('actual streamed image request bytes are bounded without reliable Content-Length',async()=>{
  const m=mock()
  const limit=Math.ceil(MAX_RECEIPT_BYTES/3)*4+1024
  const stream=new ReadableStream({start(controller){controller.enqueue(new Uint8Array(limit+1));controller.close()}})
  const request=new Request('https://example.invalid/',{method:'POST',headers:{'Content-Type':'application/json','Content-Length':'1'},body:stream,duplex:'half'})
  assert.equal((await m.receipt(request)).status,413)
  assert.equal(m.calls.provider.length,0)
})

test('receipt decoded size is independently bounded',async()=>{
  const raw=Buffer.alloc(MAX_RECEIPT_BYTES+1)
  raw.set([255,216,255])
  const m=mock()
  assert.equal((await m.receipt(receiptReq('data:image/jpeg;base64,'+raw.toString('base64')))).status,413)
  assert.equal(m.calls.provider.length,0)
})

test('provider failures and invalid model output never expose provider details or log content',async()=>{
  for(const providerMode of ['throw','error','invalid','array','empty','empty-object']){
    for(const name of ['document','receipt']){
      const m=mock({providerMode})
      const response=await m[name](name==='document'?pdfReq():receiptReq())
      assert.equal((await response.clone().json()).success,false)
      assert.ok(response.status>=400)
      assert.doesNotMatch(await response.text(),/synthetic-sensitive/)
      assert.deepEqual(m.calls.logs,[])
    }
  }
})

test('PDF parser failure returns generic error and never calls provider',async()=>{
  const m=mock({parserThrows:true})
  const response=await m.document(pdfReq())
  assert.equal(response.status,500)
  assert.doesNotMatch(await response.text(),/synthetic-sensitive/)
  assert.deepEqual(m.calls.logs,[])
  assert.equal(m.calls.provider.length,0)
})

test('missing provider key stops without consuming body or calling provider',async()=>{
  for(const name of ['document','receipt']){
    const m=mock({key:''})
    const request=name==='document'?pdfReq():receiptReq()
    assert.equal((await m[name](request)).status,500)
    assert.equal(request.bodyUsed,false)
    assert.equal(m.calls.provider.length,0)
  }
})

test('known upload entry points forward authenticated sessions and check account/active client before applying scan',async()=>{
  for(const path of ['../components/ui/receipt-upload.tsx','../app/neue-buchungen/page.tsx']){
    const source=await readFile(new URL(path,import.meta.url),'utf8')
    assert.match(source,/supabase\.auth\.getSession\(\)/)
    assert.match(source,/Authorization:\s*`Bearer/)
    assert.match(source,/getActiveClientId\(\)/)
    assert.match(source,/await currentToken\(\)/)
    assert.match(source,/Groq/)
  }
})
