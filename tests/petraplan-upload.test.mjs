import {test} from 'node:test'
import assert from 'node:assert/strict'
import { makePetraPlanUploadHandler } from '../lib/mila-core/petraplan-upload.mjs'
import { sha256, MAX_INPUT_BYTES } from '../lib/mila-core/petraplan-local-runner.mjs'
const owner='owner-1',clientId='client-1',caseId='case-1',xml=Buffer.from('<?xml version="1.0"?><Invoice/>')
function harness({enabled=true,auth=true,scope=true,schema=true,write=true,put=true,badRev=false}={}){
 const calls=[],rows=[]
 const db={from(table){
  const flags={};let row
  const q={select(){return q},eq(k,v){flags[k]=v;return q},
   async maybeSingle(){calls.push([table,flags]);return {data:scope?(table==='clients'?{id:clientId,user_id:owner}:{id:caseId,user_id:owner,client_id:clientId}):null,error:null}},
   async limit(){calls.push(['schema',flags]);return {error:schema?null:{}}},
   insert(r){row=r;rows.push(r);return q},
   async single(){return write?{data:{...row,id:'doc-1',assignment_revision:badRev?null:'1'},error:null}:{error:{message:'private error'}}}
  };return q
 }}
 const handler=makePetraPlanUploadHandler({enabled:()=>enabled,authenticate:async()=>{calls.push(['auth']);return {client:db,user:auth?{id:owner}:null,error:auth?null:true}},
  putOriginal:async(path,bytes,type)=>{calls.push(['storage',path,bytes,type]);return put}})
 const ask=(body=xml,headers={})=>handler(new Request('http://127.0.0.1/upload',{method:'POST',body,headers:{'x-mila-client-id':clientId,'x-mila-case-id':caseId,'x-mila-file-name':'rechnung.xml','content-type':'application/xml',...headers}}))
 return {calls,rows,ask}
}
test('upload disabled and unauthorized never access storage',async()=>{
 for(const h of [harness({enabled:false}),harness({auth:false})]){const r=await h.ask();assert.ok([401,503].includes(r.status));assert.equal(h.rows.length,0);assert.ok(!h.calls.some(x=>x[0]==='storage'))}
})
test('input scope and revision schema checked before storage',async()=>{
 for(const h of [harness({scope:false}),harness({schema:false})]){assert.ok([404,503].includes((await h.ask()).status));assert.ok(!h.calls.some(x=>x[0]==='storage'))}
})
test('valid XML stores exact bytes under server-owned unique key and adds an unreviewed scoped row',async()=>{
 const h=harness(),r=await h.ask(),j=await r.json();assert.equal(r.status,201);assert.equal(j.reviewed,false);assert.equal(j.releaseAllowed,false);assert.equal(j.inputSha256,sha256(xml));assert.equal(j.documentId,'doc-1')
 const s=h.calls.find(x=>x[0]==='storage');assert.match(s[1],/^owner-1\/client-1\/[0-9a-f-]{36}-rechnung\.xml$/);assert.deepEqual(s[2],xml);assert.equal(s[3],'application/xml')
 assert.equal(h.rows[0].user_id,owner);assert.equal(h.rows[0].case_id,caseId);assert.equal(h.rows[0].file_url,s[1]);assert.ok(!('assignment_revision' in h.rows[0]))
})
test('invalid path, mismatched type, deceptive body and oversized length rejected without writes',async()=>{
 for (const [body,headers,status] of [[xml,{'x-mila-file-name':'..%2Finvoice.xml'},400],[xml,{'content-type':'text/html'},415],[Buffer.from('%PDF-1.7'),{},415],[xml,{'content-length':String(MAX_INPUT_BYTES+1)},413]]){
  const h=harness();assert.equal((await h.ask(body,headers)).status,status);assert.ok(!h.calls.some(x=>x[0]==='storage'))
 }
})
test('stream size enforced without trusting length',async()=>{
 const h=harness();assert.equal((await h.ask(Buffer.alloc(MAX_INPUT_BYTES+1,60))).status,413);assert.ok(!h.calls.some(x=>x[0]==='storage'))
})
test('uncertain storage/insert/assignment acknowledgement is never success or automatic retry',async()=>{
 for(const h of [harness({put:false}),harness({write:false}),harness({badRev:true})]){
  const r=await h.ask(),j=await r.json();assert.equal(r.status,503);assert.equal(j.code,'UPLOAD_STATUS_UNKNOWN');assert.equal(j.releaseAllowed,false);assert.equal(h.calls.filter(c=>c[0]==='storage').length,1)
 }
})
