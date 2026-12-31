import test from 'node:test'
import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import { stripTypeScriptTypes } from 'node:module'
import { clientUploadContentType, hasMatchingUploadContent } from '../lib/client-portal-upload.ts'

// Execute the real POST handler locally against a fake service. No live
// Supabase credentials, files, users or deployments are involved.
import { resolveClientPortal } from '../lib/client-portal-security.ts'

const source = await readFile(new URL('../app/api/client-portal/upload/route.ts', import.meta.url), 'utf8')
const imports = /^import .*\n/gm
const js = stripTypeScriptTypes(source.replace(imports, ''))
const makeRoute = new Function('NextResponse', 'getSupabaseAdmin', 'clientUploadContentType', 'hasMatchingUploadContent', 'resolveClientPortal', js.replace('export async function POST', 'async function POST') + '\nreturn POST')
const xml = '<?xml version="1.0"?><Invoice><ID>MILA-SYNTHETIC-01</ID></Invoice>'
const link = {user_id:'test-owner', client_id:'test-client', case_id:'test-case', active:true, expires_at:'2099-01-01T00:00:00Z'}

function mock({invalidLink=false, insertFails=false, expiresAt=link.expires_at, lookupFails=false, wrongCase=false, wrongClient=false}={}) {
  const calls = {uploads:[], inserts:[], removes:[], updates:[], queries:[]}
  const admin = {
    from(table) {
      const rows = {
        client_upload_links: invalidLink ? [] : [{ ...link, token:'synthetic-test-token',expires_at:expiresAt }],
        clients: [{id:'test-client',name:'Test',user_id:wrongClient?'other-owner':'test-owner'}],
        mila_intake_cases: [{id:'test-case',subject:'Test case',user_id:'test-owner',client_id:wrongCase?'other-client':'test-client'}],
      }
      const filters = []
      const query = {
        select(columns) { calls.queries.push({table,columns}); return this },
        eq(key,value) { filters.push([key,value]); return this },
        maybeSingle: async () => ({
          error: lookupFails && table==='client_upload_links' ? {message:'synthetic secret db detail'} : null,
          data:(rows[table]||[]).find(row=>filters.every(([key,value])=>row[key]===value))||null
        }),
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
  const route=makeRoute({json: (data, init={}) => Response.json(data,init)},()=>admin,clientUploadContentType,hasMatchingUploadContent,resolveClientPortal)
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

test('expired, missing and malformed expiry cannot write to storage', async () => {
  for (const expiresAt of ['2000-01-01T00:00:00Z',null,'not-a-date']) {
    const {route,calls}=mock({expiresAt})
    assert.equal((await route(request('muster.xml',xml,'text/xml'))).status,404)
    assert.equal(calls.uploads.length,0)
    assert.equal(calls.inserts.length,0)
  }
})
test('expiry lookup failure does not retry without expiry or expose database details', async () => {
  const {route,calls}=mock({lookupFails:true})
  const response=await route(request('muster.xml',xml,'text/xml'))
  assert.equal(response.status,500)
  assert.doesNotMatch(await response.text(),/synthetic secret/)
  assert.equal(calls.queries.length,1)
  assert.match(calls.queries[0].columns,/expires_at/)
  assert.equal(calls.uploads.length,0)
})
test('server rejects links with incompatible owner, client or case', async () => {
  for (const options of [{wrongCase:true},{wrongClient:true}]) {
    const {route,calls}=mock(options)
    assert.equal((await route(request('muster.xml',xml,'text/xml'))).status,404)
    assert.equal(calls.uploads.length,0)
    assert.equal(calls.inserts.length,0)
  }
})
test('fake PDF, JPEG, PNG and WebP are all rejected before storage', async () => {
  for (const [filename,mime] of [['a.pdf','application/pdf'],['a.jpg','image/jpeg'],['a.png','image/png'],['a.webp','image/webp']]) {
    const {route,calls}=mock()
    assert.equal((await route(request(filename,'<html>not an invoice</html>',mime))).status,400)
    assert.equal(calls.uploads.length,0)
    assert.equal(calls.inserts.length,0)
  }
})

test('legacy-encoded XML and PI survive the HTTP intake with identical original bytes', async () => {
  const original=Buffer.from('<?xml version="1.0" encoding="ISO-8859-1"?><?xml-stylesheet type="text/xsl" href="https://example.invalid/synthetic.xsl"?><Invoice><Name>Müller</Name></Invoice>', 'latin1')
  const {route,calls}=mock()
  const response=await route(request('muster.xml',original,'application/octet-stream'))
  assert.equal(response.status,200)
  assert.deepEqual(Buffer.from(calls.uploads[0].bytes),original)
  assert.equal(calls.inserts.length,1)
  assert.equal(calls.uploads[0].options.contentType,'application/xml')
})

test('legacy encoding cannot bypass a foreign case or dangerous XML restriction', async () => {
  const original=Buffer.from('<?xml version="1.0" encoding="ISO-8859-1"?><?custom?><Invoice><Name>Müller</Name></Invoice>', 'latin1')
  const wrong=mock({wrongCase:true})
  assert.equal((await wrong.route(request('muster.xml',original,'text/xml'))).status,404)
  assert.equal(wrong.calls.uploads.length,0)
  const unsafe=Buffer.from('<?xml version="1.0" encoding="ISO-8859-1"?><?custom?><!DOCTYPE Invoice [<!ENTITY x "ü">]><Invoice>&x;</Invoice>','latin1')
  const good=mock()
  const response=await good.route(request('unsafe.xml',unsafe,'text/xml'))
  assert.equal(response.status,400)
  assert.match((await response.json()).error,/ISO-8859-1/)
  assert.equal(good.calls.uploads.length,0)
  assert.equal(good.calls.inserts.length,0)
})
