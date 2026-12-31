import { NextResponse } from 'next/server'
import { createClient } from '@supabase/supabase-js'
import { isMilaSupabaseUrl } from '@/lib/mila-project'
import { calculateAufmass, aufmassSummary } from '@/lib/aufmass-draft'

export const dynamic = 'force-dynamic'
const fail = (error: string, status: number) => NextResponse.json({error}, {status})

export async function POST(req: Request) {
  try {
    const token = req.headers.get('authorization')?.match(/^Bearer\s+(\S+)$/i)?.[1]
    if (!token) return fail('Bitte zuerst anmelden.',401)
    const url = process.env.NEXT_PUBLIC_SUPABASE_URL?.trim()
    const key = (process.env.NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY || process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY)?.trim()
    if (!isMilaSupabaseUrl(url) || !key) return fail('Mila-Datenbank nicht eingerichtet.',503)
    const db = createClient(url,key,{
      global:{headers:{Authorization:`Bearer ${token}`}},
      auth:{persistSession:false,autoRefreshToken:false,detectSessionInUrl:false},
    })
    const { data: { user }, error: authError } = await db.auth.getUser(token)
    if (authError || !user) return fail('Bitte erneut anmelden.',401)
    let body
    try { body = await req.json() } catch { return fail('Ungültige Anfrage.',400) }
    const clientId = typeof body?.clientId==='string' ? body.clientId.trim() : ''
    const requestId = typeof body?.requestId==='string' ? body.requestId : ''
    if (!clientId || clientId.length>128 || !/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(requestId)) return fail('Ungültige Akte oder Entwurfskennung.',400)
    if (body?.confirmedSave!==true) return fail('Bitte bestätige das Speichern als ungeprüften Vorgang.',400)
    const owner=await db.from('clients').select('id').eq('id',clientId).eq('user_id',user.id).maybeSingle()
    if(owner.error) return fail('Akte konnte nicht geprüft werden.',503)
    if(!owner.data || String(owner.data.id)!==clientId) return fail('Akte nicht verfügbar.',404)
    let summary: string
    try { summary = aufmassSummary(calculateAufmass(body.input)) }
    catch (error) { return fail(error instanceof Error ? error.message : 'Ungültiges Aufmaß.',400) }
    const row={
      id:requestId,user_id:user.id,client_id:clientId,source:'manual',source_reference:'aufmass-draft-v1',
      subject:'Aufmaß – Trockenbauwand (Entwurf)',summary,category:'other',urgency:'normal',
      status:'new',requires_human:true,handoff_ready:false,
    }
    const saved=await db.from('mila_intake_cases').insert(row).select('id').single()
    if(saved.error?.code==='23505') {
      // A retry after an interrupted response must not create another case.
      const existing=await db.from('mila_intake_cases').select('id,summary,source_reference').eq('id',requestId).eq('user_id',user.id).eq('client_id',clientId).maybeSingle()
      const previous=existing.data
      if(!existing.error && previous && String(previous.id)===requestId && previous.summary===summary && previous.source_reference===row.source_reference)
        return NextResponse.json({success:true,caseId:requestId})
      return fail('Der Entwurf konnte nicht eindeutig gespeichert werden. Bitte aktualisieren.',409)
    }
    if(saved.error || saved.data?.id!==requestId) return fail('Speicherung nicht bestätigt. Bitte erneut versuchen.',503)
    return NextResponse.json({success:true,caseId:requestId})
  } catch { return fail('Speicherung nicht bestätigt. Bitte erneut versuchen.',503) }
}
