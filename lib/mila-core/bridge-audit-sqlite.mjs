import {DatabaseSync} from 'node:sqlite'
import {createHash} from 'node:crypto'
import {verifyBridgeAudit} from './bridge-audit.mjs'
import {signBridgeCheckpoint,verifyExactBridgeCheckpoint} from './bridge-checkpoint.mjs'
const stateTypes={QUESTION_CREATED:'pending',DECISION_RECORDED:'decided',INTERNAL_REVIEW_CREATED:'completed',SOURCE_INVALIDATED:'invalidated'}
const digest=x=>createHash('sha256').update(JSON.stringify(x)).digest('hex')
// Local trusted filesystem only. One database per tenant; not an external trust anchor.
export function openBridgeAudit(path,tenantId,security){
 if(security && (!Buffer.isBuffer(security.key)||security.key.length<32||typeof security.anchor?.read!=='function'||typeof security.anchor?.compareAndSet!=='function'))throw Error('ANCHOR_CONFIG_INVALID');
 const key=security?Buffer.from(security.key):null;
 if(typeof tenantId!=='string'||!tenantId.trim()||typeof path!=='string'||!path.trim()||path===':memory:')throw Error('PERSISTENT_SCOPE_REQUIRED')
 const db=new DatabaseSync(path)
 try{
 db.exec('PRAGMA busy_timeout=5000; PRAGMA journal_mode=WAL; PRAGMA synchronous=FULL; CREATE TABLE IF NOT EXISTS meta (id INTEGER PRIMARY KEY CHECK(id=1), tenant TEXT NOT NULL, head TEXT NOT NULL); CREATE TABLE IF NOT EXISTS bridge_state (id TEXT PRIMARY KEY, phase TEXT NOT NULL, record TEXT NOT NULL); CREATE TABLE IF NOT EXISTS evidence (seq INTEGER PRIMARY KEY, entry TEXT NOT NULL);')
 db.prepare('INSERT OR IGNORE INTO meta VALUES (1,?,?)').run(tenantId,'0'.repeat(64))
 function read(){const meta=db.prepare('SELECT * FROM meta WHERE id=1').get();if(meta?.tenant!==tenantId)throw Error('TENANT_MISMATCH');const entries=db.prepare('SELECT entry FROM evidence ORDER BY seq').all().map(r=>JSON.parse(r.entry));if(!verifyBridgeAudit(entries,meta.head))throw Error('AUDIT_INTEGRITY_FAILURE');return {entries,head:meta.head}}
 function verifyStates(snapshot){
  const latest=new Map()
  for(const entry of snapshot.entries)if(Object.hasOwn(stateTypes,entry.type))latest.set(entry.questionId,entry)
  const rows=db.prepare('SELECT * FROM bridge_state').all()
  if(rows.length!==latest.size)throw Error('STATE_INTEGRITY_FAILURE')
  for(const row of rows){
   const entry=latest.get(row.id);let record;try{record=JSON.parse(row.record)}catch{throw Error('STATE_INTEGRITY_FAILURE')}
   if(!entry||row.phase!==stateTypes[entry.type]||record?.scope?.clientId!==tenantId||
      (record.questionId??record.id)!==row.id||record.revision!==entry.revision||digest(record)!==entry.recordSha256)throw Error('STATE_INTEGRITY_FAILURE')
  }
 }
 function checked(){const snapshot=read();if(security&&!verifyExactBridgeCheckpoint(snapshot,security.anchor.read(tenantId),tenantId,key))throw Error('CHECKPOINT_GATE_DENIED');verifyStates(snapshot);return snapshot}
 function transaction(fn){db.exec('BEGIN IMMEDIATE');try{const result=fn();db.exec('COMMIT');return result}catch(e){try{db.exec('ROLLBACK')}catch{};throw e}}
 transaction(checked)
 function append(type,record){
 if(record?.scope?.clientId!==tenantId)throw Error('TENANT_MISMATCH');
 return transaction(()=>{const {entries,head}=checked();const body={sequence:entries.length+1,previous:head,type,questionId:record.questionId??record.id,revision:record.revision,recordSha256:digest(record)};const entry={...body,sha256:digest(body)};
 const transitions={QUESTION_CREATED:[null,'pending'],DECISION_RECORDED:['pending','decided'],INTERNAL_REVIEW_CREATED:['decided','completed']};
 if(type==='SOURCE_INVALIDATED'){
 const id=body.questionId;const before=db.prepare('SELECT phase FROM bridge_state WHERE id=?').get(id)?.phase;
 if(!['pending','decided'].includes(before))throw Error('STATE_UNKNOWN_OR_CONSUMED');
 const prior=entries.filter(e=>e.questionId===id).at(-1);const expected=before==='pending'?'QUESTION_CREATED':'DECISION_RECORDED';
 if(!prior||prior.type!==expected||prior.revision!==record.revision||prior.recordSha256!==record.invalidatedRecordSha256||digest(record.invalidatedRecord)!==record.invalidatedRecordSha256)throw Error('STATE_INTEGRITY_FAILURE');
 const changed=db.prepare('UPDATE bridge_state SET phase=?,record=? WHERE id=? AND phase=?').run('invalidated',JSON.stringify(record),id,before);
 if(changed.changes!==1)throw Error('STATE_UNKNOWN_OR_CONSUMED');
 }
 const transition=transitions[type];if(transition){const [before,after]=transition;const id=body.questionId;if(before===null){db.prepare('INSERT INTO bridge_state VALUES (?,?,?)').run(id,after,JSON.stringify(record))}else{const changed=db.prepare('UPDATE bridge_state SET phase=?,record=? WHERE id=? AND phase=?').run(after,JSON.stringify(record),id,before);if(changed.changes!==1)throw Error('STATE_UNKNOWN_OR_CONSUMED')}}
 db.prepare('INSERT INTO evidence VALUES (?,?)').run(body.sequence,JSON.stringify(entry));db.prepare('UPDATE meta SET head=? WHERE id=1').run(entry.sha256);if(security){const previous=signBridgeCheckpoint({entries,head},tenantId,key);const updated=read();verifyStates(updated);const next=signBridgeCheckpoint(updated,tenantId,key);if(security.anchor.compareAndSet(tenantId,previous,next,entry)!==true)throw Error('ANCHOR_UPDATE_DENIED')}})}
 function getState(id,phase){return transaction(()=>{const {entries}=checked();const row=db.prepare('SELECT * FROM bridge_state WHERE id=?').get(id);if(!row||row.phase!==phase)return undefined;const record=JSON.parse(row.record);const last=entries.filter(e=>e.questionId===id).at(-1);const types={pending:'QUESTION_CREATED',decided:'DECISION_RECORDED',completed:'INTERNAL_REVIEW_CREATED',invalidated:'SOURCE_INVALIDATED'};if(record.scope?.clientId!==tenantId||last?.type!==types[phase]||last.recordSha256!==digest(record))throw Error('STATE_INTEGRITY_FAILURE');return record})}
 return {append,getState,snapshot(){return transaction(checked)},close(){db.close()}}

 }catch(e){db.close();throw e}
}
