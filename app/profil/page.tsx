'use client'

import Link from 'next/link'
import { useState } from 'react'
import { useRouter } from 'next/navigation'
import { supabase } from '@/lib/supabase'
import { useFinanceAccount } from '@/components/finance-access'

export default function FinanceProfile() {
  const account = useFinanceAccount()
  const router = useRouter()
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  async function logout() {
    setBusy(true); setError('')
    try {
      const result = await supabase.auth.signOut()
      if (result.error) { setError('Abmeldung fehlgeschlagen. Bitte erneut versuchen.'); return }
      router.replace('/login')
    } catch { setError('Abmeldung fehlgeschlagen. Bitte erneut versuchen.') }
    finally { setBusy(false) }
  }
  return (
    <main className="mx-auto max-w-xl space-y-5 px-5 pb-24 pt-7">
      <h1 className="text-3xl font-black tracking-tight">Konto</h1>
      <section className="rounded-2xl border border-slate-200 bg-white p-5">
        <p className="text-xs font-bold text-slate-500">Angemeldet als</p>
        <p className="mt-2 break-all text-base font-semibold">{account.email || 'Dein Mila-Konto'}</p>
      </section>
      <section className="rounded-2xl border border-slate-200 bg-white p-5">
        <h2 className="font-bold">Datenschutz</h2>
        <p className="mt-2 text-sm leading-6 text-slate-500">Kontodaten und vorhandene gespeicherte Mila-Daten verwalten.</p>
        <Link href="/profil/datenschutz" className="mt-4 inline-flex rounded-xl bg-violet-600 px-4 py-3 text-sm font-bold text-white">Datenschutz öffnen</Link>
      </section>
      {error && <p role="alert" className="text-sm font-semibold text-slate-700">{error}</p>}
      <button type="button" onClick={logout} disabled={busy} className="w-full rounded-xl border border-slate-200 bg-white px-4 py-3 text-sm font-bold disabled:opacity-50">{busy ? 'Bitte warten …' : 'Abmelden'}</button>
    </main>
  )
}
