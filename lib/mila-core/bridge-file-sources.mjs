import { constants } from 'node:fs'
import { open, realpath, lstat } from 'node:fs/promises'
import { isAbsolute, join, resolve } from 'node:path'
import { createHash } from 'node:crypto'
import { createBridgeConnectorRegistry } from './bridge-connect.mjs'

const MAX_BYTES = 16 * 1024
const SCOPE_KEYS = ['actorId','clientId','caseId','documentId']
const validId = v => typeof v === 'string' && /^[A-Za-z0-9_-]{1,128}$/.test(v)
const validCustomerId = /^[A-Za-z0-9][A-Za-z0-9_.-]{0,127}$/
const digest = x => createHash('sha256').update(x).digest('hex')
const connectors = { sap: 'sap.json', excel: 'excel.csv' }

export function exactBridgeScope(value) {
  if (!value || !SCOPE_KEYS.every(k => validId(value[k]))) throw Error('INVALID_SCOPE')
  return Object.freeze(Object.fromEntries(SCOPE_KEYS.map(k => [k,value[k]])))
}

export function sameBridgeScope(a,b) { return SCOPE_KEYS.every(k => a?.[k] === b?.[k]) }

const privateDir = async dir => {
  const stat = await lstat(dir)
  if (!stat.isDirectory() || stat.isSymbolicLink() || stat.uid !== process.getuid() || (stat.mode & 0o077) !== 0 || await realpath(dir) !== dir) throw Error('SOURCE_DIRECTORY_UNSAFE')
}

const privateFile = stat => stat.isFile() && stat.uid === BigInt(process.getuid()) && (stat.mode & 0o077n) === 0n && stat.nlink === 1n
const unchanged = (a,b) => ['dev','ino','size','mtimeNs','ctimeNs','uid','mode','nlink'].every(k => a[k] === b[k])

// Fixed, intentionally narrow export profile: one explicit textual customer ID.
// No spreadsheet execution, type guessing, duplicate JSON members, or multiline cells.
export function parseCustomerExport(connectorId, raw) {
  if(!Buffer.isBuffer(raw)||raw.length<1||raw.length>MAX_BYTES)throw Error('SOURCE_SIZE_INVALID')
  let text
  try { text = new TextDecoder('utf-8',{fatal:true}).decode(raw) } catch { throw Error('SOURCE_FORMAT_INVALID') }
  let match, customerId, sourceField, format
  if (connectorId === 'sap') {
    match = /^\s*\{\s*"CustomerID"\s*:\s*"([A-Za-z0-9_.-]+)"\s*\}\s*$/.exec(text)
    try{JSON.parse(text)}catch{throw Error('SOURCE_FORMAT_INVALID')}
    customerId = match?.[1]; sourceField = 'CustomerID'; format = 'SAP_JSON_SINGLE_ID_V1'
  } else if (connectorId === 'excel') {
    match = /^(?:"Kundennummer"|Kundennummer)\r?\n(?:"([A-Za-z0-9_.-]+)"|([A-Za-z0-9_.-]+))(?:\r?\n)?$/.exec(text)
    customerId = match?.[1] ?? match?.[2]; sourceField = 'Kundennummer'; format = 'EXCEL_CSV_SINGLE_ID_V1'
  } else throw Error('UNKNOWN_CONNECTOR')
  if (!match || match[0]!==text || !customerId || !validCustomerId.test(customerId)) throw Error('SOURCE_FORMAT_INVALID')
  return { [sourceField]: customerId, sourceArtifact: {sha256: digest(raw), bytes: raw.length, format} }
}

// Read-only imports in a trusted, owner-only directory; not a sandbox against
// same-UID attackers. Scope identifiers never resolve arbitrary caller paths.
export async function readCustomerExport(root,scope,connectorId) {
  const exact = exactBridgeScope(scope)
  if (typeof root !== 'string' || !isAbsolute(root) || resolve(root) !== root || !Object.hasOwn(connectors,connectorId)) throw Error('SOURCE_CONFIG_INVALID')
  let handle
  try {
    let dir = root
    await privateDir(dir)
    for (const key of SCOPE_KEYS) {
      dir = join(dir,exact[key])
      await privateDir(dir)
    }
    const filename = join(dir, connectors[connectorId])
    handle = await open(filename,constants.O_RDONLY|constants.O_NOFOLLOW|constants.O_NONBLOCK)
    const before = await handle.stat({bigint:true})
    if (!privateFile(before)) throw Error('SOURCE_FILE_UNSAFE')
    if (before.size < 1n || before.size > BigInt(MAX_BYTES)) throw Error('SOURCE_SIZE_INVALID')
    const buf = Buffer.alloc(MAX_BYTES+1)
    let offset = 0
    while (offset < buf.length) {
      const {bytesRead} = await handle.read(buf,offset,buf.length-offset,offset)
      if (!bytesRead) break
      offset += bytesRead
    }
    const after = await handle.stat({bigint:true})
    const pathAfter = await lstat(filename,{bigint:true})
    if (!privateFile(after) || !unchanged(before,after) || !unchanged(after,pathAfter) || await realpath(filename) !== filename || BigInt(offset) !== before.size) throw Error('SOURCE_CHANGED_DURING_READ')
    if (offset > MAX_BYTES) throw Error('SOURCE_SIZE_INVALID')
    return parseCustomerExport(connectorId,buf.subarray(0,offset))
  } catch (e) {
    if (typeof e?.message === 'string' && /^SOURCE_[A-Z_]+$/.test(e.message)) throw e
    throw Error('SOURCE_UNAVAILABLE')
  } finally { if(handle) await handle.close() }
}

// No record/envelope supplied by the UI. Each call reads both current files
// under registry authorization pre/post checks and binds the raw-byte digests.
export async function loadCustomerFileSources({root,scope,authorize}) {
  const registry = createBridgeConnectorRegistry({authorize})
  const records = new Map()
  for (const connectorId of Object.keys(connectors)) registry.register({
    id:connectorId,mode:'read-only',async read(exact) {
      const record = await readCustomerExport(root,exact,connectorId)
      records.set(connectorId,record)
      return {scope:exact,sourceSha256:digest(JSON.stringify(record)),status:'READY_FOR_REVIEW',blockerCodes:[],requiresApproval:true,releaseAllowed:false}
    }
  })
  const results = []
  for (const connectorId of Object.keys(connectors)) {
    const envelope = await registry.connect(connectorId,scope)
    results.push({envelope,record:records.get(connectorId)})
  }
  return results
}
