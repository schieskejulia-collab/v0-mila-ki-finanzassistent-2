import {test} from 'node:test'
import assert from 'node:assert/strict'
import {readFile} from 'node:fs/promises'
import {sha256} from '../lib/petraplan/petraplan-local-runner.mjs'
import {remoteConfig,inspectRemoteInvoice} from '../lib/petraplan/remote-worker-client.mjs'
import {requestProof,MAX_REMOTE_BYTES,sign} from '../lib/petraplan/remote-protocol.mjs'
import {makeWorkerGateway} from '../worker/petraplan/host/gateway.mjs'
import {argsFor} from '../worker/petraplan/host/isolated-launch.mjs'
const key='a'.repeat(64),ts=Date.now(),now=()=>ts,bytes=Buffer.from('<Invoice/>'),H='b'.repeat(64),host='https://worker.example.invalid/v1/check'
const env={MILA_PETRAPLAN_REMOTE_ENABLED:'1',NODE_ENV:'production',CONTEXT:'production',NETLIFY:'true',MILA_PETRAPLAN_WORKER_KEY:key,MILA_PETRAPLAN_PILOT_UID:'00000000-0000-0000-0000-000000000001',MILA_PETRAPLAN_WORKER_URL:host,MILA_PETRAPLAN_UI_ORIGIN:'https://mila.example.invalid'}
const isolation=Object.fromEntries(['nonRoot','noCapabilities','noNewPrivileges','seccomp','noExternalInterfaces','readOnlyRoot','ramWorkspace','noSwap','boundedMemory','boundedPids','boundedCPU'].map(k=>[k,true]))
const result=(b,patch={})=>({success:true,releaseAllowed:false,isolation,data:{status:'READY_FOR_REVIEW',releaseAllowed:false,requiresApproval:true,inputSha256:sha256(b),blockerCodes:[],technicalAccepted:true,resourceVerification:true,reportSha256:H,kositReportSha256:H,privateField:'must-not-return',...patch}})
function setup(inspect=result){let calls=0;const gateway=makeWorkerGateway({key,now,inspect:async b=>{calls++;return inspect(b)}});return {gateway,get calls(){return calls},fetcher:(u,o)=>gateway(new Request(u,o))}}
function req(p=requestProof(key,bytes,ts),body=bytes,headers={}){return new Request(host,{method:'POST',body,headers:{'content-type':'application/octet-stream','content-length':String(body.length),'x-mila-timestamp':p.ts,'x-mila-nonce':p.nonce,'x-mila-input-sha256':p.hash,'x-mila-signature':p.signature,...headers}})}
test('remote activation is opt-in, production-only, single-pilot and exact HTTPS config',()=>{
 assert.ok(remoteConfig(env));for(const patch of [{MILA_PETRAPLAN_REMOTE_ENABLED:'0'},{CONTEXT:'deploy-preview'},{NODE_ENV:'development'},{NETLIFY:'false'},{MILA_PETRAPLAN_PILOT_UID:''},{MILA_PETRAPLAN_WORKER_KEY:'invalid'},{MILA_PETRAPLAN_WORKER_URL:'http://worker.example.invalid/v1/check'},{MILA_PETRAPLAN_WORKER_URL:host+'?a=1'},{MILA_PETRAPLAN_WORKER_URL:'https://mila.example.invalid/v1/check'},{MILA_PETRAPLAN_UI_ORIGIN:'https://mila.example.invalid/foo'}])assert.equal(remoteConfig({...env,...patch}),null)
})
test('authenticated transport round trip is hash-bound, sanitized, no release',async()=>{
 const s=setup();const d=await inspectRemoteInvoice(bytes,remoteConfig(env),{fetcher:s.fetcher,now});assert.equal(s.calls,1);assert.equal(d.status,'READY_FOR_REVIEW');assert.equal(d.inputSha256,sha256(bytes));assert.equal(d.releaseAllowed,false);assert.equal(d.requiresApproval,true);assert.ok(!('privateField' in d))
})
test('signature, expiry, replay, changed bytes and size rejected before worker',async()=>{
 const s=setup();const p=requestProof(key,bytes,ts)
 for(const [request,status] of [[req(p,bytes,{'x-mila-signature':H}),401],[req(requestProof(key,bytes,ts-31_000)),401],[req(p,Buffer.from('<Other/>')),409],[req(p),409],[req(requestProof(key,bytes,ts),bytes,{'content-length':String(MAX_REMOTE_BYTES+1)}),413]])assert.equal((await s.gateway(request)).status,status)
 assert.equal(s.calls,0);const good=requestProof(key,bytes,ts);assert.equal((await s.gateway(req(good))).status,200);assert.equal((await s.gateway(req(good))).status,409);assert.equal(s.calls,1)
})
test('worker cannot return a release, mismatched document, missing isolation or fake accepted evidence',async()=>{
 for(const mutate of [b=>({...result(b),isolation:{}}),b=>result(b,{releaseAllowed:true}),b=>result(b,{inputSha256:H}),b=>result(b,{pdfaAccepted:true}),b=>result(b,{kositReportSha256:null})]){
  const s=setup(mutate);await assert.rejects(inspectRemoteInvoice(bytes,remoteConfig(env),{fetcher:s.fetcher,now}),/REMOTE_WORKER_UNAVAILABLE/)
 }
})
test('response tampering and missing signature rejected',async()=>{
 const s=setup();for(const variant of ['modified','missing'])await assert.rejects(inspectRemoteInvoice(bytes,remoteConfig(env),{now,fetcher:async(u,o)=>{
  const r=await s.fetcher(u,o);const payload=await r.text();const h=new Headers(r.headers);if(variant==='missing')h.delete('x-mila-response-signature');return new Response(variant==='modified'?payload+' ':payload,{status:200,headers:h})
 }}),/REMOTE_WORKER_UNAVAILABLE/)
})
test('one request at a time; no insecure host launcher options',async()=>{
 let release;const s=setup(b=>new Promise(r=>{release=()=>r(result(b))}));const pending=s.gateway(req());while(!release)await new Promise(r=>setImmediate(r));assert.equal((await s.gateway(req())).status,429);release();assert.equal((await pending).status,200)
 const args=argsFor('sha256:'+H,'mila-petra-'+'c'.repeat(32));for(const key of ['--network','--read-only','--cap-drop','--memory-swap','--pids-limit','--log-driver','--pull'])assert.ok(args.includes(key));assert.ok(args.includes('none'));assert.ok(!args.includes('--privileged'));assert.throws(()=>argsFor('latest','mila-petra-'+'c'.repeat(32)))
})
test('browser calls remote endpoint only explicitly, server retains user/project boundary',async()=>{
 const page=await readFile(new URL('../app/e-rechnung/page.tsx',import.meta.url),'utf8')
 const ui=await readFile(new URL('../components/finance-document-check.tsx',import.meta.url),'utf8')
 const route=await readFile(new URL('../app/api/mila/petraplan/remote/route.ts',import.meta.url),'utf8')
 assert.match(page,/remoteAvailable=\{!!remoteConfig\(process\.env\)\}/);assert.match(ui,/onClick=\{\(\) => void checkPetraPlan\(\)\}/);assert.match(route,/requireSupabaseUser/);assert.match(route,/auth\.user\?\.id === cfg\.pilot/);assert.doesNotMatch(ui,/MILA_PETRAPLAN_WORKER_KEY/);assert.doesNotMatch(route,/storage\.|supabase-admin/)
})

test('fixture preview must be exact configured HTTPS Netlify origin with matching context; production cannot use previews',()=>{
 const preview='https://deploy-preview-7--gregarious-centaur-08c8e0.netlify.app'
 const fixture={...env,CONTEXT:'deploy-preview',MILA_PETRAPLAN_REMOTE_MODE:'fixture',MILA_PETRAPLAN_UI_ORIGIN:preview}
 assert.equal(remoteConfig(fixture)?.fixtureOnly,true)
 const runtimeOnly={...fixture,CONTEXT:undefined,NETLIFY:undefined,MILA_PETRAPLAN_NETLIFY_CONTEXT:'deploy-preview'}
 assert.equal(remoteConfig(runtimeOnly)?.fixtureOnly,true)
 for(const patch of [{CONTEXT:'production'},{MILA_PETRAPLAN_NETLIFY_CONTEXT:'production'},{MILA_PETRAPLAN_UI_ORIGIN:'https://mila.example.invalid'},{MILA_PETRAPLAN_UI_ORIGIN:preview+':8443'},{MILA_PETRAPLAN_UI_ORIGIN:preview+'.example.invalid'},{NETLIFY:'false'}])assert.equal(remoteConfig({...fixture,...patch}),null)
 assert.equal(remoteConfig({...env,MILA_PETRAPLAN_UI_ORIGIN:preview}),null)
 assert.equal(remoteConfig({...env,CONTEXT:undefined,NETLIFY:undefined}),null)
 assert.equal(remoteConfig({...env,MILA_PETRAPLAN_REMOTE_MODE:'typo'}),null)
})

test('only two exact fixture hashes pass both client and gateway when fixture-only',async()=>{
 const {PILOT_FIXTURES,isPilotFixtureHash}=await import('../lib/petraplan/pilot-fixtures.mjs')
 assert.equal(Object.keys(PILOT_FIXTURES).length,2)
 let fetched=false,called=false
 await assert.rejects(inspectRemoteInvoice(bytes,{...remoteConfig(env),fixtureOnly:true},{fetcher:()=>{fetched=true;throw Error('UNEXPECTED_NETWORK')},now}),/REMOTE_FIXTURE_ONLY/)
 assert.equal(fetched,false)
 const g=makeWorkerGateway({key,now,allowHash:isPilotFixtureHash,inspect:async b=>{called=true;return result(b,{pdfaAccepted:true,hybridMatched:true,pdfaReportSha256:H,manualVisualConfirmationRequired:true})}})
 assert.equal((await g(req())).status,403)
 assert.equal(called,false)
 for(const [name,hash] of Object.entries(PILOT_FIXTURES)){
  const content=await readFile(new URL('../worker/petraplan/fixtures/'+name,import.meta.url))
  assert.equal(sha256(content),hash);assert.equal(isPilotFixtureHash(hash),true)
  const altered=Buffer.from(content);altered[100]^=1
  assert.equal((await g(req(requestProof(key,altered,ts),altered))).status,403)
  const actual=await g(req(requestProof(key,content,ts),content))
  assert.equal(actual.status,200);assert.equal(called,true)
 }
})
test('rootless launcher uses a fixed owned private Unix socket, never fallback',async()=>{
 const {dockerExecutionEnv}=await import('../worker/petraplan/host/isolated-launch.mjs')
 const stat=p=>({isDirectory:()=>p==='/run/user/1001',isSocket:()=>p==='/run/user/1001/docker.sock',uid:1001,mode:0o700})
 const opt={rootless:true,uid:1001,home:'/home/mila',stat}
 assert.equal(dockerExecutionEnv(opt).DOCKER_HOST,'unix:///run/user/1001/docker.sock')
 assert.throws(()=>dockerExecutionEnv({...opt,uid:0}),/ROOTLESS_USER_REQUIRED/)
 assert.throws(()=>dockerExecutionEnv({...opt,stat:p=>({...stat(p),uid:0})}),/ROOTLESS_SOCKET_REQUIRED/)
 assert.throws(()=>dockerExecutionEnv({...opt,stat:p=>({...stat(p),mode:0o755})}),/ROOTLESS_SOCKET_REQUIRED/)
 assert.throws(()=>dockerExecutionEnv({...opt,stat:()=>{throw Error('socket absent')}}),/socket absent/)
})
test('persistent host deployment has a private rootless unit and bounded TLS proxy',async()=>{
 const {execFileSync}=await import('node:child_process')
 const root=new URL('../worker/petraplan/deploy/',import.meta.url)
 const service=await readFile(new URL('mila-petraplan.service',root),'utf8')
 assert.match(service,/Requires=docker.service/);assert.match(service,/MILA_WORKER_ROOTLESS=1/);assert.match(service,/Restart=on-failure/);assert.match(service,/LimitCORE=0/)
 const script=new URL('render-nginx.sh',root)
 const nginx=execFileSync('bash',[script.pathname,'worker.example.invalid'],{encoding:'utf8'})
 assert.match(nginx,/server_name worker.example.invalid;/);assert.doesNotMatch(nginx,/__FQDN__/);assert.match(nginx,/client_max_body_size 4m/);assert.match(nginx,/proxy_request_buffering off/);assert.match(nginx,/access_log off/);assert.match(nginx,/client_body_temp_path \/dev\/shm\//);assert.match(nginx,/proxy_pass http:\/\/127\.0\.0\.1:8787/)
 assert.throws(()=>execFileSync('bash',[script.pathname,'evil.test; include /tmp/x'],{stdio:'ignore'}))
})
