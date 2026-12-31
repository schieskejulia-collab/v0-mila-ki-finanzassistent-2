'use client'

import Link from 'next/link'
import { useState, type FormEvent } from 'react'
import { ArrowLeft, Mail } from 'lucide-react'

const inputClass = 'w-full rounded-2xl border border-violet-100 bg-white p-4 text-sm font-semibold text-slate-950 outline-none placeholder:text-slate-400 focus:border-violet-400'

export default function KontaktPage() {
  const [name,setName]=useState('')
  const [email,setEmail]=useState('')
  const [topic,setTopic]=useState('Technische Hilfe')
  const [message,setMessage]=useState('')
  const [error,setError]=useState('')
  function openMail(event:FormEvent<HTMLFormElement>) {
    event.preventDefault()
    if(!name.trim()||!email.trim()||!message.trim()){setError('Bitte Name, E-Mail und Anliegen ausfüllen.');return}
    const requestText=['Hallo Julia,','','ich habe eine Supportanfrage zu Mila.','',`Kontakt: ${name.trim()}`,`E-Mail: ${email.trim()}`,`Thema: ${topic}`,'',message.trim()].join('\n')
    setError('')
    window.location.href=`mailto:schieskejulia@gmx.de?subject=${encodeURIComponent('Mila · Support · '+topic)}&body=${encodeURIComponent(requestText)}`
  }
  return (
    <main className="min-h-screen bg-gradient-to-b from-violet-50 via-[#fffafd] to-white px-4 py-7 text-slate-950">
      <section className="mx-auto w-full max-w-md">
        <Link href="/sicher" className="inline-flex items-center gap-2 text-sm font-bold text-slate-500"><ArrowLeft className="h-4 w-4" /> Arbeitsbereich</Link>
        <h1 className="mt-5 text-3xl font-black tracking-tight">Mila-Support</h1>
        <p className="mt-2 text-sm font-semibold leading-6 text-slate-500">Fragen zur Nutzung des Finanzassistenten oder technische Probleme melden.</p>
        <form onSubmit={openMail}>
          <div className="mt-6 space-y-4 rounded-[1.8rem] border border-violet-100 bg-white p-5 shadow-sm">
            <Field label="Kontaktname"><input required maxLength={100} value={name} onChange={(event)=>setName(event.target.value)} placeholder="Name" className={inputClass}/></Field>
            <Field label="Geschäftliche E-Mail"><input required maxLength={254} type="email" value={email} onChange={(event)=>setEmail(event.target.value)} placeholder="name@unternehmen.de" className={inputClass}/></Field>
            <Field label="Thema"><select value={topic} onChange={(event)=>setTopic(event.target.value)} className={inputClass}><option>Technische Hilfe</option><option>Belege und E-Rechnungen</option><option>Mandanten und Vorgänge</option><option>Übergaben und Export</option><option>Feedback</option></select></Field>
            <Field label="Anliegen"><textarea required maxLength={1500} value={message} onChange={(event)=>setMessage(event.target.value)} rows={5} placeholder="Welche Funktion betrifft es? Was ist passiert?" className={inputClass+' resize-none'}/></Field>
            <p className="text-xs leading-5 text-slate-500">Keine vertraulichen Mandantendaten, Zugangsdaten oder Belege per E-Mail übermitteln.</p>
          </div>
          {error&&<p role="alert" className="mt-3 text-sm text-amber-800">{error}</p>}
          <button type="submit" className="mt-4 flex w-full items-center justify-center gap-2 rounded-2xl bg-slate-950 px-4 py-4 text-sm font-black text-white"><Mail className="h-4 w-4"/> Support-E-Mail vorbereiten</button>
          <p className="mt-3 text-center text-xs leading-5 text-slate-500">Öffnet einen E-Mail-Entwurf. Versendet wird nur, wenn du ihn selbst abschickst.</p>
        </form>
      </section>
    </main>
  )
}
function Field({label,children}:{label:string;children:React.ReactNode}) {
  return <label className="block text-xs font-black text-slate-600">{label}<span className="mt-2 block">{children}</span></label>
}
