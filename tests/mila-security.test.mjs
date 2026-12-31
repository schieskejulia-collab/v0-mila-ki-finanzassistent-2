import test from 'node:test'
import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import { stripTypeScriptTypes } from 'node:module'
import { isMilaSupabaseUrl } from '../lib/mila-project.ts'
import { hasUnexpiredPortalLink, resolveClientPortal } from '../lib/client-portal-security.ts'

const correct = 'https://fivygrmtgenoiafvfmzk.supabase.co'
const variants = [undefined,'', 'http://fivygrmtgenoiafvfmzk.supabase.co', correct+'.invalid', 'https://other.invalid/?url='+correct,correct+'/path',correct+'?x=1',correct+'#fragment',correct+':8443','https://other.supabase.co']

test('exact project URL permitted; other origins, paths and parameters rejected', () => {
  for (const value of [correct, correct+'/', ' '+correct+' ']) assert.equal(isMilaSupabaseUrl(value),true)
  for (const value of variants) assert.equal(isMilaSupabaseUrl(value),false)
})

test('service-role client refuses missing or foreign projects before creating client', async () => {
  const source = await readFile(new URL('../lib/supabase-admin.ts', import.meta.url), 'utf8')
  const js = stripTypeScriptTypes(source.replace(/^import .*\n/gm,'')).replace('export function','function')
  const build = new Function('process','createClient','isMilaSupabaseUrl',js+'\nreturn getSupabaseAdmin')
  for (const url of variants) {
    let calls=0
    const getAdmin=build({env:{NEXT_PUBLIC_SUPABASE_URL:url,SUPABASE_SERVICE_ROLE_KEY:'fake-key'}},()=>{calls++},isMilaSupabaseUrl)
    assert.throws(getAdmin)
    assert.equal(calls,0)
  }
  let calls=0
  assert.throws(build({env:{NEXT_PUBLIC_SUPABASE_URL:correct}},()=>{calls++},isMilaSupabaseUrl))
  assert.equal(calls,0)
  build({env:{NEXT_PUBLIC_SUPABASE_URL:correct,SUPABASE_SERVICE_ROLE_KEY:'fake-key'}},(url,key,opts)=>{
    calls++;assert.equal(url,correct);assert.equal(opts.auth.persistSession,false)
  },isMilaSupabaseUrl)()
  assert.equal(calls,1)
})

test('expiry must be present, parseable and strictly in the future', () => {
  const now=Date.parse('2026-12-30T00:00:00Z')
  for (const value of [null,undefined,'','invalid','2026-12-30T00:00:00Z','2026-12-29T23:59:59Z']) assert.equal(hasUnexpiredPortalLink(value,now),false)
  assert.equal(hasUnexpiredPortalLink('2026-12-30T00:00:01Z',now),true)
})

const routeSource=await readFile(new URL('../app/api/client-portal/link/route.ts',import.meta.url),'utf8')
const linkJs=stripTypeScriptTypes(routeSource.replace(/^import .*\n/gm,'')).replace('export async function POST','async function POST')
const makeLink=new Function('NextResponse','getSupabaseAdmin','hasUnexpiredPortalLink',linkJs+'\nreturn POST')
function mockLink({existing=null,lookupError=false,revokeError=false,insertError=false,createdExpiry}={}) {
  const calls={lookups:0,revokes:0,inserts:[]}
  const admin={auth:{getUser:async()=>({data:{user:{id:'owner'}},error:null})},from(table){
    const query={
      select(){return this},eq(){return this},order(){return this},limit(){return this},
      async maybeSingle(){
        if(table==='clients')return {data:{id:'client',name:'Client'},error:null}
        if(table==='mila_intake_cases')return {data:{id:'case',subject:'Case'},error:null}
        calls.lookups++
        return {data:existing,error:lookupError?{message:'private detail'}:null}
      },
      update(){calls.revokes++;return {eq(){return this},then(resolve){resolve({error:revokeError?{message:'private detail'}:null})}} },
      insert(value){calls.inserts.push(value);return {select(){return this},async single(){return {data:insertError?null:{token:'new-token',expires_at:createdExpiry===null?null:createdExpiry||value.expires_at},error:insertError?{message:'private detail'}:null}}}}
    }
    return query
  }}
  return {calls,route:makeLink({json:(data,init)=>Response.json(data,init)},()=>admin,hasUnexpiredPortalLink)}
}
const linkRequest=()=>new Request('https://example.invalid/api/client-portal/link',{method:'POST',headers:{authorization:'Bearer synthetic','content-type':'application/json'},body:JSON.stringify({clientId:'client',caseId:'case'})})

test('link creation preserves valid expiry, rotates missing expiry',async()=>{
  const existing={token:'old-token',expires_at:'2099-01-01T00:00:00Z'}
  const valid=mockLink({existing})
  const response=await valid.route(linkRequest())
  assert.equal(response.status,200)
  assert.match((await response.json()).url,/old-token/)
  assert.equal(valid.calls.inserts.length,0)
  const missing=mockLink({existing:{token:'old-token',expires_at:null}})
  const renewed=await missing.route(linkRequest())
  assert.equal(renewed.status,200)
  assert.equal(missing.calls.revokes,1)
  assert.equal(missing.calls.inserts.length,1)
  assert.equal(hasUnexpiredPortalLink(missing.calls.inserts[0].expires_at),true)
})
test('link creation fails closed on lookup, revoke, insert or missing new expiry',async()=>{
  for (const [options,insertCount] of [[{lookupError:true},0],[{revokeError:true},0],[{insertError:true},1],[{createdExpiry:null},1]]) {
    const {route,calls}=mockLink(options)
    const response=await route(linkRequest())
    assert.equal(response.status,500)
    assert.doesNotMatch(await response.text(),/private detail/)
    assert.equal(calls.lookups,1)
    assert.equal(calls.inserts.length,insertCount)
  }
})

const portalSource=await readFile(new URL('../app/api/client-portal/route.ts',import.meta.url),'utf8')
const portalJs=stripTypeScriptTypes(portalSource.replace(/^import .*\n/gm,'')).replaceAll('export async function','async function')
const makePortal=new Function('NextResponse','getSupabaseAdmin','resolveClientPortal',portalJs+'\nreturn {GET,POST}')
test('both portal read and answer handlers deny invalid or unverifiable links without other queries',async()=>{
  for (const [result,status] of [[{data:null,error:null},404],[{data:{active:true,user_id:'owner',client_id:'client',case_id:'case',expires_at:null},error:null},404],[{data:null,error:{message:'private detail'}},500]]) {
    let calls=0
    const admin={from(table){
      calls++;assert.equal(table,'client_upload_links')
      return {select(){return this},eq(){return this},async maybeSingle(){return result}}
    }}
    const {GET,POST}=makePortal({json:(data,init)=>Response.json(data,init)},()=>admin,resolveClientPortal)
    const get=await GET(new Request('https://example.invalid/api/client-portal?token=synthetic'))
    const post=await POST(new Request('https://example.invalid/api/client-portal',{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify({token:'synthetic',questionId:'question',answer:'synthetic'})}))
    for (const response of [get,post]) {
      assert.equal(response.status,status)
      assert.doesNotMatch(await response.text(),/private detail/)
    }
    assert.equal(calls,2)
  }
})
