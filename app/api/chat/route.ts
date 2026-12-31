import { NextResponse } from 'next/server'
import { createClient } from '@supabase/supabase-js'
import { isMilaSupabaseUrl } from '@/lib/mila-project'
import { MAX_CHAT_MESSAGE_LENGTH, requestBusinessReply } from '@/lib/finance-assistant-chat'

export const dynamic = 'force-dynamic'

function replyError(reply: string, status: number) {
  return NextResponse.json({ success: false, reply }, { status })
}

export async function POST(req: Request) {
  try {
    const token = req.headers.get('authorization')?.match(/^Bearer\s+(\S+)$/i)?.[1]
    if (!token) return replyError('Bitte melde dich zuerst an.', 401)

    const url = process.env.NEXT_PUBLIC_SUPABASE_URL?.trim()
    const key = (process.env.NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY || process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY)?.trim()
    if (!isMilaSupabaseUrl(url) || !key) return replyError('Die Verbindung zur Mila-Datenbank ist nicht eingerichtet.', 503)

    // The user's own authenticated client, never a service-role client.
    const client = createClient(url, key, {
      global: { headers: { Authorization: `Bearer ${token}` } },
      auth: { persistSession: false, autoRefreshToken: false, detectSessionInUrl: false },
    })
    const { data: { user }, error: authError } = await client.auth.getUser(token)
    if (authError || !user) return replyError('Deine Sitzung ist ungültig. Bitte erneut anmelden.', 401)

    let body
    try { body = await req.json() } catch { return replyError('Ungültige Anfrage.', 400) }
    if (!body || typeof body !== 'object' || Array.isArray(body)) return replyError('Ungültige Anfrage.', 400)

    const mode = body.mode ?? 'chat'
    if (mode !== 'chat' && mode !== 'case-overview') return replyError('Unbekannte Aufgabe.', 400)
    if (body.clientId != null && typeof body.clientId !== 'string') return replyError('Ungültige Aktenauswahl.', 400)
    const clientId = typeof body.clientId === 'string' ? body.clientId.trim() : ''
    if (clientId.length > 128) return replyError('Ungültige Aktenauswahl.', 400)
    if (clientId) {
      const { data, error } = await client.from('clients').select('id').eq('id', clientId).eq('user_id', user.id).maybeSingle()
      if (error) return replyError('Die aktive Akte konnte nicht überprüft werden.', 503)
      if (!data || String(data.id) !== clientId) return replyError('Diese Akte ist nicht verfügbar.', 404)
    }

    if (mode === 'case-overview') {
      if (!clientId) return replyError('Wähle zuerst eine aktive Akte aus.', 409)
      const [cases, documents] = await Promise.all([
        client.from('mila_intake_cases').select('id', { count: 'exact', head: true }).eq('user_id', user.id).eq('client_id', clientId),
        client.from('documents').select('id', { count: 'exact', head: true }).eq('user_id', user.id).eq('client_id', clientId),
      ])
      if (cases.error || documents.error || typeof cases.count !== 'number' || typeof documents.count !== 'number') {
        return replyError('Die Aktenübersicht konnte nicht vollständig geladen werden.', 503)
      }
      return NextResponse.json({
        success: true,
        reply: `Erfasste Vorgänge: ${cases.count}\nErfasste Dokumente: ${documents.count}\n\nDiese Übersicht bestätigt weder Vollständigkeit noch fachliche Freigabe.`,
        source: 'case-overview',
      })
    }

    const message = typeof body.message === 'string' ? body.message.trim() : ''
    if (!message || message.length > MAX_CHAT_MESSAGE_LENGTH) return replyError('Bitte gib eine Frage mit höchstens 4.000 Zeichen ein.', 400)
    // Only explicit chat text is forwarded. No role, profile, client ID or context from the request.
    const reply = await requestBusinessReply(message, body.messages)
    return NextResponse.json({ success: true, reply, source: 'assistant' })
  } catch {
    return replyError('Der Finanzassistent konnte die Anfrage gerade nicht verarbeiten. Bitte erneut versuchen.', 503)
  }
}
