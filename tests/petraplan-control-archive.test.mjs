import {test,after} from 'node:test'
import assert from 'node:assert/strict'
import {mkdtemp,rm,readFile,writeFile,unlink,symlink,chmod} from 'node:fs/promises'
import {tmpdir} from 'node:os'
import {join} from 'node:path'
import {randomUUID,randomBytes} from 'node:crypto'
import {fixture,scope,supplierId,setupOrigin,makeSigned,disposePki} from './origin-test-support.mjs'
import {setupControl,setupArchive,businessRefHash} from './control-test-support.mjs'
import {sha256} from '../lib/mila-core/petraplan-local-runner.mjs'
import {makeArchiveStore} from '../lib/mila-core/petraplan-archive.mjs'
import {CONTROL_POLICY} from '../lib/mila-core/petraplan-control.mjs'
after(disposePki)
const original=await fixture('synthetic-cii.xml'), pdf=await fixture('valid-xrechnung.pdf')
const good=await makeSigned(original)
const business=data=>{const evidence=Buffer.from(JSON.stringify({supplier:{id:supplierId},inputSha256:sha256(data)}));return {summary:{status:'MATCHED',evidenceSha256:sha256(evidence),referenceSha256:businessRefHash},evidence}}
async function context(t,opts={}){const p=await mkdtemp(join(tmpdir(),'mila-control-unit-'));t.after(()=>rm(p,{recursive:true,force:true}));const cms=await setupOrigin(p);const control=await setupControl(p,cms,opts);const archive=await setupArchive(p);return {p,cms,control,archive}}
async function check(h,{data=original,sc=scope,b=business(data)}={}){const r=await h.control.createStore().assess({scope:sc,original:data,business:b});assert.equal(r.summary.evidenceSha256,sha256(r.evidence));return r}
function stopped(r,code){assert.equal(r.summary.status,'BLOCKED');assert.deepEqual(r.summary.codes,[code])}
test('unsigned XML, actual twin bytes and two real Ed25519 internal attestations',async t=>{const h=await context(t);await h.cms.refresh({...h.cms.policy,suppliers:[]});await h.control.provision(scope,original);const r=await check(h);assert.equal(r.summary.policy,CONTROL_POLICY);assert.equal(r.summary.status,'MATCHED');assert.equal(r.summary.independentCopySha256,sha256(original))})
test('unsigned entire PDF with exact second original',async t=>{const h=await context(t);await h.control.provision(scope,pdf);assert.equal((await check(h,{data:pdf})).summary.status,'MATCHED')})
test('missing independent receipt',async t=>{const h=await context(t);stopped(await check(h),'ORIGIN_CONTROL_RECEIPT_MISSING')})
test('missing separately retrieved copy',async t=>{const h=await context(t);await h.control.provision(scope,original,{omitCopy:true});stopped(await check(h),'ORIGIN_CONTROL_COPY_MISSING')})
test('different independently obtained bytes',async t=>{const h=await context(t);await h.control.provision(scope,original,{copy:Buffer.concat([original,Buffer.from('\n')])});stopped(await check(h),'ORIGIN_CONTROL_COPY_DIFFERENT')})
test('one attestation is insufficient',async t=>{const h=await context(t);await h.control.provision(scope,original,{rolesOverride:s=>s.slice(0,1)});stopped(await check(h),'ORIGIN_CONTROL_DUAL_APPROVAL_REQUIRED')})
test('same attestation twice is insufficient',async t=>{const h=await context(t);await h.control.provision(scope,original,{rolesOverride:s=>[s[0],s[0]]});stopped(await check(h),'ORIGIN_CONTROL_DUAL_APPROVAL_REQUIRED')})
test('invalid operator signature',async t=>{const h=await context(t);await h.control.provision(scope,original,{alterSignature:true});stopped(await check(h),'ORIGIN_CONTROL_ATTESTATION_INVALID')})
test('receipt scope mismatch despite valid signatures',async t=>{const h=await context(t);await h.control.provision(scope,original,{change:{scope:{...scope,caseId:'foreign-case'}}});stopped(await check(h),'ORIGIN_CONTROL_RECEIPT_INVALID')})
test('different reference hash despite valid signatures',async t=>{const h=await context(t);await h.control.provision(scope,original,{refHash:'f'.repeat(64)});stopped(await check(h),'ORIGIN_CONTROL_RECEIPT_INVALID')})
test('unverified source channel despite valid signatures',async t=>{const h=await context(t);await h.control.provision(scope,original,{change:{channelId:'untrusted-channel'}});stopped(await check(h),'ORIGIN_CONTROL_RECEIPT_INVALID')})
test('expired control policy',async t=>{const h=await context(t,{stale:true});await h.control.provision(scope,original);stopped(await check(h),'ORIGIN_CONTROL_POLICY_STALE')})
test('blocked supplier cannot use alternative',async t=>{const h=await context(t,{blocked:true});await h.control.provision(scope,original);stopped(await check(h),'ORIGIN_CONTROL_SUPPLIER_NOT_AUTHORIZED')})
test('same operator key for both roles rejected',async t=>{const h=await context(t);await h.control.refresh({...h.control.policy,operators:h.control.policy.operators.map((x,i)=>i?{...x,publicKeyPem:h.control.policy.operators[0].publicKeyPem}:x)});await h.control.provision(scope,original);stopped(await check(h),'ORIGIN_CONTROL_POLICY_INVALID')})
test('valid CMS always uses previous signed route, not alternative',async t=>{const h=await context(t);await h.control.provision(scope,original);await h.cms.put(scope,good);const r=await check(h);assert.equal(r.summary.status,'MATCHED');assert.notEqual(r.summary.policy,CONTROL_POLICY)})
test('invalid CMS cannot use otherwise valid alternate control; sticky observed marker across cases after removal',async t=>{const h=await context(t);await h.control.provision(scope,original);await h.cms.put(scope,await makeSigned(original,{signer:'other'}));stopped(await check(h),'ORIGIN_SIGNER_NOT_PINNED');await h.cms.remove(scope);stopped(await check(h),'ORIGIN_CONTROL_CMS_PREVIOUSLY_OBSERVED');const sc={...scope,caseId:'case-2'};await h.control.provision(sc,original);stopped(await check(h,{sc}),'ORIGIN_CONTROL_CMS_PREVIOUSLY_OBSERVED')})
test('corrupted sidecar, no downgrade',async t=>{const h=await context(t);await h.control.provision(scope,original);await h.cms.put(scope,Buffer.from('bad CMS'));stopped(await check(h),'ORIGIN_CMS_PROFILE_UNSUPPORTED')})
test('altered control policy pin blocks',async t=>{const h=await context(t);await h.control.provision(scope,original);await h.control.refresh({...h.control.policy,revision:2},{pin:false});stopped(await check(h),'ORIGIN_CONTROL_POLICY_HASH_MISMATCH')})
const files={'original.bin':original,'report.json':Buffer.from('{"test":true}')}
async function seal(h){return h.archive.store.seal({scope,kind:'proof',archiveId:randomUUID(),files})}
test('AES-256-GCM encrypted archive, exact recovery, no visible original data and random nonce',async t=>{const h=await context(t);const a=await seal(h),b=await seal(h);const raw=await readFile(h.archive.path(scope,a));assert.ok(!raw.includes(original));assert.notEqual(a.cipherSha256,b.cipherSha256);const restored=await h.archive.store.restore({scope,receipt:a});assert.deepEqual(restored['original.bin'],original);assert.deepEqual(restored['report.json'],files['report.json']);await h.archive.store.check({scope,receipt:a,files})})
test('archive cannot be overwritten for same archive id',async t=>{const h=await context(t);const a=await seal(h);await assert.rejects(h.archive.store.seal({scope,kind:'proof',archiveId:a.archiveId,files}),/ARCHIVE_ALREADY_EXISTS/)})
test('archive tamper detected via ciphertext hash',async t=>{const h=await context(t);const a=await seal(h),p=h.archive.path(scope,a),raw=await readFile(p);raw[raw.length-30]^=1;await writeFile(p,raw);await assert.rejects(h.archive.store.restore({scope,receipt:a}),/ARCHIVE_HASH_MISMATCH/)})
test('GCM rejects tamper even if attacker supplies changed ciphertext hash',async t=>{const h=await context(t);const a=await seal(h),p=h.archive.path(scope,a),raw=await readFile(p);raw[raw.length-1]^=1;await writeFile(p,raw);await assert.rejects(h.archive.store.restore({scope,receipt:{...a,cipherSha256:sha256(raw)}}),/ARCHIVE_AUTH_FAILED/)})
test('wrong independent encryption key cannot restore',async t=>{const h=await context(t);const a=await seal(h),wrong=makeArchiveStore({root:h.archive.root,keyHex:randomBytes(32).toString('hex'),keyId:h.archive.keyId});await assert.rejects(wrong.restore({scope,receipt:a}),/ARCHIVE_AUTH_FAILED/)})
test('wrong scope cannot restore',async t=>{const h=await context(t);const a=await seal(h);await assert.rejects(h.archive.store.restore({scope:{...scope,clientId:'other'},receipt:a}),/ARCHIVE_RECEIPT_INVALID/)})
test('missing archive stops restore',async t=>{const h=await context(t);const a=await seal(h);await unlink(h.archive.path(scope,a));await assert.rejects(h.archive.store.restore({scope,receipt:a}),/ARCHIVE_MISSING/)})
test('symlink archive rejected',async t=>{const h=await context(t);const a=await seal(h),p=h.archive.path(scope,a),other=p+'.copy';await writeFile(other,await readFile(p),{mode:0o600});await unlink(p);await symlink(other,p);await assert.rejects(h.archive.store.restore({scope,receipt:a}),/ARCHIVE_FILE_INVALID/)})
test('public-readable archive rejected',async t=>{const h=await context(t);const a=await seal(h);await chmod(h.archive.path(scope,a),0o644);await assert.rejects(h.archive.store.restore({scope,receipt:a}),/ARCHIVE_FILE_INVALID/)})
test('archive refuses changed original independently of cipher integrity',async t=>{const h=await context(t);const a=await seal(h);await assert.rejects(h.archive.store.check({scope,receipt:a,files:{...files,'original.bin':pdf}}),/ARCHIVE_CONTENT_MISMATCH/)})
test('actual private recovery CLI restores exact files only to fresh directory; repeat cannot overwrite',async t=>{
  const {execFileSync}=await import('node:child_process')
  const {fileURLToPath}=await import('node:url')
  const h=await context(t),a=await seal(h),desc=join(h.p,'restore.json'),out=join(h.p,'recovered')
  await writeFile(desc,JSON.stringify({scope,receipt:a}),{mode:0o600})
  const cli=fileURLToPath(new URL('../tools/petraplan-restore-archive.mjs',import.meta.url))
  const env={PATH:process.env.PATH,MILA_PETRAPLAN_ARCHIVE_ROOT:h.archive.root,MILA_PETRAPLAN_ARCHIVE_KEY:h.archive.keyHex,MILA_PETRAPLAN_ARCHIVE_KEY_ID:h.archive.keyId}
  const result=JSON.parse(execFileSync(process.execPath,[cli,'--confirmed-private-restore',desc,out],{env,encoding:'utf8'}))
  assert.equal(result.restored,true)
  assert.deepEqual(await readFile(join(out,'original.bin')),original)
  assert.deepEqual(await readFile(join(out,'report.json')),files['report.json'])
  assert.throws(()=>execFileSync(process.execPath,[cli,'--confirmed-private-restore',desc,out],{env,stdio:'ignore'}))
  assert.deepEqual(await readFile(join(out,'original.bin')),original)
})
