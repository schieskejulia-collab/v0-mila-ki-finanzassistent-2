import test from 'node:test'
import assert from 'node:assert/strict'
import {makeWorkerGateway} from '../worker/petraplan/host/gateway.mjs'
import {argsFor} from '../worker/petraplan/host/isolated-launch.mjs'
import {requestProof} from '../lib/petraplan/remote-protocol.mjs'
import {inspectRemoteInvoice} from '../lib/petraplan/remote-worker-client.mjs'
import {captureRequestProof,inspectSharedCapture,sha256,makeCaptureArtifact} from '../worker/petraplan/engine/scripts/invoice-worker/shared-capture-protocol.mjs'
const key='a'.repeat(64),captureKey='b'.repeat(64),H='c'.repeat(64),image='sha256:'+H
const bytes=Buffer.from('<Invoice/>'),report=Buffer.from('<KoSITSynthetic/>'),hash=sha256(bytes),ts=Date.now(),now=()=>ts,host='https://worker.example.invalid'
const isolation=Object.fromEntries(['nonRoot','noCapabilities','noNewPrivileges','seccomp','noExternalInterfaces','readOnlyRoot','ramWorkspace','noSwap','boundedMemory','boundedPids','boundedCPU'].map(k=>[k,true]))
const data={status:'READY_FOR_REVIEW',releaseAllowed:false,requiresApproval:true,inputSha256:hash,blockerCodes:[],technicalAccepted:true,resourceVerification:true,reportSha256:H,kositReportSha256:sha256(report)}
const summary=()=>({success:true,releaseAllowed:false,isolation,data,artifact:{privateEvidence:'NO_RAW_ON_SUMMARY'}})
const projection={contract:'en16931-invoice-v1',syntax:'UBL',sourceSha256:hash,fields:{},lines:[]}
const technicalEvidence={invoiceSha256:hash,reportSha256:sha256(report),validatorJarSha256:H,scenariosSha256:H,ruleResourcesSha256:H,accepted:true,validatorDecision:'accept',reportContract:{status:'MATCHED'}}
const decision={status:'READY_FOR_REVIEW',releaseAllowed:false,blockers:[]}
const raw=Buffer.from(JSON.stringify({inputSha256:hash,resourceVerification:true,pdfEvidence:null,projection,technicalEvidence,decision,references:[]}))
const artifact=makeCaptureArtifact(bytes,{...data,reportSha256:sha256(raw),evidence:{reportBytes:raw,kositBytes:report,exitCode:0}})
const payload=()=>({success:true,releaseAllowed:false,isolation,artifact})
function make({cap=payload,check=summary,enabled=true,allowHash=()=>true}={}){
 let checks=0,captures=0
 const g=makeWorkerGateway({key,now,inspect:async()=>{checks++;return check()},capture:enabled?{key:captureKey,image,allowHash,inspect:async()=>{captures++;return cap()}}:null})
 return {g,fetcher:(u,o)=>g(new Request(u,o)),counts:()=>[checks,captures]}
}
function req(mode,p=null,body=bytes,override={}){
 const cap=mode==='capture',pfx=cap?'x-petraplan-':'x-mila-'
 p??=cap?captureRequestProof(captureKey,body,ts):requestProof(key,body,ts)
 return new Request(host+(cap?'/v1/capture':'/v1/check'),{method:'POST',body,headers:{
 'content-type':'application/octet-stream','content-length':String(body.length),[pfx+'timestamp']:p.ts,[pfx+'nonce']:p.nonce,[pfx+'input-sha256']:p.hash,[pfx+'signature']:p.signature,...override}})
}
test('same gateway/image, separate credentials: canonical capture preserves full KoSIT, summary cannot leak',async()=>{
 const s=make()
 const checked=await inspectRemoteInvoice(bytes,{endpoint:host+'/v1/check',key},{fetcher:s.fetcher,now})
 const captured=await inspectSharedCapture(bytes,{endpoint:host+'/v1/capture',key:captureKey,image},{fetcher:s.fetcher,now})
 assert.equal(checked.inputSha256,captured.result.sourceSha256);assert.equal(checked.kositReportSha256,captured.result.technicalEvidence.reportSha256)
 assert.equal(checked.status,captured.result.decision.status);assert.deepEqual(captured.report,report)
 assert.ok(!JSON.stringify(checked).includes('NO_RAW_ON_SUMMARY'));assert.deepEqual(s.counts(),[1,1])
 const rawSummary=await s.g(req('summary'));assert.ok(!JSON.stringify(await rawSummary.json()).includes('NO_RAW_ON_SUMMARY'))
})
test('capture disabled, same key, wrong domain, replay, mismatched document, PDF and wrong fixture fail closed',async()=>{
 assert.throws(()=>makeWorkerGateway({key,inspect:summary,capture:{key,image,allowHash:()=>true,inspect:payload}}))
 assert.equal((await make({enabled:false}).g(req('capture'))).status,404)
 const s=make()
 assert.equal((await s.g(req('capture',requestProof(key,bytes,ts)))).status,401)
 assert.equal((await s.g(req('summary',captureRequestProof(captureKey,bytes,ts)))).status,401)
 assert.equal((await s.g(req('capture',captureRequestProof(captureKey,bytes,ts),Buffer.from('<wrong/>')))).status,409)
 assert.equal((await s.g(req('capture',null,Buffer.from('%PDF-1.7')))).status,415)
 assert.equal((await make({allowHash:()=>false}).g(req('capture'))).status,403)
 assert.deepEqual(s.counts(),[0,0])
 const p=captureRequestProof(captureKey,bytes,ts)
 assert.equal((await s.g(req('capture',p))).status,200)
 assert.equal((await s.g(req('capture',p))).status,409)
 assert.deepEqual(s.counts(),[0,1])
})
test('shared admission slot never runs two container requests concurrently',async()=>{
 let release
 const s=make({cap:()=>new Promise(r=>{release=()=>r(payload())})})
 const pending=s.g(req('capture'));while(!release)await new Promise(r=>setImmediate(r))
 assert.equal((await s.g(req('summary'))).status,429);assert.equal((await s.g(req('capture'))).status,429)
 release();assert.equal((await pending).status,200);assert.equal((await s.g(req('summary'))).status,200)
 assert.deepEqual(s.counts(),[1,1])
})
test('capture rejects invalid image or evidence; launcher selects only fixed modes on same immutable image',async()=>{
 const s=make({cap:()=>({...payload(),artifact:{...artifact,report:Buffer.from('other').toString('base64')}})})
 assert.equal((await s.g(req('capture'))).status,503)
 const s2=make({cap:()=>({...payload(),isolation:{}})})
 assert.equal((await s2.g(req('capture'))).status,503)
 const name='mila-petra-'+'d'.repeat(32),summaryArgs=argsFor(image,name),captureArgs=argsFor(image,name,'capture-xml')
 assert.deepEqual(captureArgs,[...summaryArgs,'capture-xml'])
 assert.throws(()=>argsFor(image,name,'--privileged'))
 assert.throws(()=>argsFor('latest',name,'capture-xml'))
})
