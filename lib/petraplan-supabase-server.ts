import 'server-only'
import { createClient } from '@supabase/supabase-js'
import { getSupabaseAdmin } from '@/lib/supabase-admin'

// Match the active Mila project configured in lib/supabase.ts. Do not select
// another database or silently fall back when the intended project is missing.
const origin = 'https://fivygrmtgenoiafvfmzk.supabase.co'
function configured() {
  const url = process.env.NEXT_PUBLIC_SUPABASE_URL?.trim()
  if (url !== origin && url !== origin + '/') throw new Error('MILA_PROJECT_NOT_CONFIGURED')
  const key = (process.env.NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY || process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY)?.trim()
  if (!key || key.startsWith('sb_secret_') || key === process.env.SUPABASE_SERVICE_ROLE_KEY?.trim()) throw new Error('MILA_PUBLIC_KEY_REQUIRED')
  if (!key.startsWith('sb_publishable_')) {
    try {
      const payload = JSON.parse(Buffer.from(key.split('.')[1], 'base64url').toString('utf8'))
      if (payload.role !== 'anon') throw new Error('not anon')
    } catch { throw new Error('MILA_PUBLIC_KEY_REQUIRED') }
  }
  return {url: origin, key}
}
export async function requirePetraPlanUser(req: Request) {
  try {
    const {url,key}=configured()
    const header=req.headers.get('authorization')||''
    const token=header.toLowerCase().startsWith('bearer ')?header.slice(7).trim():''
    if(!token) return {user:null,client:null,error:'AUTH_REQUIRED'}
    const client=createClient(url,key,{auth:{persistSession:false,autoRefreshToken:false},global:{headers:{Authorization:'Bearer '+token}}})
    const {data:{user},error}=await client.auth.getUser(token)
    return error||!user?{user:null,client:null,error:'AUTH_REQUIRED'}:{user,client,error:null}
  } catch {
    return {user:null,client:null,error:'MILA_AUTH_NOT_CONFIGURED'}
  }
}
export function getPetraPlanAdmin() {
  configured()
  return getSupabaseAdmin()
}
