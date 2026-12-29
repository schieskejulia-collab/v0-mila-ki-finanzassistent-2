import {test,after} from 'node:test'
import assert from 'node:assert/strict'
import {mkdtemp,rm,readFile,writeFile,symlink,chmod} from 'node:fs/promises'
import {tmpdir} from 'node:os'
import {join} from 'node:path'
import {execFileSync} from 'node:child_process'
import {fixture,scope,supplierId,setupOrigin,makeSigned,disposePki,python,guard} from './origin-test-support.mjs'
import {sha256,inspectLocalInvoice} from '../lib/mila-core/petraplan-local-runner.mjs'
import {signatureFileName} from '../lib/mila-core/petraplan-origin.mjs'
after(disposePki)
const original=await fixture('synthetic-cii.xml'), pdf=await fixture('valid-xrechnung.pdf')
const good=await makeSigned(original)
const pdfSig=await makeSigned(pdf)
const business=data=>{const evidence=Buffer.from(JSON.stringify({supplier:{id:supplierId},inputSha256:sha256(data)}));return {summary:{status:'MATCHED',evidenceSha256:sha256(evidence)},evidence}}
async function context(t,opts={}){const p=await mkdtemp(join(tmpdir(),'mila-origin-unit-'));t.after(()=>rm(p,{recursive:true,force:true}));return setupOrigin(p,opts)}
async function check(h,{data=original,sc=scope,b=business(data)}={}){const r=await h.createStore().assess({scope:sc,original:data,business:b});assert.equal(r.summary.evidenceSha256,sha256(r.evidence));return r}
function stopped(r,code){assert.equal(r.summary.status,'BLOCKED');assert.deepEqual(r.summary.codes,[code])}
test('real detached CMS XML; exact byte signature and pinned independent supplier',async t=>{const h=await context(t);await h.put(scope,good);const r=await check(h);assert.equal(r.summary.status,'MATCHED');assert.equal(r.summary.signatureSha256,sha256(good));assert.equal(r.summary.inputSha256,sha256(original));})
test('real detached CMS PDF; exact entire original bytes',async t=>{const h=await context(t);await h.put(scope,pdfSig);assert.equal((await check(h,{data:pdf})).summary.status,'MATCHED')})
test('tampered original with otherwise matching business evidence',async t=>{const h=await context(t);await h.put(scope,good);stopped(await check(h,{data:Buffer.concat([original,Buffer.from('\n')])}),'ORIGIN_CMS_VERIFICATION_FAILED')})
test('signed by different certificate issued by same root',async t=>{const h=await context(t);await h.put(scope,await makeSigned(original,{signer:'other'}));stopped(await check(h),'ORIGIN_SIGNER_NOT_PINNED')})
test('untrusted certificate even if explicitly pinned',async t=>{const h=await context(t,{signer:'stranger'});await h.put(scope,await makeSigned(original,{signer:'stranger'}));stopped(await check(h),'ORIGIN_CMS_VERIFICATION_FAILED')})
test('revoked certificate even if explicitly pinned and signature correct',async t=>{const h=await context(t,{signer:'revoked'});await h.put(scope,await makeSigned(original,{signer:'revoked'}));stopped(await check(h),'ORIGIN_REVOCATION_OR_CHAIN_CHECK_FAILED')})
test('expired certificate even if explicitly pinned',async t=>{const h=await context(t,{signer:'expired'});await h.put(scope,await makeSigned(original,{signer:'expired'}));stopped(await check(h),'ORIGIN_CMS_VERIFICATION_FAILED')})
test('expired CRL blocks otherwise valid signature',async t=>{const h=await context(t,{crl:'expired'});await h.put(scope,good);stopped(await check(h),'ORIGIN_REVOCATION_OR_CHAIN_CHECK_FAILED')})
test('stale trust snapshot blocks',async t=>{const h=await context(t,{stale:true});await h.put(scope,good);stopped(await check(h),'ORIGIN_POLICY_STALE')})
test('locally blocked supplier blocks good signature',async t=>{const h=await context(t,{blocked:true});await h.put(scope,good);stopped(await check(h),'ORIGIN_SUPPLIER_NOT_TRUSTED')})
test('missing signature is not fraud but blocks strict pilot',async t=>{const h=await context(t);stopped(await check(h),'ORIGIN_SIGNATURE_MISSING')})
test('attached CMS is outside detached policy',async t=>{const h=await context(t);await h.put(scope,await makeSigned(original,{attached:true}));stopped(await check(h),'ORIGIN_CMS_PROFILE_UNSUPPORTED')})
test('multi signer CMS outside supported profile',async t=>{const h=await context(t);await h.put(scope,await makeSigned(original,{second:'other'}));stopped(await check(h),'ORIGIN_CMS_PROFILE_UNSUPPORTED')})
test('DER trailing junk rejected',async t=>{const h=await context(t);await h.put(scope,Buffer.concat([good,Buffer.from([0])]));stopped(await check(h),'ORIGIN_CMS_PROFILE_UNSUPPORTED')})
test('CMS SHA384 beyond strict SHA256 policy',async t=>{const h=await context(t);await h.put(scope,await makeSigned(original,{md:'sha384'}));stopped(await check(h),'ORIGIN_CMS_PROFILE_UNSUPPORTED')})
test('trust policy changed without independent hash pin',async t=>{const h=await context(t);await h.put(scope,good);await h.refresh({...h.policy,revision:2},{pin:false});stopped(await check(h),'ORIGIN_POLICY_HASH_MISMATCH')})
test('signature lookup cannot cross case/document scope',async t=>{const h=await context(t);await h.put(scope,good);stopped(await check(h,{sc:{...scope,caseId:'case-other'}}),'ORIGIN_SIGNATURE_MISSING')})
test('trust root bound to actor and client',async t=>{const h=await context(t);await h.put(scope,good);stopped(await check(h,{sc:{...scope,clientId:'other-tenant'}}),'ORIGIN_POLICY_INVALID')})
test('signature cannot override blocked business result',async t=>{const h=await context(t);await h.put(scope,good);const b=business(original);b.summary.status='BLOCKED';stopped(await check(h,{b}),'ORIGIN_BUSINESS_NOT_MATCHED')})
test('symlink sidecar rejected',async t=>{const h=await context(t);const target=join(h.root,'elsewhere');await writeFile(target,good,{mode:0o600});await symlink(target,join(h.root,'signatures',signatureFileName(scope)));stopped(await check(h),'ORIGIN_VERIFICATION_UNAVAILABLE')})
test('public-readable sidecar rejected',async t=>{const h=await context(t);await h.put(scope,good);await chmod(join(h.root,'signatures',signatureFileName(scope)),0o644);stopped(await check(h),'ORIGIN_FILE_INVALID')})
test('actual Linux guard blocks IPv4 IPv6 and UNIX network sockets in descendants and limits file size',()=>{
  const script="import socket,errno,resource,subprocess,sys\nfor family in (socket.AF_INET,socket.AF_INET6,socket.AF_UNIX):\n try: socket.socket(family,socket.SOCK_STREAM);raise AssertionError('socket allowed')\n except OSError as e: assert e.errno==errno.EPERM\nassert resource.getrlimit(resource.RLIMIT_FSIZE)[1] <= 64*1024*1024\nassert subprocess.call([sys.executable,'-c','import socket; socket.socket()'],stderr=subprocess.DEVNULL)!=0\nprint('blocked all tested sockets, inherited filter, size limit')"
  assert.match(execFileSync(python,[guard,python,'-c',script],{encoding:'utf8'}),/inherited filter/)
})
test('production strict worker configuration refuses missing guard',async()=>{
  const r=await inspectLocalInvoice(original,{engineRoot:'/tmp',resources:'/tmp',python,requireWorkerGuard:true});assert.equal(r.blockerCodes[0],'WORKER_GUARD_NOT_CONFIGURED')
})
