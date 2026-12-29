import {createHash} from 'node:crypto'
const digest=x=>createHash('sha256').update(JSON.stringify(x)).digest('hex')
// Process-local evidence chain; trusted head required to detect truncation.
export function verifyBridgeAudit(entries,head){
 if(!Array.isArray(entries)||typeof head!=='string')return false
 let previous='0'.repeat(64)
 for(const [i,e] of entries.entries()){
  if(!e||typeof e!=='object')return false
  const {sha256,...body}=e
  if(body.sequence!==i+1||body.previous!==previous||digest(body)!==sha256)return false
  previous=sha256
 }
 return previous===head
}
export function createBridgeAudit(){
 const entries=[];let head='0'.repeat(64)
 return {append(type,record){
  const body={sequence:entries.length+1,previous:head,type,questionId:record.questionId??record.id,revision:record.revision,recordSha256:digest(record)}
  const entry={...body,sha256:digest(body)};entries.push(entry);head=entry.sha256
 },snapshot(){return {entries:structuredClone(entries),head}}}
}
