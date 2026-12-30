import { NextResponse } from 'next/server'
import { getSupabaseAdmin } from '@/lib/supabase-admin'

import { resolveClientPortal } from '@/lib/client-portal-security'

export async function GET(request: Request) {
  try {
    const url = new URL(request.url)
    const token = String(url.searchParams.get('token') || '').trim()
    if (!token) return NextResponse.json({ error: 'Link unvollständig.' }, { status: 400 })

    const portal = await resolveClientPortal(getSupabaseAdmin(), token)
    if (!portal) return NextResponse.json({ error: 'Link ungültig, abgelaufen oder deaktiviert.' }, { status: 404 })

    const { data: questions, error } = await portal.admin
      .from('mila_case_updates')
      .select('id,content,status,created_at')
      .eq('user_id', portal.link.user_id)
      .eq('case_id', portal.caseItem.id)
      .eq('kind', 'question')
      .neq('status', 'done')
      .order('created_at', { ascending: false })

    if (error) return NextResponse.json({ error: 'Portal konnte nicht verarbeitet werden.' }, { status: 500 })

    return NextResponse.json(
      {
        clientName: portal.client.name,
        caseSubject: portal.caseItem.subject,
        questions: (questions || []).map((question: any) => ({
          id: question.id,
          question: question.content,
          status: question.status,
        })),
      },
      { headers: { 'Cache-Control': 'no-store, max-age=0' } }
    )
  } catch (error: any) {
    return NextResponse.json({ error: 'Portal konnte nicht geladen werden.' }, { status: 500 })
  }
}

export async function POST(request: Request) {
  try {
    const body = await request.json().catch(() => ({}))
    const token = String(body?.token || '').trim()
    const questionId = String(body?.questionId || '').trim()
    const answer = String(body?.answer || '').trim().slice(0, 4000)

    if (!token || !questionId || !answer) {
      return NextResponse.json({ error: 'Antwort unvollständig.' }, { status: 400 })
    }

    const portal = await resolveClientPortal(getSupabaseAdmin(), token)
    if (!portal) return NextResponse.json({ error: 'Link ungültig, abgelaufen oder deaktiviert.' }, { status: 404 })

    const { data: question, error: questionError } = await portal.admin
      .from('mila_case_updates')
      .select('id')
      .eq('id', questionId)
      .eq('user_id', portal.link.user_id)
      .eq('case_id', portal.caseItem.id)
      .eq('kind', 'question')
      .neq('status', 'done')
      .maybeSingle()

    if (questionError) return NextResponse.json({ error: 'Rückfrage konnte nicht geprüft werden.' }, { status: 500 })
    if (!question) return NextResponse.json({ error: 'Rückfrage nicht gefunden.' }, { status: 404 })

    const now = new Date().toISOString()
    const { error } = await portal.admin
      .from('mila_case_updates')
      .update({ status: 'done' })
      .eq('id', questionId)
      .eq('user_id', portal.link.user_id)
      .eq('case_id', portal.caseItem.id)

    if (error) return NextResponse.json({ error: 'Portal konnte nicht verarbeitet werden.' }, { status: 500 })

    const { error: answerError } = await portal.admin.from('mila_case_updates').insert({
      user_id: portal.link.user_id,
      case_id: portal.caseItem.id,
      kind: 'answer',
      content: answer,
      status: 'done',
      created_at: now,
    })
    if (answerError) return NextResponse.json({ error: 'Antwort konnte nicht gespeichert werden.' }, { status: 500 })

    const { count: remainingQuestions, error: countError } = await portal.admin
      .from('mila_case_updates')
      .select('id', { count: 'exact', head: true })
      .eq('user_id', portal.link.user_id)
      .eq('case_id', portal.caseItem.id)
      .eq('kind', 'question')
      .neq('status', 'done')

    if (!countError && remainingQuestions === 0) {
      await portal.admin
        .from('mila_intake_cases')
        .update({ status: 'in_progress' })
        .eq('id', portal.caseItem.id)
        .eq('user_id', portal.link.user_id)
        .eq('status', 'needs_info')
    }

    if ('expires_at' in portal.link) {
      await portal.admin
        .from('client_upload_links')
        .update({ last_used_at: new Date().toISOString() })
        .eq('token', token)
        .eq('active', true)
    }

    return NextResponse.json({ ok: true }, { headers: { 'Cache-Control': 'no-store, max-age=0' } })
  } catch (error: any) {
    return NextResponse.json({ error: 'Antwort konnte nicht gespeichert werden.' }, { status: 500 })
  }
}
