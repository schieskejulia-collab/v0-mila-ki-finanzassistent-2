import {hkdfSync} from 'node:crypto'
export function tenantKey(root,clientId,purpose){
  if(!Buffer.isBuffer(root)||root.length!==32||typeof clientId!=='string'||!/^[A-Za-z0-9_-]{1,128}$/.test(clientId)||!['archive','journal'].includes(purpose))throw Error('TENANT_KEY_INVALID')
  return Buffer.from(hkdfSync('sha256',root,Buffer.from('mila-petraplan-tenant-v1'),Buffer.from(JSON.stringify([purpose,clientId])),32))
}
