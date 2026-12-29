import {createHash} from 'node:crypto'
import {understandCustomer} from './bridge-understand.mjs'
const keys=['actorId','clientId','caseId','documentId']
const same=(a,b)=>keys.every(k=>a?.[k]===b?.[k])
export async function reconcileCustomers(sources,{authorize}={}) {
  if(typeof authorize!=='function') throw Error('AUTHORIZER_REQUIRED')
  if(!Array.isArray(sources)||sources.length<2||sources.length>32) throw Error('SOURCE_COUNT')
  // Recompute normalization from original envelopes and records, not caller-provided mapped values.
  const rows=sources.map(s=>understandCustomer(s.envelope,s.record))
  const {scope,revision}=rows[0]
  if(!rows.every(r=>same(r.scope,scope)&&r.revision===revision)) throw Error('SCOPE_OR_REVISION_MISMATCH')
  const fields=rows.map(r=>r.fields.customerId)
  if(new Set(fields.map(f=>f.provenance.connectorId)).size!==fields.length) throw Error('DUPLICATE_CONNECTOR')
  const check=async()=>{const a=await authorize({...scope});if(!same(a,scope)||a.revision!==revision)throw Error('SCOPE_CHANGED')}
  await check()
  fields.sort((a,b)=>a.provenance.connectorId.localeCompare(b.provenance.connectorId,'en'))
  const match=fields.every(f=>f.value===fields[0].value)
  const payload={schemaVersion:1,scope,revision,field:'customerId',status:match?'MATCH_CANDIDATE':'CONFLICT',identityVerified:false,observations:fields,requiresApproval:true,releaseAllowed:false,execution:'not_executed'}
  await check()
  return {...payload,reconciliationSha256:createHash('sha256').update(JSON.stringify(payload)).digest('hex')}
}
