import { randomUUID } from 'node:crypto'
import { MAX_INPUT_BYTES, sha256 } from './petraplan-local-runner.mjs'
const id=v=>typeof v==='string'&&/^[A-Za-z0-9_-]{1,128}$/.test(v)
const rev=v=>typeof v==='string'&&/^[1-9][0-9]{0,18}$/.test(v)
const reply=(status,data)=>Response.json({...data,releaseAllowed:false,handoffReady:false,execution:'not_executed'},{status,headers:{'Cache-Control':'no-store, max-age=0'}})
const fail=(status,code)=>reply(status,{success:false,code})
async function ownedCase(client,actor,clientId,caseId){
 const owner=await client.from('clients').select('id,user_id').eq('id',clientId).eq('user_id',actor).maybeSingle()
 if(owner.error||owner.data?.id!==clientId||owner.data?.user_id!==actor)return false
 const c=await client.from('mila_intake_cases').select('id,user_id,client_id').eq('id',caseId).eq('user_id',actor).eq('client_id',clientId).maybeSingle()
 return !c.error&&c.data?.id===caseId&&c.data?.user_id===actor&&c.data?.client_id===clientId
}
async function bounded(req){
 const reader=req.body?.getReader()
 if(!reader)throw new Error('INVALID_FILE')
 let count=0;const chunks=[]
 try {
  for(;;){
   const {done,value}=await reader.read()
   if(done)break
   count+=value.byteLength
   if(count>MAX_INPUT_BYTES){await reader.cancel();throw new Error('INVALID_FILE_SIZE')}
   chunks.push(Buffer.from(value))
  }
 }finally{reader.releaseLock()}
 if(!count)throw new Error('INVALID_FILE')
 return Buffer.concat(chunks)
}
// This endpoint is intake only. A successful upload is never a proof, approval
// or origin claim. Untrusted XML is stored as bytes, not parsed in the web process.
export function makePetraPlanUploadHandler({enabled,authenticate,putOriginal}){
 let busy=false
 return async function POST(req){
  if(!enabled())return fail(503,'LOCAL_REVIEW_DISABLED')
  if(busy)return fail(409,'UPLOAD_BUSY')
  busy=true
  try{
   const {user,client,error}=await authenticate(req)
   if(error||!id(user?.id)||!client)return fail(401,'AUTH_REQUIRED')
   const clientId=req.headers.get('x-mila-client-id'),caseId=req.headers.get('x-mila-case-id')
   if(!id(clientId)||!id(caseId))return fail(400,'INVALID_SCOPE')
   let rawName
   try{rawName=decodeURIComponent(req.headers.get('x-mila-file-name')||'')}catch{return fail(400,'INVALID_FILE_NAME')}
   if(rawName.length<5||rawName.length>240||/[\\/\x00-\x1f\x7f]/.test(rawName))return fail(400,'INVALID_FILE_NAME')
   const suffix=rawName.match(/\.(pdf|xml)$/i)?.[1]?.toLowerCase()
   const type=(req.headers.get('content-type')||'').trim().toLowerCase()
   if(!suffix||!((suffix==='pdf'&&type==='application/pdf')||(suffix==='xml'&&type==='application/xml')))return fail(415,'UNSUPPORTED_FILE_TYPE')
   const rawLength=req.headers.get('content-length')
   if(rawLength!==null&&(!/^\d+$/.test(rawLength)||Number(rawLength)<1||Number(rawLength)>MAX_INPUT_BYTES))return fail(413,'INVALID_FILE_SIZE')
   if(!await ownedCase(client,user.id,clientId,caseId))return fail(404,'DOCUMENT_NOT_IN_SCOPE')
   // Verify the live schema admits the version field before storing anything.
   const schema=await client.from('documents').select('assignment_revision').eq('user_id',user.id).eq('client_id',clientId).limit(1)
   if(schema.error)return fail(503,'ASSIGNMENT_REVISION_REQUIRED')
   let bytes
   try{bytes=await bounded(req)}catch(e){return fail(e?.message==='INVALID_FILE_SIZE'?413:400,e?.message==='INVALID_FILE_SIZE'?'INVALID_FILE_SIZE':'INVALID_FILE')}
   if(suffix==='pdf'&&bytes.subarray(0,5).toString()!=='%PDF-')return fail(415,'FILE_KIND_MISMATCH')
   if(suffix==='xml'){
    // Cheap byte-level gate for the pilot's UTF-8 XML profile, no DOM/DTD parsing.
    const head=bytes.subarray(0,4096).toString('utf8')
    if(!/^\uFEFF?\s*</u.test(head)&&!/^\s*</u.test(head))return fail(415,'FILE_KIND_MISMATCH')
    if(bytes.includes(0))return fail(415,'FILE_KIND_MISMATCH')
   }
   if(!await ownedCase(client,user.id,clientId,caseId))return fail(409,'SCOPE_CHANGED')
   const base=rawName.slice(0,-4).replace(/[^a-zA-Z0-9._-]+/g,'-').replace(/^[.-]+/,'').slice(0,100)||'rechnung'
   const filename=base+'.'+suffix
   const path=user.id+'/'+clientId+'/'+randomUUID()+'-'+filename
   const hash=sha256(bytes)
   // No upsert, no client-provided path, and no secret in the client response.
   try{if(!await putOriginal(path,bytes,type))return fail(503,'UPLOAD_STATUS_UNKNOWN')}catch{return fail(503,'UPLOAD_STATUS_UNKNOWN')}
   // Storage and row insertion are not one transaction. If an acknowledgement is
   // lost, preserve rather than delete bytes which may be referenced by a row.
   if(!await ownedCase(client,user.id,clientId,caseId))return fail(409,'UPLOAD_STATUS_UNKNOWN')
   const now=new Date(),keepUntil=new Date(now)
   keepUntil.setFullYear(keepUntil.getFullYear()+1) // same existing portal intake default, not an archive promise
   const result=await client.from('documents').insert({
    user_id:user.id,client_id:clientId,case_id:caseId,title:base,partner:'',type:'beleg',status:'neu',
    file_name:filename,file_url:path,note:'Über den lokalen E-Rechnungs-Pilot aufgenommen; ungeprüft.',
    keep_until:keepUntil.toISOString().slice(0,10),created_at:now.toISOString(),
   }).select('id,user_id,client_id,case_id,file_name,file_url,assignment_revision').single()
   const doc=result.data
   if(result.error||!id(doc?.id)||doc.user_id!==user.id||doc.client_id!==clientId||doc.case_id!==caseId||doc.file_name!==filename||doc.file_url!==path||!rev(doc.assignment_revision))return fail(503,'UPLOAD_STATUS_UNKNOWN')
   return reply(201,{success:true,clientId,caseId,documentId:doc.id,inputSha256:hash,assignmentRevision:doc.assignment_revision,reviewed:false})
  }catch{return fail(503,'UPLOAD_STATUS_UNKNOWN')}
  finally{busy=false}
 }
}
