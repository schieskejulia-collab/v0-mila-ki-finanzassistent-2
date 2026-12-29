import { test } from 'node:test'
import assert from 'node:assert/strict'
import { registerHooks } from 'node:module'

const stub = code => 'data:text/javascript,'+encodeURIComponent(code)
const aliases = new Map([
  ['next/server',stub('export const NextResponse=Response')],
  ['@/lib/supabase-server',stub('export async function requireSupabaseUser(){globalThis.milaGuardAuthCalls++;return {user:null,client:null,error:"test-no-login"}}')],
  ['@/lib/case-readiness',stub('export function assessCaseReadiness(){throw Error("unexpected legacy processing")}')],
  ['@/lib/mila-core/petraplan-flags.mjs',new URL('../lib/mila-core/petraplan-flags.mjs',import.meta.url).href],
])
const hooks=registerHooks({resolve(specifier,context,nextResolve){
  return aliases.has(specifier)?{url:aliases.get(specifier),shortCircuit:true}:nextResolve(specifier,context)
}})
const routes=await Promise.all([
  import('../app/api/mila/handoff/route.ts'),
  import('../app/api/mila/process/approve/route.ts'),
])
hooks.deregister()
const keys=['NODE_ENV','VERCEL','MILA_PETRAPLAN_LOCAL_PREVIEW','MILA_PETRAPLAN_LOCAL_REVIEW']
function env(overrides) {
  for(const key of keys) delete process.env[key]
  Object.assign(process.env,overrides)
}
const enabled={NODE_ENV:'development',MILA_PETRAPLAN_LOCAL_PREVIEW:'1',MILA_PETRAPLAN_LOCAL_REVIEW:'1'}
const req=()=>new Request('http://localhost/legacy',{method:'POST',body:'{}'})

test('actual two legacy TS route functions reject local pilot bypass before authentication or writes',async()=>{
  const saved=Object.fromEntries(keys.filter(k=>Object.hasOwn(process.env,k)).map(k=>[k,process.env[k]]))
  try{
    env(enabled);globalThis.milaGuardAuthCalls=0
    for(const route of routes){
      const response=await route.POST(req())
      assert.equal(response.status,409)
      assert.equal((await response.json()).code,'PETRAPLAN_LOCAL_GATE_REQUIRED')
      assert.equal(globalThis.milaGuardAuthCalls,0)
    }
  }finally{env(saved);delete globalThis.milaGuardAuthCalls}
})
test('actual legacy routes keep previous authentication path outside explicitly local pilot',async()=>{
  const saved=Object.fromEntries(keys.filter(k=>Object.hasOwn(process.env,k)).map(k=>[k,process.env[k]]))
  try{
    globalThis.milaGuardAuthCalls=0
    for(const flags of [{NODE_ENV:'development'},{...enabled,NODE_ENV:'production'},{...enabled,VERCEL:'1'}]){
      env(flags)
      for(const route of routes)assert.equal((await route.POST(req())).status,401)
    }
    assert.equal(globalThis.milaGuardAuthCalls,6)
  }finally{env(saved);delete globalThis.milaGuardAuthCalls}
})
