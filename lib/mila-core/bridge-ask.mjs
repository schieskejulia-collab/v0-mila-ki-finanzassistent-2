import {createHash,randomUUID} from 'node:crypto'
import {createBridgeAudit} from './bridge-audit.mjs'
import {reconcileCustomers} from './bridge-reconcile.mjs'
const digest=x=>createHash('sha256').update(JSON.stringify(x)).digest('hex')
// Server-owned in-memory prototype. Never accept caller-supplied decision records.
export function createBridgeAsk({authorize,authorizeReviewer,audit=createBridgeAudit(),loadSources}={}) {
 if(typeof authorize!=='function'||typeof authorizeReviewer!=='function') throw Error('AUTHORIZERS_REQUIRED')
 if(typeof audit?.append!=='function'||typeof audit?.snapshot!=='function')throw Error('AUDIT_REQUIRED')
 if(loadSources!==undefined&&typeof loadSources!=='function')throw Error('SOURCE_LOADER_INVALID')
 const reconcile=async(sources,scope)=>reconcileCustomers(loadSources?await loadSources(scope):sources,{authorize})
 const pending=new Map()
 const decisions=new Map()
 const persistent=typeof audit.getState==='function'
 const get=(id,phase)=>persistent?audit.getState(id,phase):(phase==='pending'?pending:decisions).get(id)
 async function request(sources){
  const r=await reconcile(sources,sources)
  if(loadSources&&(await reconcile(sources,sources)).reconciliationSha256!==r.reconciliationSha256)throw Error('SOURCE_CHANGED_DURING_REQUEST')
  const q={id:randomUUID(),...(loadSources?{sourceMode:'server-reloaded-v1'}:{}),scope:r.scope,revision:r.revision,reconciliationSha256:r.reconciliationSha256,status:r.status,observations:r.observations,question:r.status==='CONFLICT'?'Welche Beobachtung soll weiter geprüft werden?':'Soll die mögliche Übereinstimmung weiter geprüft werden?',releaseAllowed:false}
  audit.append('QUESTION_CREATED',q);if(!persistent)pending.set(q.id,structuredClone(q));return structuredClone(q)
 }
 async function decide(id,sources,{reviewerId,choice,reason,connectorId}={}){
  const q=get(id,'pending');if(!q)throw Error('QUESTION_UNKNOWN_OR_CONSUMED')
  if(typeof reviewerId!=='string'||!reviewerId.trim()||typeof reason!=='string'||!reason.trim()||reason.length>2000||!['continue_review','reject'].includes(choice))throw Error('INVALID_DECISION')
  if(choice==='continue_review'&&!q.observations.some(o=>o.provenance.connectorId===connectorId))throw Error('UNKNOWN_OBSERVATION')
  const r=await reconcile(sources,q.scope)
  if(r.reconciliationSha256!==q.reconciliationSha256)throw Error('STALE_QUESTION')
  if(await authorizeReviewer({reviewerId,scope:structuredClone(q.scope),revision:q.revision})!==true)throw Error('REVIEWER_DENIED')
  const latest=await reconcile(sources,q.scope)
  if(latest.reconciliationSha256!==q.reconciliationSha256)throw Error('STALE_QUESTION')
  if(!get(id,'pending'))throw Error('QUESTION_UNKNOWN_OR_CONSUMED')
  const result={questionId:id,scope:q.scope,revision:q.revision,reconciliationSha256:q.reconciliationSha256,reviewerId,choice,reason,connectorId:choice==='continue_review'?connectorId:null,...(loadSources?{question:structuredClone(q)}:{}),identityVerified:false,releaseAllowed:false,execution:'not_executed'}
  const decision={...result,decisionSha256:digest(result)}
  audit.append('DECISION_RECORDED',decision);if(!persistent){pending.delete(id);decisions.set(id,structuredClone(decision))};return structuredClone(decision)
 }
 async function act(id,sources){
  const d=get(id,'decided');if(!d)throw Error('DECISION_UNKNOWN_OR_CONSUMED')
  if(d.choice!=='continue_review')throw Error('DECISION_REJECTED')
  const r=await reconcile(sources,d.scope)
  if(r.reconciliationSha256!==d.reconciliationSha256)throw Error('STALE_DECISION')
  if(await authorizeReviewer({reviewerId:d.reviewerId,scope:structuredClone(d.scope),revision:d.revision})!==true)throw Error('REVIEWER_DENIED')
  const latest=await reconcile(sources,d.scope)
  if(latest.reconciliationSha256!==d.reconciliationSha256)throw Error('STALE_DECISION')
  if(!get(id,'decided'))throw Error('DECISION_UNKNOWN_OR_CONSUMED')
  const task={id:randomUUID(),type:'INTERNAL_REVIEW',scope:d.scope,revision:d.revision,decisionSha256:d.decisionSha256,connectorId:d.connectorId,...(loadSources?{reviewDecision:structuredClone(d)}:{}),identityVerified:false,releaseAllowed:false,execution:'not_executed'}
  const result={...structuredClone(task),taskSha256:digest(task)}
  audit.append('INTERNAL_REVIEW_CREATED',{...result,questionId:id});if(!persistent)decisions.delete(id);return result
 }
 return {request,decide,act,auditSnapshot:()=>audit.snapshot()}
}
