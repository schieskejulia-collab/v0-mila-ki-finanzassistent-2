import 'server-only'

import { createClient } from '@supabase/supabase-js'
import { isMilaSupabaseUrl } from './mila-project'

const supabaseUrl = process.env.NEXT_PUBLIC_SUPABASE_URL?.trim()
const serviceRoleKey = process.env.SUPABASE_SERVICE_ROLE_KEY?.trim()

export function getSupabaseAdmin() {
  if (!isMilaSupabaseUrl(supabaseUrl) || !serviceRoleKey) {
    throw new Error(
      'Der sichere Mandantenbereich ist nicht für das Mila-Projekt konfiguriert.'
    )
  }

  return createClient(supabaseUrl, serviceRoleKey, {
    auth: {
      autoRefreshToken: false,
      persistSession: false,
    },
  })
}
