// Trusted, server-side adapter. Returns exportable key material; not a non-exportable KMS.
export async function resolveKeyEnvironment(env,provider){
  const mode=env.MILA_PETRAPLAN_KEY_PROVIDER??'local';
  if(mode==='local'){if(provider)throw Error('KEY_PROVIDER_MODE_MISMATCH');return env;}
  if(mode!=='external'||typeof provider?.load!=='function')throw Error('KEY_PROVIDER_UNAVAILABLE');
  let bundle;
  try{bundle=await provider.load();}catch{throw Error('KEY_PROVIDER_UNAVAILABLE');}
  const valid=k=>typeof k==='string'&&/^[a-f0-9]{64}$/.test(k);
  const id=k=>typeof k==='string'&&/^[A-Za-z0-9_-]{1,128}$/.test(k);
  if(!bundle||!valid(bundle.ledgerKey)||!valid(bundle.archiveKey)||!id(bundle.archiveKeyId)||!Array.isArray(bundle.retiredKeys)||bundle.retiredKeys.length>32)throw Error('KEY_PROVIDER_INVALID');
  const keys=[bundle.ledgerKey,bundle.archiveKey],ids=[bundle.archiveKeyId];
  for(const entry of bundle.retiredKeys){if(!valid(entry?.keyHex)||!id(entry?.keyId))throw Error('KEY_PROVIDER_INVALID');keys.push(entry.keyHex);ids.push(entry.keyId);}
  if(new Set(keys).size!==keys.length||new Set(ids).size!==ids.length)throw Error('KEY_PROVIDER_INVALID');
  return {...env,MILA_PETRAPLAN_KEY_PROVIDER:'local',MILA_PETRAPLAN_LEDGER_KEY:bundle.ledgerKey,MILA_PETRAPLAN_ARCHIVE_KEY:bundle.archiveKey,MILA_PETRAPLAN_ARCHIVE_KEY_ID:bundle.archiveKeyId,MILA_PETRAPLAN_ARCHIVE_RETIRED_KEYS:JSON.stringify(bundle.retiredKeys.map(({keyId,keyHex})=>({keyId,keyHex})))};
}
