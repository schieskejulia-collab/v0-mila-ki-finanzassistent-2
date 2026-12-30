import test from 'node:test'
import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import { stripTypeScriptTypes } from 'node:module'
import { calculateAufmass, aufmassSummary } from '../lib/aufmass-draft.ts'
import { isMilaSupabaseUrl } from '../lib/mila-project.ts'

const inputs={width:'3,80',height:'2,40',openings:[{label:'Tür',width:'0,90',height:'2,00'}]}
const requestId='01234567-89ab-4cde-8f01-23456789abcd'
const source=await readFile(new URL('../app/api/aufmass/route.ts',import.meta.url),'utf8')
const makeRoute=new Function('NextResponse','createClient','isMilaSupabaseUrl','calculateAufmass','aufmassSummary','process',stripTypeScriptTypes(source.replace(/^import .*\n/gm,'').replace(/^export /gm,''))+'\nreturn POST')
const env={NEXT_PUBLIC_SUPABASE_URL:'https://fivygrmtgenoiafvfmzk.supabase.co',NEXT_PUBLIC_SUPABASE_ANON_KEY:'synthetic-anon'}
const req=(body,token='test-token')=>new Request('https://example.invalid/api/aufmass',{method:'POST',headers:{'Content-Type':'application/json',...(token?{Authorization:'Bearer '+token}:{})},body:JSON.stringify(body)})
const body={clientId:'client-a',requestId,confirmedSave:true,input:inputs}
function setup({invalidAuth=false,foreign=false,duplicate=false,wrongDuplicate=false,saveError=false,wrongProject=false}={}){
 const calls={insert:[],queries:[],clients:[]}
 const db={auth:{getUser:async()=>({data:{user:invalidAuth?null:{id:'owner-a'}},error:invalidAuth?{}:null})},from(table){
   const filters=[]
   const query={select(){calls.queries.push({table,filters});return this},eq(k,v){filters.push([k,v]);return this},maybeSingle:async()=>{
     const row=table==='clients'?{id:'client-a',user_id:foreign?'other':'owner-a'}:{id:requestId,user_id:'owner-a',client_id:wrongDuplicate?'client-b':'client-a',summary:aufmassSummary(calculateAufmass(inputs)),source_reference:'aufmass-draft-v1'}
     return {data:filters.every(([k,v])=>row[k]===v)?row:null,error:null}
   },insert(row){calls.insert.push({table,row});return this},single:async()=>duplicate?{data:null,error:{code:'23505'}}:saveError?{data:null,error:{message:'secret detail'}}:{data:{id:requestId},error:null}}
   return query
 }}
 const route=makeRoute({json:(data,init)=>Response.json(data,init)},(url,key,options)=>{calls.clients.push({url,key,options});return db},isMilaSupabaseUrl,calculateAufmass,aufmassSummary,{env:wrongProject?{...env,NEXT_PUBLIC_SUPABASE_URL:'https://wrong.invalid'}:env})
 return {route,calls}
}
test('exact integer millimetre geometry: 3.80 × 2.40 minus 0.90 × 2.00 = 7.32 m²',()=>{
 const x=calculateAufmass(inputs)
 assert.equal(x.wall_area_mm2,9120000)
 assert.equal(x.deductions_mm2,1800000)
 assert.equal(x.net_area_mm2,7320000)
 assert.match(aufmassSummary(x),/7,32 m²/)
 assert.match(aufmassSummary(x),/ungeprüfter Entwurf/)
})
test('unfilled, negative, zero, NaN, excessive precision and invalid dimensions cannot be calculated',()=>{
 for(const width of ['', 'NaN','-1','0','0,0001','51','1e2','Infinity','1,2.3']) assert.throws(()=>calculateAufmass({...inputs,width}))
 assert.throws(()=>calculateAufmass({...inputs,openings:[{label:'Tür',width:'4',height:'2'}]}))
 assert.throws(()=>calculateAufmass({...inputs,openings:[{label:'Tür',width:'3,8',height:'2,4'},{label:'Fenster',width:'1',height:'1'}]}))
})
test('no openings uses gross area; hundredths of mm² retained as exact integers',()=>{
 const x=calculateAufmass({width:'0.001',height:'0,001',openings:[]})
 assert.equal(x.net_area_mm2,1)
})
test('explicitly saves only one new unapproved case in the selected owned client',async()=>{
 const {route,calls}=setup()
 const r=await route(req({...body,user_id:'attacker',status:'done',handoff_ready:true,summary:'FAKE',input:{...inputs,result:1234}}))
 assert.equal(r.status,200)
 assert.equal(calls.insert.length,1)
 const {table,row}=calls.insert[0]
 assert.equal(table,'mila_intake_cases')
 assert.equal(row.user_id,'owner-a');assert.equal(row.client_id,'client-a')
 assert.equal(row.status,'new');assert.equal(row.requires_human,true);assert.equal(row.handoff_ready,false)
 assert.match(row.summary,/7,32 m²/)
 assert.ok(!row.summary.includes('FAKE'))
 assert.equal(calls.clients[0].key,'synthetic-anon')
})
test('missing confirmation or missing login prevents any insert',async()=>{
 const {route,calls}=setup()
 assert.equal((await route(req({...body,confirmedSave:false}))).status,400)
 assert.equal((await route(req(body,''))).status,401)
 assert.equal(calls.insert.length,0)
})
test('invalid auth, foreign client or wrong project prevent any insert',async()=>{
 for(const [options,status] of [[{invalidAuth:true},401],[{foreign:true},404],[{wrongProject:true},503]]) {
   const {route,calls}=setup(options)
   assert.equal((await route(req(body))).status,status)
   assert.equal(calls.insert.length,0)
 }
})
test('invalid geometry never inserts',async()=>{
 const {route,calls}=setup()
 assert.equal((await route(req({...body,input:{...inputs,width:'0'}}))).status,400)
 assert.equal(calls.insert.length,0)
})
test('retry of identical saved request returns same case; foreign collision denied',async()=>{
 let {route}=setup({duplicate:true})
 assert.equal((await route(req(body))).status,200)
 ;({route}=setup({duplicate:true,wrongDuplicate:true}))
 assert.equal((await route(req(body))).status,409)
})
test('unconfirmed write remains an error; no database internals leaked',async()=>{
 const {route}=setup({saveError:true})
 const r=await route(req(body));assert.equal(r.status,503)
 assert.ok(!(await r.text()).includes('secret detail'))
})
test('active Aufmaß no longer accesses legacy tables or creates a case on mount',async()=>{
 const src=await readFile(new URL('../app/aufmass/page.tsx',import.meta.url),'utf8')
 for(const table of ['cases','geometries','measurements','calculation_results']) assert.ok(!src.includes(`from('${table}')`))
 assert.match(src,/Als ungeprüften Vorgang speichern/)
 assert.match(src,/mila-active-client-change/)
})
test('archive explicitly scopes both queries by owner and client; errors not shown as empty results',async()=>{
 const src=await readFile(new URL('../app/uebergaben/page.tsx',import.meta.url),'utf8')
 assert.match(src,/\.eq\('user_id',uid\)\.eq\('client_id',clientId\)/)
 assert.match(src,/\.eq\('user_id',uid\)\.in\('case_id'/)
 assert.match(src,/error \? null : handoffs\.length/)
 assert.match(src,/sequence\.current === run/)
 assert.match(src,/Eine tatsächliche Übermittlung wird damit nicht bestätigt/)
})
test('contact opens a support email draft only after required fields are filled',async()=>{
 const src=await readFile(new URL('../app/kontakt/page.tsx',import.meta.url),'utf8')
 assert.match(src,/if\(!name\.trim\(\)\|\|!email\.trim\(\)\|\|!message\.trim\(\)\)/)
 assert.match(src,/Support-E-Mail vorbereiten/)
 assert.ok(!src.includes('Bescheid oder Schreiben'))
 assert.ok(!src.includes('komme gerade allein nicht weiter'))
})
