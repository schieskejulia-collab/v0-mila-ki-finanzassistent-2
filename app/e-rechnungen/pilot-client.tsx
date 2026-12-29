'use client'

import Link from 'next/link'
import { useEffect, useRef, useState } from 'react'
import { getActiveClientId, supabase } from '@/lib/supabase'

type Doc = {id:string;client_id:string;case_id:string;file_name:string;title:string|null}
type Scope = {clientId:string;caseId:string;documentId:string}
type Case = {id:string;client_id:string;subject:string|null}
type Proof = {
  success:true;proofId:string;proofEventHash:string;effectiveStatus:'READY_FOR_REVIEW'|'BLOCKED'
  review:{status:string;inputSha256:string;reportSha256:string|null;pdf:boolean;technicalAccepted:boolean;resourceVerification:boolean;blockerCodes:string[]}
  business?:{status:string;codes:string[];amount?:string;currency?:string}
  origin?:{status:string;codes?:string[]}
  approvalGranted:boolean;approvalId?:string;localHandoffPrepared?:boolean;packetId?:string;packetSha256?:string
}
type Result = Record<string,unknown>
const id = (v:unknown):v is string => typeof v==='string'&&/^[A-Za-z0-9_-]{1,128}$/.test(v)
const hash = (v:unknown):v is string => typeof v==='string'&&/^[a-f0-9]{64}$/.test(v)
const messages:Record<string,string> = {
  NO_CURRENT_PROOF:'Für diese Rechnung liegt kein aktueller Prüfnachweis vor.',
  LOCAL_REVIEW_DISABLED:'Die lokale Prüfumgebung wurde noch nicht aktiviert.',
  ENGINE_RAM_WORKSPACE_UNAVAILABLE:'Sicherer RAM-Arbeitsbereich fehlt. Die Prüfung bleibt gesperrt.',
  RECOVERY_REQUIRED:'Ein vorheriger Vorgang ist nicht eindeutig abgeschlossen. Betreiberprüfung erforderlich.',
  ORIGINAL_CHANGED:'Die Originaldatei wurde verändert. Dieser Prüfstand darf nicht verwendet werden.',
  SCOPE_CHANGED:'Die Zuordnung der Rechnung hat sich geändert. Dieser Prüfstand darf nicht verwendet werden.',
  BUSINESS_RESERVATION_RETIRED:'Dieses Übergabepaket wurde intern stillgelegt.',
  ASSIGNMENT_REVISION_REQUIRED:'Die erforderliche Dokumentversionsverwaltung ist noch nicht angebunden.',
  DOCUMENT_NOT_IN_SCOPE:'Die Rechnung ist dieser Akte nicht eindeutig zugeordnet.',
  AUTH_REQUIRED:'Bitte erneut in Mila anmelden.',
  UPLOAD_STATUS_UNKNOWN:'Upload nicht eindeutig bestätigt. Akte aktualisieren und Betreiberprüfung anfordern; nicht blind erneut hochladen.',
  INVALID_FILE_SIZE:'Der Pilot akzeptiert Dateien bis 8 MiB.',
  UNSUPPORTED_FILE_TYPE:'Bitte eine XML- oder PDF-Rechnung auswählen.',
  REVIEW_REQUEST_FAILED:'Die Antwort war nicht eindeutig. Bitte zuerst den Status erneut laden.',
}
const friendly = (code:string)=>messages[code]||code
const proofRef=(p:Proof)=>({proofId:p.proofId,inputSha256:p.review.inputSha256,reportSha256:p.review.reportSha256,proofEventHash:p.proofEventHash})
function validProof(r:Result):r is Result & Proof {
  const p=r as unknown as Proof
  return r.success===true&&id(p.proofId)&&hash(p.proofEventHash)&&p.review!=null&&hash(p.review.inputSha256)&&
    (p.review.reportSha256===null||hash(p.review.reportSha256))&&Array.isArray(p.review.blockerCodes)&&
    ['BLOCKED','READY_FOR_REVIEW'].includes(p.effectiveStatus)&&typeof p.approvalGranted==='boolean'&&
    (!p.approvalGranted||id(p.approvalId))&&(!p.localHandoffPrepared||(p.approvalGranted&&id(p.packetId)&&hash(p.packetSha256)))
}
const button='rounded-xl bg-slate-950 px-4 py-3 text-sm font-semibold text-white disabled:cursor-not-allowed disabled:opacity-40'
const secondary='rounded-xl border border-slate-300 bg-white px-4 py-3 text-sm font-semibold text-slate-800 disabled:opacity-40'
const label='text-xs font-semibold uppercase tracking-wide text-slate-500'

export default function ERechnungenPage(){
  const [client,setClient]=useState(''),[name,setName]=useState(''),[docs,setDocs]=useState<Doc[]>([]),[selected,setSelected]=useState('')
  const [cases,setCases]=useState<Case[]>([]),[uploadCase,setUploadCase]=useState(''),[file,setFile]=useState<File|null>(null),[uploadNotice,setUploadNotice]=useState('')
  const [busy,setBusy]=useState(''),[error,setError]=useState(''),[proof,setProof]=useState<Proof|null>(null),[loaded,setLoaded]=useState(false)
  const [report,setReport]=useState<string|null>(null),[businessConfirmed,setBusinessConfirmed]=useState(false),[visualConfirmed,setVisualConfirmed]=useState(false)
  const [resolution,setResolution]=useState<Result|null>(null),[mode,setMode]=useState<'cancel'|'replace'>('cancel'),[reason,setReason]=useState('WRONG_AMOUNT'),[replacement,setReplacement]=useState(''),[plan,setPlan]=useState<Result|null>(null),[confirmed,setConfirmed]=useState(false)
  const generation=useRef(0),working=useRef(false)
  const doc=docs.find(d=>d.id===selected)
  const scope=doc?{clientId:client,caseId:doc.case_id,documentId:doc.id}:null
  function reset(){
    setProof(null);setLoaded(false);setReport(null);setBusinessConfirmed(false);setVisualConfirmed(false);setResolution(null);setPlan(null);setConfirmed(false)
  }
  async function loadDocuments(){
    const g=++generation.current
    reset();setSelected('');setDocs([]);setCases([]);setUploadCase('');setFile(null);setError('');setBusy('Akte laden');working.current=true
    const active=getActiveClientId();setClient(active);setName('')
    try{
      if(!active)return
      const {data:session}=await supabase.auth.getSession()
      if(!session.session)throw new Error('AUTH_REQUIRED')
      const [c,d,k]=await Promise.all([
        supabase.from('clients').select('id,name').eq('id',active).maybeSingle(),
        supabase.from('documents').select('id,client_id,case_id,file_name,title').eq('client_id',active).order('created_at',{ascending:false}),
        supabase.from('mila_intake_cases').select('id,client_id,subject').eq('client_id',active).order('created_at',{ascending:false})
      ])
      if(c.error||d.error||k.error||!c.data)throw new Error('Akte konnte nicht geladen werden.')
      if(g!==generation.current)return
      setName(String(c.data.name||'Aktive Akte'))
      setCases((k.data||[]).filter((x:any)=>id(x.id)&&x.client_id===active) as Case[])
      setDocs((d.data||[]).filter((x:any)=>id(x.id)&&id(x.case_id)&&x.client_id===active&&typeof x.file_name==='string'&&/\.(xml|pdf)$/i.test(x.file_name)) as Doc[])
    }catch(e){if(g===generation.current)setError(friendly(e instanceof Error?e.message:'REVIEW_REQUEST_FAILED'))}
    finally{if(g===generation.current){working.current=false;setBusy('')}}
  }
  useEffect(()=>{void loadDocuments();return()=>{generation.current++;working.current=false}},[])
  async function upload(){
    if(!file||!uploadCase||!client||working.current||!cases.some(c=>c.id===uploadCase&&c.client_id===client))return
    const g=generation.current
    working.current=true;setBusy('Original hochladen');setError('');setUploadNotice('')
    try{
      if(getActiveClientId()!==client)throw new Error('SCOPE_CHANGED')
      if(file.size<1||file.size>8*1024*1024)throw new Error('INVALID_FILE_SIZE')
      const ext=file.name.match(/\.(xml|pdf)$/i)?.[1]?.toLowerCase()
      if(!ext)throw new Error('UNSUPPORTED_FILE_TYPE')
      const {data}=await supabase.auth.getSession()
      if(!data.session?.access_token)throw new Error('AUTH_REQUIRED')
      const r=await fetch('/api/mila/petraplan/upload',{method:'POST',credentials:'same-origin',cache:'no-store',headers:{
        Authorization:'Bearer '+data.session.access_token,'Content-Type':ext==='xml'?'application/xml':'application/pdf',
        'X-Mila-Client-Id':client,'X-Mila-Case-Id':uploadCase,'X-Mila-File-Name':encodeURIComponent(file.name)},body:file})
      const j:Result=await r.json().catch(()=>({}))
      if(!r.ok||j.success!==true||j.reviewed!==false||j.releaseAllowed!==false||j.clientId!==client||j.caseId!==uploadCase||!id(j.documentId))throw new Error(typeof j.code==='string'?j.code:'UPLOAD_STATUS_UNKNOWN')
      if(g!==generation.current||getActiveClientId()!==client)return
      setUploadNotice('Original hochgeladen und Vorgang zugeordnet. Die Rechnung ist noch ungeprüft.')
      // Reload the authoritative data. No automatic check or approval.
      await loadDocuments()
    }catch(e){if(g===generation.current){setError(friendly(e instanceof Error?e.message:'UPLOAD_STATUS_UNKNOWN'));setFile(null)}}
    finally{if(g===generation.current){working.current=false;setBusy('')}}
  }
  async function post(s:Scope,action:string,extra:Result={}):Promise<Result>{
    if(getActiveClientId()!==s.clientId)throw new Error('SCOPE_CHANGED')
    const {data}=await supabase.auth.getSession()
    if(!data.session?.access_token)throw new Error('AUTH_REQUIRED')
    const r=await fetch('/api/mila/petraplan/review',{method:'POST',credentials:'same-origin',cache:'no-store',
      headers:{'Content-Type':'application/json',Authorization:'Bearer '+data.session.access_token},
      body:JSON.stringify({action,...s,...extra})})
    const j:Result=await r.json().catch(()=>({}))
    if(!r.ok||j.success!==true)throw new Error(typeof j.code==='string'?j.code:'REVIEW_REQUEST_FAILED')
    if(j.releaseAllowed!==false||j.handoffReady!==false||j.execution!=='not_executed'||j.clientId!==s.clientId||j.caseId!==s.caseId||j.documentId!==s.documentId)throw new Error('REVIEW_REQUEST_FAILED')
    if(getActiveClientId()!==s.clientId)throw new Error('SCOPE_CHANGED')
    return j
  }
  async function refresh(s:Scope,g:number){
    const isCurrent=()=>g===generation.current
    const res=await post(s,'resolution_status')
    if(!isCurrent())return
    setResolution(res)
    if(res.role==='source'&&res.originalRetired===true){setProof(null);setLoaded(false);return}
    try{
      const data=await post(s,'status')
      if(!validProof(data))throw new Error('REVIEW_REQUEST_FAILED')
      if(isCurrent()){setProof(data);setLoaded(true)}
    }catch(e){
      if(e instanceof Error&&e.message==='NO_CURRENT_PROOF'){
        if(isCurrent()){setProof(null);setLoaded(true)}
      }else throw e
    }
  }
  async function select(value:string){
    if(working.current)return
    setSelected(value);reset();setError('')
    const target=docs.find(d=>d.id===value)
    if(!target)return
    const g=++generation.current;working.current=true;setBusy('Status laden')
    try{await refresh({clientId:client,caseId:target.case_id,documentId:target.id},g)}
    catch(e){if(g===generation.current)setError(friendly(e instanceof Error?e.message:'REVIEW_REQUEST_FAILED'))}
    finally{if(g===generation.current){working.current=false;setBusy('')}}
  }
  async function run(action:string,extra:Result={}){
    if(!scope||working.current)return
    const g=generation.current
    setError('');working.current=true;setBusy('Bitte warten …')
    try{
      if(action==='refresh'){reset();await refresh(scope,g);return}
      const r=await post(scope,action,extra)
      if(g!==generation.current)return
      if(action==='view'){setReport(typeof r.reportText==='string'?r.reportText:null);return}
      if(action==='package'){
        if(typeof r.packetText!=='string'||r.packetSha256!==proof?.packetSha256||r.packetId!==proof?.packetId)throw new Error('REVIEW_REQUEST_FAILED')
        const url=URL.createObjectURL(new Blob([r.packetText],{type:'application/json'}))
        const a=document.createElement('a');a.href=url;a.download='Mila-Uebergabe.json';a.click();setTimeout(()=>URL.revokeObjectURL(url),1000);return
      }
      if(action==='resolution_plan'){if(!hash(r.planSha256))throw new Error('REVIEW_REQUEST_FAILED');setPlan(r);setConfirmed(false);return}
      reset();await refresh(scope,g)
    }catch(e){
      if(g===generation.current){
        // No retries or guessed result after a failed/ambiguous response.
        reset();setError(friendly(e instanceof Error?e.message:'REVIEW_REQUEST_FAILED'))
      }
    }finally{if(g===generation.current){working.current=false;setBusy('')}}
  }
  const ready=!!proof&&proof.effectiveStatus==='READY_FOR_REVIEW'&&proof.review.status==='READY_FOR_REVIEW'&&proof.review.technicalAccepted===true&&proof.review.resourceVerification===true&&proof.business?.status==='MATCHED'&&proof.origin?.status==='MATCHED'
  const baseline=proof&&proofRef(proof)
  const packet=proof?.localHandoffPrepared&&proof.approvalId&&proof.packetId&&proof.packetSha256&&baseline?
    {...baseline,approvalId:proof.approvalId,packetId:proof.packetId,packetSha256:proof.packetSha256}:null
  const retired=resolution?.role==='source'&&resolution.originalRetired===true
  const next=docs.find(d=>d.id===replacement&&d.id!==selected)
  const decision=packet?{...packet,mode,reason,replacement:mode==='replace'&&next?{caseId:next.case_id,documentId:next.id}:null}:null
  return <main className="min-h-screen bg-slate-50 p-4 pb-24 text-slate-950 sm:p-8">
    <div className="mx-auto max-w-3xl space-y-4">
      <Link href="/dokumente" className="text-sm font-semibold text-slate-600">← Arbeitsakte</Link>
      <header className="space-y-2"><h1 className="text-3xl font-bold tracking-tight">E-Rechnungen</h1><p className="text-sm text-slate-600">Mila · PetraPlan — lokale Prüf- und Übergabeumgebung</p></header>
      <section className="space-y-3 rounded-2xl border border-slate-200 bg-white p-5">
        <p className={label}>Mandant</p><p className="text-lg font-semibold">{name||'Keine Akte ausgewählt'}</p>
        <button className={secondary} disabled={!!busy} onClick={()=>{setUploadNotice('');void loadDocuments()}}>Akte aktualisieren</button>
        <label className="block text-sm font-semibold" htmlFor="invoice">Zugeordnete Rechnung</label>
        <select id="invoice" className="w-full rounded-xl border border-slate-300 bg-white p-3" value={selected} onChange={e=>void select(e.target.value)} disabled={!!busy||!client}>
          <option value="">Dokument auswählen</option>{docs.map(d=><option key={d.id} value={d.id}>{d.title||d.file_name} — {d.file_name}</option>)}
        </select>
        {!docs.length&&!busy&&<p className="text-sm text-slate-600">Noch keine zugeordnete XML- oder PDF-Datei.</p>}
        <Link href="/dokumente" className="inline-block text-sm font-semibold underline">Dokumente verwalten</Link>
        <div className="space-y-3 border-t border-slate-200 pt-4">
          <h2 className="font-bold">Rechnung hinzufügen</h2>
          <label htmlFor="case-upload" className="block text-sm font-semibold">Vorgang</label>
          <select id="case-upload" className="w-full rounded-xl border border-slate-300 p-3" value={uploadCase} disabled={!!busy} onChange={e=>{setUploadCase(e.target.value);setFile(null);setUploadNotice('')}}>
            <option value="">Vorgang auswählen</option>{cases.map(c=><option key={c.id} value={c.id}>{c.subject||c.id}</option>)}
          </select>
          <input key={uploadCase} aria-label="XML- oder PDF-Rechnung" type="file" accept=".xml,.pdf,application/xml,text/xml,application/pdf" disabled={!!busy||!uploadCase} onChange={e=>setFile(e.target.files?.[0]||null)} className="block w-full text-sm"/>
          <button className={button} disabled={!!busy||!uploadCase||!file} onClick={()=>void upload()}>Original hochladen</button>
          <p className="text-xs text-slate-600">XML (UTF-8) oder PDF, maximal 8 MiB. Der Upload ist noch keine Prüfung.</p>
          {uploadNotice&&<p role="status" className="rounded-xl bg-slate-100 p-3 text-sm">{uploadNotice}</p>}
        </div>
      </section>
      {busy&&<p role="status" className="rounded-xl border bg-white p-3 text-sm">{busy}</p>}
      {error&&<p role="alert" className="rounded-xl border border-slate-400 bg-white p-4 font-medium">{error}</p>}
      {scope&&<section className="space-y-4 rounded-2xl border border-slate-200 bg-white p-5">
        <div className="flex flex-wrap justify-between gap-2"><h2 className="text-xl font-bold">Prüfstand</h2><button className={secondary} disabled={!!busy} onClick={()=>void run('refresh')}>Status laden</button></div>
        {retired?<p>Intern stillgelegt. Original und Historie bleiben erhalten; keine externe Stornierung.</p>:loaded&&!proof?<><p>Kein aktueller Prüfnachweis.</p><button className={button} disabled={!!busy} onClick={()=>void run('check')}>Rechnung prüfen</button></>:null}
        {proof&&<>
          <div className="rounded-xl bg-slate-100 p-4"><p className="text-lg font-bold">{packet?'Übergabepaket archiviert':proof.approvalGranted?'Intern bestätigt':ready?'Zur menschlichen Prüfung bereit':'Gesperrt'}</p><p className="mt-1 text-xs text-slate-600">Letzter nachgewiesener Stand. Vor jeder Freigabe und Übergabe werden die Quellen erneut geprüft.</p></div>
          <dl className="grid gap-3 sm:grid-cols-3">
            <div><dt className={label}>Technik</dt><dd className="font-semibold">{proof.review.status==='READY_FOR_REVIEW'?'Bestanden':'Gesperrt'}</dd></div>
            <div><dt className={label}>Geschäftsabgleich</dt><dd className="font-semibold">{proof.business?.status==='MATCHED'?'Abgeglichen':'Nicht bestätigt'}</dd></div>
            <div><dt className={label}>Herkunft</dt><dd className="font-semibold">{proof.origin?.status==='MATCHED'?'Abgeglichen':'Nicht bestätigt'}</dd></div>
          </dl>
          {proof.business?.amount&&<p className="text-sm">Betrag: <strong>{proof.business.amount} {proof.business.currency}</strong></p>}
          {[...proof.review.blockerCodes,...(proof.business?.codes||[]),...(proof.origin?.codes||[])].length>0&&<ul className="space-y-1 text-sm">{[...new Set([...proof.review.blockerCodes,...(proof.business?.codes||[]),...(proof.origin?.codes||[])])].map(code=><li key={code}>{friendly(code)}</li>)}</ul>}
          <details className="text-xs text-slate-600"><summary>Original-Prüfsumme (SHA-256)</summary><code className="break-all">{proof.review.inputSha256}</code></details>
          {!packet&&<div className="flex flex-wrap gap-2"><button className={secondary} disabled={!!busy} onClick={()=>void run('view',baseline!)}>Prüfbericht ansehen</button><button className={secondary} disabled={!!busy||proof.approvalGranted} onClick={()=>void run('check')}>Erneut prüfen</button></div>}
          {report&&<pre className="max-h-80 overflow-auto whitespace-pre-wrap break-all rounded-lg bg-slate-100 p-3 text-xs">{report}</pre>}
          {ready&&!proof.approvalGranted&&<div className="space-y-3 border-t pt-4">
            <h3 className="font-bold">Menschliche Freigabe</h3>
            <Link href="/dokumente" className="text-sm font-semibold underline">Original und Geschäftsunterlagen prüfen</Link>
            <label className="flex gap-2 text-sm"><input type="checkbox" checked={businessConfirmed} onChange={e=>setBusinessConfirmed(e.target.checked)} disabled={!!busy}/>Ich habe Lieferant, Betrag, Bestellung und Herkunft anhand der Unterlagen geprüft.</label>
            {proof.review.pdf&&<label className="flex gap-2 text-sm"><input type="checkbox" checked={visualConfirmed} onChange={e=>setVisualConfirmed(e.target.checked)} disabled={!!busy}/>Ich habe das sichtbare PDF mit dem eingebetteten Rechnungsinhalt verglichen.</label>}
            <button className={button} disabled={!!busy||!report||!businessConfirmed||(proof.review.pdf&&!visualConfirmed)} onClick={()=>void run('approve',{...baseline,approved:true,businessConfirmed:true,visualConfirmed:proof.review.pdf&&visualConfirmed})}>Intern bestätigen</button>
          </div>}
          {ready&&proof.approvalGranted&&!packet&&<button className={button} disabled={!!busy} onClick={()=>void run('prepare',{...baseline,approvalId:proof.approvalId})}>Übergabepaket vorbereiten</button>}
          {packet&&<>
            <button className={button} disabled={!!busy} onClick={()=>void run('package',packet)}>Geprüftes JSON-Paket herunterladen</button>
            <details className="space-y-3 border-t pt-4"><summary className="font-semibold">Interne Stornierung oder Ersatzrechnung</summary>
              <p className="text-sm text-slate-600">Das bestehende Paket wird stillgelegt, nicht extern storniert oder gelöscht.</p>
              <select aria-label="Entscheidung" className="w-full rounded-lg border p-3" value={mode} disabled={!!busy} onChange={e=>{setMode(e.target.value as 'cancel'|'replace');setPlan(null);setConfirmed(false)}}><option value="cancel">Intern stilllegen</option><option value="replace">Ersatzrechnung zulassen</option></select>
              <select aria-label="Grund" className="w-full rounded-lg border p-3" value={reason} disabled={!!busy} onChange={e=>{setReason(e.target.value);setPlan(null);setConfirmed(false)}}>
                <option value="WRONG_AMOUNT">Falscher Betrag</option><option value="WRONG_DETAILS">Falsche Angaben</option><option value="DUPLICATE_REQUEST">Doppelter Vorgang</option><option value="WITHDRAWN">Zurückgezogen</option><option value="OTHER_REVIEWED">Sonstiger geprüfter Grund</option>
              </select>
              {mode==='replace'&&<select aria-label="Ersatzrechnung" value={replacement} className="w-full rounded-lg border p-3" disabled={!!busy} onChange={e=>{setReplacement(e.target.value);setPlan(null);setConfirmed(false)}}><option value="">Ersatzdokument auswählen</option>{docs.filter(d=>d.id!==selected).map(d=><option key={d.id} value={d.id}>{d.file_name}</option>)}</select>}
              <button className={secondary} disabled={!!busy||!decision||(mode==='replace'&&!next)} onClick={()=>void run('resolution_plan',decision!)}>Entscheidung prüfen</button>
              {plan&&<div className="space-y-3 rounded-xl bg-slate-100 p-3"><p className="text-sm">Prüfplan: {mode==='cancel'?'Intern stilllegen':next?.file_name}</p><code className="break-all text-xs">{String(plan.planSha256)}</code><label className="flex gap-2 text-sm"><input type="checkbox" checked={confirmed} onChange={e=>setConfirmed(e.target.checked)} disabled={!!busy}/>Ich bestätige genau diese interne Entscheidung.</label><button className={button} disabled={!!busy||!confirmed} onClick={()=>void run('resolution_confirm',{...decision,planSha256:plan.planSha256,confirmed:true})}>Entscheidung bestätigen</button></div>}
            </details>
          </>}
        </>}
      </section>}
      <p className="text-xs text-slate-500">Keine automatische Zahlung, Buchung oder Übermittlung. Die Oberfläche nutzt den lokal gesicherten Prüfpfad; Freigaben werden ausschließlich serverseitig kontrolliert.</p>
    </div>
  </main>
}
