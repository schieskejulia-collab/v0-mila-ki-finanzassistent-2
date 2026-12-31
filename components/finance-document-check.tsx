'use client'

import { useEffect, useRef, useState } from 'react'
import { FileCheck, Upload, Loader2 } from 'lucide-react'
import { useFinanceAccount } from '@/components/finance-access'
import { supabase } from '@/lib/supabase'
import { isPilotFixtureHash } from '@/lib/petraplan/pilot-fixtures.mjs'
import { inspectFinanceFile, MAX_FINANCE_FILE_BYTES, type FinanceCheckMode, type FinanceFileResult } from '@/lib/finance-file-check'

type Selected = { file: File; check: FinanceFileResult; hash: string }
type Extracted = Record<string, unknown>
type Proof = {status: 'BLOCKED' | 'READY_FOR_REVIEW'; inputSha256: string; technicalAccepted: boolean; pdfaAccepted: boolean | null; hybridMatched: boolean | null; blockerCodes: string[]; releaseAllowed: false}
const REMOTE_LIMIT = 4 * 1024 * 1024

function inlineImage(file: File, type: string): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader()
    reader.onerror = () => reject(new Error('Bild konnte nicht vorbereitet werden.'))
    reader.onload = () => typeof reader.result === 'string' ? resolve(reader.result) : reject(new Error('Bild konnte nicht vorbereitet werden.'))
    reader.readAsDataURL(new Blob([file], { type }))
  })
}

function display(value: unknown): string {
  if (typeof value === 'string') return value.trim() || 'Nicht erkannt'
  if (typeof value === 'number' && Number.isFinite(value)) return String(value)
  return 'Nicht erkannt'
}

export function FinanceDocumentCheck({ mode, remoteAvailable = false, remoteFixtureOnly = false }: { mode: FinanceCheckMode; remoteAvailable?: boolean; remoteFixtureOnly?: boolean }) {
  const account = useFinanceAccount()
  const invoice = mode === 'invoice'
  const [selected, setSelected] = useState<Selected | null>(null)
  const [proof, setProof] = useState<Proof | null>(null)
  const [result, setResult] = useState<Extracted | null>(null)
  const [error, setError] = useState('')
  const [busy, setBusy] = useState(false)
  const sequence = useRef(0)
  const request = useRef<AbortController | null>(null)

  useEffect(() => () => { sequence.current++; request.current?.abort() }, [])

  async function choose(file?: File) {
    request.current?.abort()
    request.current = null
    const id = ++sequence.current
    setSelected(null); setResult(null); setProof(null); setError(''); setBusy(false)
    if (!file) return
    if (file.size > MAX_FINANCE_FILE_BYTES) { setError('Die Datei ist größer als 10 MB.'); return }
    setBusy(true)
    try {
      const buffer = await file.arrayBuffer()
      const check = inspectFinanceFile(mode, file.name, file.type, new Uint8Array(buffer))
      const digest = await crypto.subtle.digest('SHA-256', buffer)
      const hash = Array.from(new Uint8Array(digest), byte => byte.toString(16).padStart(2, '0')).join('')
      if (sequence.current === id) setSelected({ file, check, hash })
    } catch (e) {
      if (sequence.current === id) setError(e instanceof Error ? e.message : 'Die Datei konnte nicht vorgeprüft werden.')
    } finally { if (sequence.current === id) setBusy(false) }
  }

  async function scan() {
    if (remoteFixtureOnly || !selected || busy || selected.check.contentType === 'application/xml') return
    const candidate = selected
    if (candidate.check.contentType.startsWith('image/') && candidate.file.size > 4 * 1024 * 1024) {
      setError('Für das KI-Auslesen darf das Bild höchstens 4 MB groß sein. Bitte verkleinern.')
      return
    }
    const id = ++sequence.current
    const controller = new AbortController()
    request.current?.abort()
    request.current = controller
    setBusy(true); setResult(null); setError('')
    try {
      const pdf = candidate.check.contentType === 'application/pdf'
      let body: BodyInit
      const headers = new Headers()
      if (pdf) {
        const form = new FormData()
        form.append('file', new File([candidate.file], candidate.file.name, { type: 'application/pdf' }))
        body = form
      } else {
        const imageBase64 = await inlineImage(candidate.file, candidate.check.contentType)
        body = JSON.stringify({ imageBase64 })
        headers.set('Content-Type', 'application/json')
      }
      const { data, error: sessionError } = await supabase.auth.getSession()
      const session = data.session
      if (sessionError || !session?.access_token || session.user.id !== account.id || controller.signal.aborted) throw new Error('Bitte erneut anmelden.')
      headers.set('Authorization', 'Bearer ' + session.access_token)
      const response = await fetch(pdf ? '/api/mila/scan-document' : '/api/mila/scan-receipt', { method: 'POST', headers, body, signal: controller.signal, cache: 'no-store' })
      const payload = await response.json().catch(() => null)
      const { data: current, error: currentError } = await supabase.auth.getSession()
      if (sequence.current !== id || controller.signal.aborted || currentError || current.session?.user.id !== account.id) return
      if (!response.ok || !payload?.success || !payload.data || typeof payload.data !== 'object') throw new Error('Der Beleg konnte nicht sicher ausgelesen werden.')
      setResult(payload.data)
    } catch (e) {
      if (sequence.current === id && !controller.signal.aborted) setError(e instanceof Error ? e.message : 'Auslesen fehlgeschlagen.')
    } finally {
      if (sequence.current === id) setBusy(false)
      if (request.current === controller) request.current = null
    }
  }

  async function checkPetraPlan() {
    if (!invoice || !remoteAvailable || !selected || busy || selected.file.size > REMOTE_LIMIT || (remoteFixtureOnly && !isPilotFixtureHash(selected.hash))) return
    const candidate = selected, id = ++sequence.current, controller = new AbortController()
    request.current?.abort(); request.current = controller
    setBusy(true); setProof(null); setError('')
    try {
      const { data, error: sessionError } = await supabase.auth.getSession()
      const session = data.session
      if (sessionError || !session?.access_token || session.user.id !== account.id || controller.signal.aborted) throw new Error('Bitte erneut anmelden.')
      const response = await fetch('/api/mila/petraplan/remote', {
        method:'POST', cache:'no-store', signal:controller.signal,
        headers:{'Authorization':'Bearer '+session.access_token,'Content-Type':candidate.check.contentType,'X-Mila-Input-SHA256':candidate.hash},
        body:candidate.file,
      })
      const value = await response.json().catch(() => null)
      const current = await supabase.auth.getSession()
      if (sequence.current !== id || controller.signal.aborted || current.error || current.data.session?.user.id !== account.id) return
      const d = value?.data
      if (!response.ok || value?.success !== true || value?.remotePilot !== true || value?.releaseAllowed !== false ||
          d?.releaseAllowed !== false || d.inputSha256 !== candidate.hash || !['BLOCKED','READY_FOR_REVIEW'].includes(d.status) ||
          !Array.isArray(d.blockerCodes)) throw new Error('Die sichere PetraPlan-Prüfung ist nicht verfügbar. Kein ungeprüfter Ersatzlauf.')
      setProof(d)
    } catch (e) {
      if (sequence.current === id && !controller.signal.aborted) setError(e instanceof Error ? e.message : 'Prüfung fehlgeschlagen.')
    } finally {
      if (sequence.current === id) setBusy(false)
      if (request.current === controller) request.current = null
    }
  }

  return (
    <main className="mx-auto max-w-2xl space-y-5 px-5 pb-24 pt-7">
      <header>
        <h1 className="text-3xl font-black tracking-tight">{invoice ? 'E-Rechnung' : 'Belegprüfung'}</h1>
        <p className="mt-2 text-sm leading-6 text-slate-500">{invoice ? 'XML oder PDF lokal vorprüfen.' : 'PDF oder Bild lokal vorprüfen und bei Bedarf auslesen.'}</p>
      </header>
      <label className="flex min-h-40 cursor-pointer flex-col items-center justify-center gap-2 rounded-2xl border-2 border-dashed border-violet-200 bg-white p-5 text-center">
        <Upload className="h-7 w-7 text-violet-600" />
        <span className="font-bold">Datei auswählen</span>
        <span className="text-xs text-slate-500">{invoice ? 'XML, PDF' : 'PDF, JPEG, PNG, WebP'} · max. 10 MB</span>
        <input aria-label="Datei auswählen" type="file" accept={invoice ? '.xml,.pdf,application/xml,text/xml,application/pdf' : '.pdf,.jpg,.jpeg,.png,.webp,application/pdf,image/jpeg,image/png,image/webp'} className="sr-only" onChange={event => { void choose(event.target.files?.[0]); event.target.value = '' }} />
      </label>
      {busy && <p className="flex items-center gap-2 text-sm text-slate-500"><Loader2 className="h-4 w-4 animate-spin" /> Verarbeitung läuft …</p>}
      {error && <p role="alert" className="rounded-xl border border-amber-200 bg-amber-50 p-4 text-sm text-amber-900">{error}</p>}
      {selected && (
        <section className="rounded-2xl border border-slate-200 bg-white p-5">
          <div className="flex items-start gap-3">
            <FileCheck className="mt-0.5 h-5 w-5 shrink-0 text-violet-600" />
            <div className="min-w-0">
              <h2 className="break-all font-bold">{selected.file.name}</h2>
              <p className="mt-1 text-xs text-slate-500">{selected.check.format} · {(selected.file.size / 1024).toFixed(1)} KB</p>
            </div>
          </div>
          <p className="mt-4 rounded-xl bg-violet-50 p-3 text-sm font-medium leading-6">{selected.check.notice}</p>
          <p className="mt-4 text-xs font-bold text-slate-500">SHA-256 des Originals</p>
          <p className="mt-1 break-all font-mono text-xs text-slate-600">{selected.hash}</p>
          <p className="mt-3 text-xs leading-5 text-slate-500">Ohne ausdrücklichen Prüf- oder Ausleseauftrag bleibt die Datei im Browser. Mila speichert sie hier nicht und ordnet sie keiner alten Akte zu.</p>
          {invoice && remoteAvailable && (
            <div className="mt-5 border-t pt-4">
              <p className="text-xs leading-5 text-slate-500">{remoteFixtureOnly ? 'Live-Abnahme: ausschließlich die zwei hinterlegten fiktiven Testrechnungen.' : 'Pilot: nur freigegebene Testunterlagen.'} Die Originaldatei wird ausschließlich zur Prüfung an den gesonderten Worker übertragen. Keine automatische Speicherung, Zahlung oder Freigabe.</p>
              <button type="button" disabled={busy || selected.file.size > REMOTE_LIMIT || (remoteFixtureOnly && !isPilotFixtureHash(selected.hash))} onClick={() => void checkPetraPlan()} className="mt-3 w-full rounded-xl bg-violet-600 px-4 py-3 text-sm font-bold text-white disabled:opacity-50">PetraPlan-Prüfung starten</button>
            </div>
          )}
          {!remoteFixtureOnly && selected.check.contentType !== 'application/xml' && (
            <div className="mt-5 border-t pt-4">
              <p className="text-xs leading-5 text-slate-500">Optional: Beim KI-Auslesen wird der PDF-Text bzw. das Bild an Groq übermittelt. Nur ausdrücklich dafür freigegebene Testunterlagen verwenden.</p>
              <button type="button" disabled={busy} onClick={() => void scan()} className="mt-3 w-full rounded-xl bg-violet-600 px-4 py-3 text-sm font-bold text-white disabled:opacity-50">KI-Auslesen starten</button>
            </div>
          )}
        </section>
      )}
      {proof && (
        <section className="rounded-2xl border border-slate-200 bg-white p-5">
          <h2 className="font-bold">{proof.status === 'BLOCKED' ? 'Prüfung gestoppt' : 'Fachlich zu prüfen'}</h2>
          <dl className="mt-3 space-y-3">
            {([['KoSIT / XML',proof.technicalAccepted],['PDF/A-3b',proof.pdfaAccepted],['PDF/XML-Abgleich',proof.hybridMatched]] as const).map(([label,ok]) => (
              <div key={label} className="flex justify-between gap-3 border-b border-slate-100 pb-2"><dt className="text-xs text-slate-500">{label}</dt><dd className="text-right text-sm font-semibold">{ok === null ? 'Nicht geprüft' : ok ? 'Bestanden' : 'Nicht bestätigt'}</dd></div>
            ))}
          </dl>
          {proof.blockerCodes.length > 0 && <ul className="mt-3 list-disc space-y-1 pl-5 text-xs leading-5">{proof.blockerCodes.map(code => <li className="break-all" key={code}>{code}</li>)}</ul>}
          <p className="mt-3 text-xs leading-5 text-slate-500">Original und alle Sichtfelder fachlich kontrollieren. Kein ZUGFeRD-Zertifikat, keine Buchung oder Zahlung.</p>
        </section>
      )}
      {result && (
        <section className="rounded-2xl border border-slate-200 bg-white p-5">
          <h2 className="font-bold">Ausgelesene Angaben · Vorschlag</h2>
          <dl className="mt-3 space-y-3">
            {[['Bezeichnung','title'],['Absender','vendor'],['Betrag (EUR)','amount'],['Dokumentart','documentType'],['Rechnungsnummer','invoiceNumber'],['Fällig am','dueDate']].map(([label,key]) => (
              <div key={key} className="flex flex-col gap-1 border-b border-slate-100 pb-2"><dt className="text-xs text-slate-500">{label}</dt><dd className="break-words text-sm font-semibold">{display(result[key])}</dd></div>
            ))}
          </dl>
          <p className="mt-3 text-xs leading-5 text-slate-500">Nicht bestätigt. Bitte alle Werte am Original kontrollieren. Keine Speicherung, Buchung oder Freigabe.</p>
        </section>
      )}
      {invoice && !remoteAvailable && <p className="text-xs leading-5 text-slate-500">PetraPlan-Prüfworker in isolierter Testumgebung geprüft. Online-Prüfung bleibt bis zur sicheren Serveranbindung deaktiviert.</p>}
    </main>
  )
}
