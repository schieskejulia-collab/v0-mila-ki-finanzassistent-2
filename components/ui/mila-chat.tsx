'use client'

import { useEffect, useRef, useState, type FormEvent } from 'react'
import Link from 'next/link'
import { supabase } from '@/lib/supabase'
import { FINANCE_ASSISTANT_NAME, FINANCE_ASSISTANT_WELCOME, FINANCE_ASSISTANT_STARTERS } from '@/lib/finance-assistant-role'

type Message = {
  id: string
  role: 'user' | 'assistant'
  content: string
}

type Scope = { userId: string }
const emptyScope: Scope = { userId: '' }

export function MilaChat() {
  const [scope, setScope] = useState<Scope>(emptyScope)
  const [ready, setReady] = useState(false)
  const [messages, setMessages] = useState<Message[]>([])
  const [input, setInput] = useState('')
  const [isLoading, setIsLoading] = useState(false)
  const [error, setError] = useState('')
  const scopeRef = useRef<Scope>(emptyScope)
  const requestRef = useRef<AbortController | null>(null)
  const chatEndRef = useRef<HTMLDivElement>(null)

  // A new conversation starts on each account change; old localStorage
  // chats are intentionally neither loaded nor deleted.
  function syncScope(next: Scope) {
    const current = scopeRef.current
    if (current.userId !== next.userId) {
      requestRef.current?.abort()
      requestRef.current = null
      scopeRef.current = next
      setScope(next)
      setMessages([])
      setInput('')
      setError('')
      setIsLoading(false)
    }
  }

  useEffect(() => {
    let mounted = true
    let receivedAuthEvent = false
    const { data: { subscription } } = supabase.auth.onAuthStateChange((_event, session) => {
      if (!mounted) return
      receivedAuthEvent = true
      syncScope({ userId: session?.user?.id || '' })
      setReady(true)
    })
    void supabase.auth.getSession().then(({ data: { session } }) => {
      if (!mounted || receivedAuthEvent) return
      syncScope({ userId: session?.user?.id || '' })
      setReady(true)
    }).catch(() => { if (mounted) setReady(true) })
    return () => {
      mounted = false
      subscription.unsubscribe()
      requestRef.current?.abort()
      requestRef.current = null
    }
  }, [])

  useEffect(() => {
    if (messages.length) chatEndRef.current?.scrollIntoView({ behavior: 'smooth', block: 'nearest' })
  }, [messages, isLoading])

  function reset() {
    requestRef.current?.abort()
    requestRef.current = null
    setMessages([])
    setInput('')
    setError('')
    setIsLoading(false)
  }

  async function send(text: string) {
    const clean = text.trim()
    if (!scopeRef.current.userId || !clean || clean.length > 4000 || requestRef.current) return
    const controller = new AbortController()
    requestRef.current = controller
    const requestedScope = scopeRef.current
    setIsLoading(true)
    setError('')
    const id = Math.random().toString(36).slice(2)
    try {
      const { data: { session } } = await supabase.auth.getSession()
      if (controller.signal.aborted) return
      const freshScope = { userId: session?.user?.id || '' }
      if (!session || freshScope.userId !== requestedScope.userId) {
        syncScope(freshScope)
        setError('Die Sitzung hat sich geändert. Bitte starte deine Frage erneut.')
        return
      }
      const history = messages.slice(-8).map(({ role, content }) => ({ role, content }))
      setMessages(previous => [...previous, { id: id + '-user', role: 'user', content: clean }])
      setInput('')
      const response = await fetch('/api/chat', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${session.access_token}` },
        body: JSON.stringify({ message: clean, messages: history }),
        signal: controller.signal,
        cache: 'no-store',
      })
      const data = await response.json()
      if (controller.signal.aborted || scopeRef.current !== requestedScope) return
      if (!response.ok || !data.success || typeof data.reply !== 'string') {
        setError(typeof data.reply === 'string' ? data.reply : 'Die Anfrage konnte nicht verarbeitet werden.')
        setMessages(previous => previous.filter(message => message.id !== id + '-user'))
        setInput(clean)
        return
      }
      setMessages(previous => [...previous, { id: id + '-assistant', role: 'assistant', content: data.reply }])
    } catch {
      if (!controller.signal.aborted) {
        setError('Die Verbindung ist gerade nicht verfügbar. Bitte erneut versuchen.')
        setMessages(previous => previous.filter(message => message.id !== id + '-user'))
        setInput(clean)
      }
    } finally {
      if (requestRef.current === controller) {
        requestRef.current = null
        setIsLoading(false)
      }
    }
  }

  function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    void send(input)
  }

  const enabled = ready && Boolean(scope.userId)
  return (
    <section className="mx-auto w-full max-w-2xl overflow-hidden rounded-[2rem] border border-violet-100 bg-white shadow-sm">
      <header className="flex items-center justify-between gap-3 bg-violet-600 px-5 py-5 text-white">
        <div className="min-w-0">
          <h1 className="text-xl font-black tracking-tight">{FINANCE_ASSISTANT_NAME}</h1>
          <p className="mt-1 text-xs font-medium text-violet-100">E-Rechnungen · Belege</p>
        </div>
        <button type="button" onClick={reset} disabled={!messages.length && !input && !isLoading} className="shrink-0 rounded-xl bg-white/15 px-3 py-2 text-xs font-bold disabled:opacity-50">Neuer Chat</button>
      </header>
      <div className="space-y-4 p-4">
        <p className="rounded-2xl bg-violet-50 p-4 text-sm leading-6 text-slate-800">{FINANCE_ASSISTANT_WELCOME}</p>
        {!ready ? (
          <p className="text-sm text-slate-500">Sitzung wird geprüft …</p>
        ) : !enabled ? (
          <Link href="/login" className="block rounded-xl bg-violet-600 p-3 text-center text-sm font-bold text-white">Anmelden, um Mila zu nutzen</Link>
        ) : (
          <>
            <p className="text-xs leading-5 text-slate-500">Nur eingegebener Chattext wird an den KI-Dienst (Groq) übermittelt. Keine automatisch geladenen Konten- oder Dokumentdaten. Bitte keine vertraulichen Daten eingeben. Der Chatverlauf bleibt nur während dieser Sitzung im Fenster.</p>
            <div className="grid gap-2">
              {!messages.length && FINANCE_ASSISTANT_STARTERS.map(starter => (
                <button key={starter} type="button" disabled={isLoading} onClick={() => void send(starter)} className="rounded-xl border border-slate-200 px-4 py-3 text-left text-sm font-semibold text-slate-800 disabled:opacity-50">{starter}</button>
              ))}
            </div>
            <div aria-live="polite" className="max-h-[55vh] space-y-3 overflow-y-auto">
              {messages.map(message => (
                <div key={message.id} className={message.role === 'user' ? 'ml-auto w-fit max-w-[88%] rounded-2xl bg-violet-600 px-4 py-3 text-sm leading-6 text-white' : 'mr-auto w-fit max-w-[94%] rounded-2xl border border-slate-200 bg-slate-50 px-4 py-3 text-sm leading-6 text-slate-800'}>
                  <p className="whitespace-pre-wrap break-words">{message.content}</p>
                </div>
              ))}
              {isLoading && <p className="text-sm text-slate-500">Anfrage wird bearbeitet …</p>}
              <div ref={chatEndRef} />
            </div>
            {error && <p role="alert" className="rounded-xl border border-amber-200 bg-amber-50 p-3 text-sm text-amber-900">{error}</p>}
            <form onSubmit={submit} className="flex items-end gap-2">
              <textarea aria-label="Fachliche Frage" value={input} onChange={event => setInput(event.target.value)} maxLength={4000} rows={2} placeholder="Fachliche Frage eingeben …" className="min-w-0 flex-1 resize-none rounded-2xl border border-slate-200 p-3 text-base outline-none focus:border-violet-500" />
              <button type="submit" disabled={!input.trim() || isLoading} className="rounded-xl bg-violet-600 px-4 py-3 text-sm font-bold text-white disabled:opacity-50">Senden</button>
            </form>
          </>
        )}
        <p className="text-xs font-medium text-slate-500">Mila bereitet vor. Fachliche Entscheidungen und Freigaben bleiben beim Menschen.</p>
      </div>
    </section>
  )
}
