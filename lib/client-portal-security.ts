import type { getSupabaseAdmin } from './supabase-admin'

export function hasUnexpiredPortalLink(expiresAt: unknown, now = Date.now()): expiresAt is string {
  if (typeof expiresAt !== 'string' || !expiresAt.trim()) return false
  const expiry = Date.parse(expiresAt)
  return Number.isFinite(expiry) && expiry > now
}

export async function resolveClientPortal(admin: ReturnType<typeof getSupabaseAdmin>, token: string) {
  if (!token) return null
  const { data: link, error } = await admin.from('client_upload_links')
    .select('user_id,client_id,case_id,active,expires_at')
    .eq('token', token)
    .eq('active', true)
    .maybeSingle()

  // Database/schema failures must never bypass expiry or ownership checks.
  if (error) throw new Error('Portalprüfung fehlgeschlagen.')
  if (!link || link.active !== true || !hasUnexpiredPortalLink(link.expires_at) ||
      !link.user_id || !link.client_id || !link.case_id) return null

  const { data: client, error: clientError } = await admin.from('clients')
    .select('id,name')
    .eq('id', link.client_id)
    .eq('user_id', link.user_id)
    .maybeSingle()
  if (clientError) throw new Error('Mandantenprüfung fehlgeschlagen.')
  if (!client || client.id !== link.client_id) return null

  const { data: caseItem, error: caseError } = await admin.from('mila_intake_cases')
    .select('id,subject')
    .eq('id', link.case_id)
    .eq('client_id', link.client_id)
    .eq('user_id', link.user_id)
    .maybeSingle()
  if (caseError) throw new Error('Vorgangsprüfung fehlgeschlagen.')
  if (!caseItem || caseItem.id !== link.case_id) return null

  return { admin, link, client, caseItem }
}
