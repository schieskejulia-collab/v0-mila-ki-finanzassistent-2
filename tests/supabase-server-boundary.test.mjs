import test from 'node:test'
import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import { stripTypeScriptTypes } from 'node:module'
import { isMilaSupabaseUrl } from '../lib/mila-project.ts'

const raw = await readFile(new URL('../lib/supabase-server.ts', import.meta.url), 'utf8')
const source = stripTypeScriptTypes(raw.replace(/^import .*\n/gm, '').replace(/^export /gm, ''))
const make = new Function('process', 'createClient', 'isMilaSupabaseUrl', source + '\nreturn { createSupabaseRouteClient, requireSupabaseUser }')
const correct = 'https://fivygrmtgenoiafvfmzk.supabase.co'
const base = { NEXT_PUBLIC_SUPABASE_URL: correct, NEXT_PUBLIC_SUPABASE_ANON_KEY: 'synthetic-public-key' }
const req = (auth = 'Bearer synthetic-token') => new Request('https://example.invalid/', { headers: auth ? { Authorization: auth } : {} })

function mock(env = base, mode = 'valid') {
  const calls = { client: [], auth: [] }
  const client = {
    auth: { async getUser(token) {
      calls.auth.push(token)
      if (mode === 'throw') throw new Error('private-error')
      return mode === 'invalid' ? { data: { user: null }, error: {} } : { data: { user: { id: 'synthetic-user' } }, error: null }
    } },
  }
  const methods = make({ env }, (url,key,opts) => { calls.client.push({url,key,opts}); return client }, isMilaSupabaseUrl)
  return { ...methods, calls, client }
}

test('invalid or absent bearer must create no client', async () => {
  for (const header of ['', 'Basic synthetic-token', 'Bearer', 'Bearer a b']) {
    const m = mock()
    const result = await m.requireSupabaseUser(req(header))
    assert.equal(result.user, null)
    assert.equal(result.client, null)
    assert.equal(m.calls.client.length, 0)
    assert.equal(m.calls.auth.length, 0)
  }
})

test('foreign, missing and malformed origins fail before client creation', async () => {
  for (const url of [undefined, '', 'http://fivygrmtgenoiafvfmzk.supabase.co', correct+'.invalid', correct+'/rest', correct+'?x=1', correct+'#fragment', correct+':443', 'https://other.invalid']) {
    const m = mock({ ...base, NEXT_PUBLIC_SUPABASE_URL:url })
    const result = await m.requireSupabaseUser(req())
    assert.equal(result.user, null)
    assert.equal(result.client, null)
    assert.equal(m.calls.client.length, 0)
    assert.equal(m.calls.auth.length, 0)
    assert.ok(result.error)
    assert.doesNotMatch(result.error, /synthetic-token|other\.invalid|synthetic-public-key/)
  }
})

test('no public key stops, even if a service-role key exists', async () => {
  const m = mock({ NEXT_PUBLIC_SUPABASE_URL:correct, SUPABASE_SERVICE_ROLE_KEY:'synthetic-admin' })
  const result = await m.requireSupabaseUser(req())
  assert.equal(result.user, null)
  assert.equal(result.client, null)
  assert.equal(m.calls.client.length, 0)
})

test('valid public key and correct project allow only the supplied bearer session', async () => {
  const m = mock({ ...base, NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY:'synthetic-publishable' })
  const result = await m.requireSupabaseUser(req())
  assert.equal(result.user.id,'synthetic-user')
  assert.equal(result.client,m.client)
  assert.equal(result.error,null)
  assert.deepEqual(m.calls.auth,['synthetic-token'])
  assert.deepEqual(m.calls.client,[{url:correct,key:'synthetic-publishable',opts:{global:{headers:{Authorization:'Bearer synthetic-token'}},auth:{persistSession:false,autoRefreshToken:false,detectSessionInUrl:false}}}])
})

test('legacy anon key still works, whitespace publishable key falls back safely', async () => {
  const m = mock({ ...base, NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY:'  ' })
  const result = await m.requireSupabaseUser(req())
  assert.equal(result.user.id,'synthetic-user')
  assert.equal(m.calls.client[0].key,'synthetic-public-key')
})

test('invalid or failed authentication returns no usable client or internal error', async () => {
  for (const mode of ['invalid','throw']) {
    const m = mock(base,mode)
    const result = await m.requireSupabaseUser(req())
    assert.equal(result.user,null)
    assert.equal(result.client,null)
    assert.ok(result.error)
    assert.doesNotMatch(result.error,/private-error/)
    assert.equal(m.calls.auth.length,1)
  }
})

test('direct helper also denies wrong configuration without creating a client', () => {
  const m = mock({ ...base,NEXT_PUBLIC_SUPABASE_URL:'https://other.invalid' })
  const result = m.createSupabaseRouteClient(req())
  assert.equal(result.client,null)
  assert.ok(result.error)
  assert.equal(m.calls.client.length,0)
})
