import { createClient } from '@supabase/supabase-js'
import { isMilaSupabaseUrl } from './mila-project'

function getBearerToken(req: Request) {
  return req.headers.get('authorization')?.match(/^Bearer\s+(\S+)$/i)?.[1] || ''
}

export function createSupabaseRouteClient(req: Request) {
  const token = getBearerToken(req)
  if (!token) {
    return { client: null, token, error: 'Nicht angemeldet.' }
  }

  const url = process.env.NEXT_PUBLIC_SUPABASE_URL?.trim()
  const key = process.env.NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY?.trim() ||
    process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY?.trim()

  if (!isMilaSupabaseUrl(url) || !key) {
    return { client: null, token, error: 'Die Verbindung zur Mila-Datenbank ist nicht eingerichtet.' }
  }

  const client = createClient(url, key, {
    global: { headers: { Authorization: `Bearer ${token}` } },
    auth: { persistSession: false, autoRefreshToken: false, detectSessionInUrl: false },
  })

  return { client, token, error: null }
}

export async function requireSupabaseUser(req: Request) {
  try {
    const { client, token, error } = createSupabaseRouteClient(req)
    if (!client || error) {
      return { client: null, user: null, error: error || 'Sitzung konnte nicht geprüft werden.' }
    }

    const { data: { user }, error: authError } = await client.auth.getUser(token)
    if (authError || !user) {
      return { client: null, user: null, error: 'Sitzung ungültig oder abgelaufen.' }
    }

    return { client, user, error: null }
  } catch {
    return { client: null, user: null, error: 'Sitzung konnte nicht geprüft werden.' }
  }
}
