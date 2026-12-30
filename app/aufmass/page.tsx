'use client'

import { useEffect, useRef, useState } from 'react'
import Link from 'next/link'
import { ArrowLeft, Ruler, Plus, X } from 'lucide-react'
import { ACTIVE_CLIENT_KEY, getActiveClientId, supabase } from '@/lib/supabase'
import { calculateAufmass, formatArea, type OpeningInput } from '@/lib/aufmass-draft'

const field = 'w-full min-w-0 rounded-xl border border-slate-200 bg-white p-3 text-base text-slate-950 outline-none focus:border-violet-500'
const emptyOpening = ():OpeningInput=>({label:'Tür',width:'',height:''})

export default function AufmassPage() {
  const [width,setWidth]=useState('')
  const [height,setHeight]=useState('')
  const [openings,setOpenings]=useState<OpeningInput[]>([])
  const [scope,setScope]=useState({userId:'',clientId:''})
  const [busy,setBusy]=useState(false)
  const [error,setError]=useState('')
  const [saved,setSaved]=useState(false)
  const scopeRef=useRef(scope)
  const requestId=useRef('')
  const pending=useRef<AbortController|null>(null)
  const mounted=useRef(true)
  let result: ReturnType<typeof calculateAufmass>|null=null
  let calculationError=''
  try { result=calculateAufmass({width,height,openings}) }
  catch(e) { if(width && height) calculationError=e instanceof Error?e.message:'Aufmaß ungültig.' }

  function syncScope(next:{userId:string;clientId:string}) {
    if(scopeRef.current.userId===next.userId && scopeRef.current.clientId===next.clientId) return
    pending.current?.abort()
    pending.current=null
    requestId.current=''
    scopeRef.current=next
    setScope(next)
    setWidth('');setHeight('');setOpenings([]);setError('');setSaved(false);setBusy(false)
  }
  useEffect(()=>{
    mounted.current=true
    let receivedAuthEvent=false
    const {data:{subscription}}=supabase.auth.onAuthStateChange((_event,session)=>{
      if(!mounted.current)return
      receivedAuthEvent=true
      syncScope({userId:session?.user?.id||'',clientId:session?getActiveClientId():''})
    })
    void supabase.auth.getSession().then(({data:{session}})=>{
      if(mounted.current&&!receivedAuthEvent) syncScope({userId:session?.user?.id||'',clientId:session?getActiveClientId():''})
    }).catch(()=>{})
    const clientChange=()=>syncScope({userId:scopeRef.current.userId,clientId:scopeRef.current.userId?getActiveClientId():''})
    const storage=(event:StorageEvent)=>{if(event.key===ACTIVE_CLIENT_KEY||event.key===null)clientChange()}
    window.addEventListener('mila-active-client-change',clientChange)
    window.addEventListener('storage',storage)
    return ()=>{mounted.current=false;subscription.unsubscribe();window.removeEventListener('mila-active-client-change',clientChange);window.removeEventListener('storage',storage);pending.current?.abort();pending.current=null}
  },[])

  function edited() { requestId.current='';setSaved(false);setError('') }
  function changeOpening(index:number,value:Partial<OpeningInput>) {
    edited();setOpenings(old=>old.map((item,i)=>i===index?{...item,...value}:item))
  }
  async function save() {
    if(!result || busy || saved || pending.current || !scope.userId || !scope.clientId)return
    const captured=scopeRef.current
    const controller=new AbortController()
    pending.current=controller
    setBusy(true);setError('')
    try {
      const {data:{session}}=await supabase.auth.getSession()
      if(controller.signal.aborted)return
      if(!session || session.user.id!==captured.userId || getActiveClientId()!==captured.clientId){
        syncScope({userId:session?.user?.id||'',clientId:session?getActiveClientId():''})
        setError('Akte oder Sitzung gewechselt. Bitte Aufmaß erneut erfassen.')
        return
      }
      requestId.current ||= crypto.randomUUID()
      const response=await fetch('/api/aufmass',{method:'POST',headers:{'Content-Type':'application/json',Authorization:`Bearer ${session.access_token}`},body:JSON.stringify({clientId:captured.clientId,requestId:requestId.current,confirmedSave:true,input:{width,height,openings}}),signal:controller.signal})
      const data=await response.json()
      if(controller.signal.aborted||scopeRef.current!==captured||getActiveClientId()!==captured.clientId)return
      if(!response.ok||!data.success||data.caseId!==requestId.current) {setError(data.error||'Speicherung nicht bestätigt.');return}
      setSaved(true)
    } catch {if(!controller.signal.aborted)setError('Speicherung nicht bestätigt. Erneut versuchen, ohne den Entwurf zu ändern.')}
    finally {if(pending.current===controller){pending.current=null;setBusy(false)}}
  }

  return <main className="min-h-screen bg-[#faf9fc] px-4 pb-28 pt-5 text-slate-950">
    <div className="mx-auto max-w-lg space-y-4">
      <Link href="/sicher" className="inline-flex items-center gap-2 text-sm font-bold text-slate-600"><ArrowLeft className="h-4 w-4"/> Arbeitsbereich</Link>
      <header className="rounded-3xl bg-violet-600 p-5 text-white">
        <Ruler className="mb-3 h-6 w-6"/>
        <h1 className="text-2xl font-black">Aufmaß – Trockenbauwand</h1>
        <p className="mt-1 text-sm text-violet-100">Rechnerischer Entwurf · Maße manuell erfassen</p>
      </header>
      <section className="space-y-4 rounded-3xl border bg-white p-4">
        <h2 className="font-black">Hauptwand</h2>
        <div className="grid grid-cols-2 gap-3">
          <label className="text-xs font-bold text-slate-600">Breite (m)<input className={field+' mt-2'} inputMode="decimal" placeholder="3,80" value={width} disabled={busy||saved} onChange={e=>{edited();setWidth(e.target.value)}}/></label>
          <label className="text-xs font-bold text-slate-600">Höhe (m)<input className={field+' mt-2'} inputMode="decimal" placeholder="2,40" value={height} disabled={busy||saved} onChange={e=>{edited();setHeight(e.target.value)}}/></label>
        </div>
      </section>
      <section className="space-y-3 rounded-3xl border bg-white p-4">
        <h2 className="font-black">Öffnungen und Abzüge</h2>
        {openings.map((item,index)=><div key={index} className="space-y-2 rounded-xl border p-3">
          <div className="flex items-center gap-2">
            <select aria-label={`Art des Abzugs ${index+1}`} className={field} disabled={busy||saved} value={item.label} onChange={e=>changeOpening(index,{label:e.target.value})}><option>Tür</option><option>Fenster</option><option>Sonstiger Abzug</option></select>
            <button type="button" aria-label={`Abzug ${index+1} entfernen`} disabled={busy||saved} onClick={()=>{edited();setOpenings(old=>old.filter((_,i)=>i!==index))}} className="p-3 text-slate-600"><X className="h-5 w-5"/></button>
          </div>
          <div className="grid grid-cols-2 gap-2">
            <label className="text-xs font-bold text-slate-600">Breite (m)<input className={field+' mt-1'} inputMode="decimal" value={item.width} disabled={busy||saved} onChange={e=>changeOpening(index,{width:e.target.value})}/></label>
            <label className="text-xs font-bold text-slate-600">Höhe (m)<input className={field+' mt-1'} inputMode="decimal" value={item.height} disabled={busy||saved} onChange={e=>changeOpening(index,{height:e.target.value})}/></label>
          </div>
        </div>)}
        <button type="button" disabled={busy||saved||openings.length>=30} onClick={()=>{edited();setOpenings(old=>[...old,emptyOpening()])}} className="flex w-full items-center justify-center gap-2 rounded-xl border border-violet-200 bg-violet-50 p-3 text-sm font-bold text-violet-700 disabled:opacity-50"><Plus className="h-4 w-4"/> Öffnung hinzufügen</button>
      </section>
      <section className="space-y-3 rounded-3xl border bg-white p-4">
        <h2 className="font-black">Rechnerische Nettofläche</h2>
        {result?<><div className="flex justify-between text-sm text-slate-600"><span>Wandfläche</span><strong>{formatArea(result.wall_area_mm2)} m²</strong></div><div className="flex justify-between text-sm text-slate-600"><span>Abzüge</span><strong>− {formatArea(result.deductions_mm2)} m²</strong></div><div className="border-t pt-3 text-3xl font-black">{formatArea(result.net_area_mm2)} m²</div></>:<p className="text-sm text-slate-500">{calculationError||'Bitte alle Maße eingeben.'}</p>}
        <p className="text-xs leading-5 text-slate-500">Maße, Lage und mögliche Überlappungen der Öffnungen sowie Abrechnungsregeln sind nicht geprüft. Keine Freigabe oder Abrechnung.</p>
        {!scope.userId?<Link href="/login" className="block rounded-xl bg-violet-50 p-3 text-center text-sm font-bold text-violet-700">Anmelden zum Speichern</Link>:!scope.clientId?<p className="text-sm font-bold text-slate-600">Zuerst oben eine Akte auswählen.</p>:null}
        {error&&<p role="alert" className="rounded-xl bg-amber-50 p-3 text-sm text-amber-900">{error}</p>}
        {!saved?<button type="button" disabled={!result||!scope.userId||!scope.clientId||busy} onClick={()=>void save()} className="w-full rounded-xl bg-violet-600 p-3 text-sm font-black text-white disabled:opacity-40">{busy?'Wird gespeichert …':'Als ungeprüften Vorgang speichern'}</button>:<><p role="status" className="rounded-xl bg-emerald-50 p-3 text-sm font-bold text-emerald-800">Entwurf in der aktiven Akte gespeichert.</p><Link href="/jetzt" className="block rounded-xl bg-violet-600 p-3 text-center text-sm font-bold text-white">Zu den Vorgängen</Link></>}
      </section>
    </div>
  </main>
}
