import test from 'node:test'
import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import { stripTypeScriptTypes } from 'node:module'
import { clientUploadContentType, hasSafeXmlEnvelope } from '../lib/client-portal-upload.ts'

// Execute the real POST handler locally against a fake service. No live
// Supabase credentials, files, users or deployments are involved.
const source = await readFile(new URL('../app/api/client-portal/upload/route.ts', import.meta.url), 'utf8')
const imports = /^import .*\n/gm
const js = stripTypeScriptTypes(source.replace(imports, ''))
const makeRoute = new Function('NextResponse', 'getSupabaseAdmin', 'clientUploadContentType', 'hasSafeXmlEnvelope', js.replace('export async function POST', 'async function POST') + '\nreturn POST')
const xml = '<?xml version="1.0"?><Invoice><ID>MILA-SYNTHETIC-01</ID></Invoice>'
const link = {user_id:'test-owner', client_id:'test-client', case_id:'test-case', expires_at:'2099-01-01T00:00:00Z'}

function mock({invalidLink=false, insertFails=false}={}) {
  const calls = {uploads:[], inserts:[], removes:[], updates:[]}
  const admin = {
    from(table) {
      const query = {
        select() { return this },
        eq() { return this },
        maybeSingle: async () => ({error:null, data:invalidLink?null:link}),
        insert: async (value) => { calls.inserts.push({table,value}); return {error:insertFails?{message:'synthetic db error'}:null} },
        update(value) { calls.updates.push({table,value}); return this }
      }
      return query
    },
    storage: {from(bucket) { return {
      async upload(path, bytes, options) { calls.uploads.push({bucket,path,bytes,options}); return {error:null} },
      async remove(paths) { calls.removes.push({bucket,paths}); return {error:null} }
    }}}
  }
  const route=makeRoute({json: (data, init={}) => Response.json(data,init)},()=>admin,clientUploadContentType,hasSafeXmlEnvelope)
  return {route,calls}
}
function request(name,body,type) {
  const form=new FormData()
  form.set('token','synthetic-test-token')
  form.set('file', new File([body],name,{type}))
  return new Request('https://example.invalid/api/client-portal/upload',{method:'POST',body:form})
}
test('real handler accepts generic browser XML, stores original bytes in private bucket path and associates case', async () => {
  const {route,calls}=mock()
  const response=await route(request('muster.xml',xml,'application/octet-stream'))
  assert.equal(response.status,200)
  assert.equal(calls.uploads.length,1)
  const {bucket,path,bytes,options}=calls.uploads[0]
  assert.equal(bucket,'client-uploads')
  assert.match(path,/^test-owner\/test-client\/[^/]+-muster\.xml$/)
  assert.equal(new TextDecoder().decode(bytes),xml)
  assert.equal(options.contentType,'application/xml')
  assert.equal(options.upsert,false)
  assert.equal(calls.inserts[0].value.user_id,'test-owner')
  assert.equal(calls.inserts[0].value.client_id,'test-client')
  assert.equal(calls.inserts[0].value.case_id,'test-case')
  assert.equal(calls.inserts[0].value.file_url,path)
  assert.equal(calls.inserts[0].value.status,'neu')
})
test('real handler rejects disguised binary before storage or document insert', async () => {
  const {route,calls}=mock()
  const response=await route(request('unsafe.xml',new Uint8Array([0x50,0x4b,0x03,0x04]),'application/octet-stream'))
  assert.equal(response.status,400)
  assert.equal(calls.uploads.length,0)
  assert.equal(calls.inserts.length,0)
})
test('real handler rejects invalid link before any storage write', async () => {
  const {route,calls}=mock({invalidLink:true})
  const response=await route(request('muster.xml',xml,'text/xml'))
  assert.equal(response.status,404)
  assert.equal(calls.uploads.length,0)
})
test('real handler keeps PDF intake unchanged', async () => {
  const {route,calls}=mock()
  const response=await route(request('beleg.pdf','%PDF-1.7','application/pdf'))
  assert.equal(response.status,200)
  assert.equal(calls.uploads[0].options.contentType,'application/pdf')
})
test('real handler removes the original from storage if document association fails', async () => {
  const {route,calls}=mock({insertFails:true})
  const response=await route(request('muster.xml',xml,'text/xml'))
  assert.equal(response.status,500)
  assert.deepEqual(calls.removes,[{bucket:'client-uploads',paths:[calls.uploads[0].path]}])
  assert.equal(calls.updates.length,0)
})

