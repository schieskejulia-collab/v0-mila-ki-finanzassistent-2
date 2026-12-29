import { createHash } from 'node:crypto'
const digest = x => createHash('sha256').update(JSON.stringify(x)).digest('hex')
// Explicit, versioned mappings only. No guessed field equivalences.
const mappings = Object.freeze({ sap: 'CustomerID', excel: 'Kundennummer', crm: 'client_id' })
export function understandCustomer(envelope, record) {
  const { envelopeSha256, ...payload } = envelope ?? {}
  if (digest(payload) !== envelopeSha256 || payload.schemaVersion !== 1 || payload.releaseAllowed !== false || payload.requiresApproval !== true || payload.execution !== 'not_executed') throw Error('INVALID_ENVELOPE')
  if (payload.status !== 'READY_FOR_REVIEW') throw Error('SOURCE_BLOCKED')
  const field = Object.hasOwn(mappings,payload.connectorId) ? mappings[payload.connectorId] : null
  if (!field || !record || !Object.hasOwn(record,field)) throw Error('MAPPING_REQUIRED')
  // The trusted adapter must hash this exact JSON record as its source.
  if (digest(record) !== payload.sourceSha256) throw Error('SOURCE_MISMATCH')
  const value = record[field]
  if (typeof value !== 'string' || !value.trim() || value.length > 128 || /[\u0000-\u001f]/.test(value)) throw Error('INVALID_CUSTOMER_ID')
  const provenance = {connectorId:payload.connectorId,sourceField:field,sourceSha256:payload.sourceSha256,envelopeSha256}
  if (Object.hasOwn(record,'sourceArtifact')) {
    const a=record.sourceArtifact
    const formats={sap:'SAP_JSON_SINGLE_ID_V1',excel:'EXCEL_CSV_SINGLE_ID_V1'}
    if (!a || Object.keys(a).length!==3 || !/^[a-f0-9]{64}$/.test(a.sha256??'') || !Number.isSafeInteger(a.bytes) || a.bytes<1 || a.bytes>16384 || a.format!==formats[payload.connectorId]) throw Error('SOURCE_ARTIFACT_INVALID')
    provenance.sourceArtifact={sha256:a.sha256,bytes:a.bytes,format:a.format}
  }
  return { schemaVersion:1, mappingVersion:1, scope:{...payload.scope}, revision:payload.revision, fields:{customerId:{value, provenance}}, requiresApproval:true, releaseAllowed:false, execution:'not_executed' }
}
