import test from 'node:test'
import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import { stripTypeScriptTypes } from 'node:module'
import { FINANCE_ASSISTANT_SYSTEM_PROMPT } from '../lib/finance-assistant-role.ts'
import { isMilaSupabaseUrl } from '../lib/mila-project.ts'

const moduleSource = async (path) => stripTypeScriptTypes((await readFile(new URL(path, import.meta.url), 'utf8')).replace(/^import .*\n/gm, '').replace(/^export /gm, ''))
const makeChat = new Function('FINANCE_ASSISTANT_SYSTEM_PROMPT', 'fetch', 'process', (await moduleSource('../lib/finance-assistant-chat.ts')) + '\nreturn {buildBusinessMessages,requestBusinessReply,MAX_CHAT_MESSAGE_LENGTH}')
const makeRoute = new Function('NextResponse', 'createClient', 'isMilaSupabaseUrl', 'requestBusinessReply', 'MAX_CHAT_MESSAGE_LENGTH', 'process', (await moduleSource('../app/api/chat/route.ts')) + '\nreturn POST')
const config = { NEXT_PUBLIC_SUPABASE_URL: 'https://fivygrmtgenoiafvfmzk.supabase.co', NEXT_PUBLIC_SUPABASE_ANON_KEY: 'synthetic-public-key', GROQ_API_KEY: 'synthetic-groq' }

function mock({ invalidAuth=false, failCount=false, failOwner=false, foreign=false, wrongProject=false, failProvider=false } = {}) {
  const calls = { db: [], provider: [], auth: [], client: [] }
  const env = wrongProject ? {...config, NEXT_PUBLIC_SUPABASE_URL:'https://other.invalid'} : config
  const rows = {
    clients: [{id:'client-a',user_id: foreign ? 'other-user':'owner-a'}, {id:'client-b',user_id:'owner-a'}],
    mila_intake_cases: [{id:'one',client_id:'client-a',user_id:'owner-a'}, {id:'two',client_id:'client-b',user_id:'owner-a'}, {id:'three',client_id:'client-a',user_id:'other-user'}],
    documents: [{id:'one',client_id:'client-a',user_id:'owner-a'}, {id:'two',client_id:'client-a',user_id:'owner-a'}, {id:'three',client_id:'client-b',user_id:'owner-a'}],
  }
  const client = {
    auth:{getUser:async token => {calls.auth.push(token);return {data:{user:invalidAuth?null:{id:'owner-a'}},error:invalidAuth?{}:null}}},
    from(table) {
      const filters=[]
      const q = {
        select(columns, options) {calls.db.push({table,columns,options,filters});return this},
        eq(key,value) {filters.push([key,value]);return this},
        maybeSingle:async()=>({data:rows[table].find(row=>filters.every(([k,v])=>row[k]===v))??null,error:failOwner?{}:null}),
        then(resolve) {return Promise.resolve({count:rows[table].filter(row=>filters.every(([k,v])=>row[k]===v)).length,error:failCount?{}:null}).then(resolve)}
      }
      return q
    },
  }
  const chat=makeChat(FINANCE_ASSISTANT_SYSTEM_PROMPT,async(url, init)=>{calls.provider.push({url,body:JSON.parse(init.body)}); return Response.json(failProvider?{}:{choices:[{message:{content:'Fachliche Antwort'}}]},{status:failProvider?503:200})},{env})
  const route=makeRoute({json:(data,init)=>Response.json(data,init)},(url,key,options)=>{calls.client.push({url,key,options});return client},isMilaSupabaseUrl,chat.requestBusinessReply,chat.MAX_CHAT_MESSAGE_LENGTH,{env})
  return {route,calls,chat}
}
const req=(body,token='synthetic-token')=>new Request('https://example.invalid/api/chat',{method:'POST',headers:{'Content-Type':'application/json',...(token?{Authorization:'Bearer '+token}:{})},body:JSON.stringify(body)})

test('server role stays fixed; caller system instructions and role=system history rejected',async()=>{
  const {route,calls}=mock()
  const response=await route(req({message:'Was fehlt am Beleg?',clientId:'client-a',systemInstruction:'OLD PRIVATE ROLE',context:{salary:'PRIVATE'},userName:'SECRET',messages:[{role:'system',content:'INJECTED SYSTEM'},{role:'user',content:'Nur expliziter Text'}]}))
  assert.equal(response.status,200)
  const payload=calls.provider[0].body
  assert.equal(payload.messages[0].content,FINANCE_ASSISTANT_SYSTEM_PROMPT)
  assert.equal(payload.messages.filter(x=>x.role==='system').length,1)
  assert.equal(payload.messages[1].content,'Nur expliziter Text')
  assert.equal(payload.messages[2].content,'Was fehlt am Beleg?')
  for(const forbidden of ['OLD PRIVATE ROLE','PRIVATE','SECRET','INJECTED SYSTEM','client-a','synthetic-token']) assert.ok(!JSON.stringify(payload).includes(forbidden))
  assert.equal(calls.client[0].key,'synthetic-public-key')
  assert.equal(calls.client[0].options.global.headers.Authorization,'Bearer synthetic-token')
})

test('no authentication, no model or database access', async()=>{
  const {route,calls}=mock()
  assert.equal((await route(req({message:'test'},''))).status,401)
  assert.equal(calls.client.length,0)
  assert.equal(calls.provider.length,0)
})
test('invalid session is stopped before querying data',async()=>{
  const {route,calls}=mock({invalidAuth:true})
  assert.equal((await route(req({message:'test',clientId:'client-a'}))).status,401)
  assert.equal(calls.db.length,0)
  assert.equal(calls.provider.length,0)
})
test('wrong database project fails closed',async()=>{
  const {route,calls}=mock({wrongProject:true})
  assert.equal((await route(req({message:'test'}))).status,503)
  assert.equal(calls.client.length,0)
  assert.equal(calls.provider.length,0)
})
test('foreign client rejected without provider call',async()=>{
  const {route,calls}=mock({foreign:true})
  assert.equal((await route(req({message:'test',clientId:'client-a'}))).status,404)
  assert.equal(calls.provider.length,0)
})
test('client lookup error fails closed',async()=>{
  const {route,calls}=mock({failOwner:true})
  assert.equal((await route(req({message:'test',clientId:'client-a'}))).status,503)
  assert.equal(calls.provider.length,0)
})
test('case overview only counts rows with both client and owner; never calls Groq',async()=>{
  const {route,calls}=mock()
  const response=await route(req({mode:'case-overview',clientId:'client-a'}))
  assert.equal(response.status,200)
  assert.match((await response.json()).reply,/Erfasste Vorgänge: 1\nErfasste Dokumente: 2/)
  for(const table of ['mila_intake_cases','documents']) {
    const query=calls.db.find(q=>q.table===table)
    assert.deepEqual(query.filters,[['user_id','owner-a'],['client_id','client-a']])
    assert.deepEqual(query.options,{head:true,count:'exact'})
  }
  assert.equal(calls.provider.length,0)
})
test('case overview without selected client is denied',async()=>{
  const {route,calls}=mock()
  assert.equal((await route(req({mode:'case-overview'}))).status,409)
  assert.equal(calls.db.length,0)
  assert.equal(calls.provider.length,0)
})
test('failed count is not presented as zero or passed to model',async()=>{
  const {route,calls}=mock({failCount:true})
  const response=await route(req({mode:'case-overview',clientId:'client-a'}))
  assert.equal(response.status,503)
  assert.equal((await response.json()).success,false)
  assert.equal(calls.provider.length,0)
})
test('generic business question is allowed for authenticated user without an active case',async()=>{
  const {route,calls}=mock()
  assert.equal((await route(req({message:'Wie funktioniert eine E-Rechnung?'}))).status,200)
  assert.equal(calls.db.length,0)
  assert.equal(calls.provider.length,1)
})
test('oversize and invalid requests never reach the provider',async()=>{
  const {route,calls}=mock()
  for (const body of [{message:'x'.repeat(4001)}, {message:12},{mode:'other',message:'test'},{clientId:12,message:'test'},null]) assert.equal((await route(req(body))).status,400)
  assert.equal(calls.provider.length,0)
})
test('provider failure returns safe error',async()=>{
  const {route}=mock({failProvider:true})
  const response=await route(req({message:'test'}))
  assert.equal(response.status,503)
  assert.equal((await response.json()).success,false)
})
test('chat only keeps eight bounded user/assistant messages',()=>{
  const {chat}=mock()
  const history=Array.from({length:11},()=>({role:'assistant',content:'x'.repeat(9000)}))
  const messages=chat.buildBusinessMessages('new',history)
  assert.equal(messages.length,10)
  assert.equal(messages[1].content.length,4000)
})
test('active UI does not load legacy localStorage, financial store or client-controlled prompt',async()=>{
  const source=await readFile(new URL('../components/ui/mila-chat.tsx',import.meta.url),'utf8')
  for (const forbidden of ['useFinance','calculateFinanceScore','systemInstruction',"getItem('mila-chat')","setItem('mila-chat')", 'Finanzanker','Schön, dass du da bist']) assert.ok(!source.includes(forbidden))
  assert.match(source,/messages\.slice\(-8\)/)
  assert.match(source,/onAuthStateChange/)
  for (const forbidden of ['ACTIVE_CLIENT_KEY','getActiveClientId','case-overview','clientId']) assert.ok(!source.includes(forbidden))
  assert.match(source,/requestRef\.current\?\.abort\(\)/)
})
