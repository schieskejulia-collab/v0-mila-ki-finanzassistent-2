import test from 'node:test'
import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import { checkIsolationEvidence } from '../worker/petraplan/isolation.mjs'
const state={
  uid:1000,status:'CapEff:\t0000000000000000\nCapBnd:\t0000000000000000\nNoNewPrivs:\t1\nSeccomp:\t2\n',
  interfaces:{lo:[{internal:true}]},mounts:'40 30 0:27 / / ro,relatime - overlay overlay rw\n',
  memory:'2147483648',swap:'0',pids:'128',cpu:'200000 100000',shmType:0x01021994,
  swaps:'Filename\tType\tSize\tUsed\tPriority\n',
}
test('only all required isolation evidence permits parsing',()=>{
  assert.equal(Object.keys(checkIsolationEvidence(state)).length,11)
  for(const patch of [{uid:0},{status:state.status.replace('Seccomp:\t2','Seccomp:\t0')},
    {status:state.status.replace('CapEff:\t0000000000000000','CapEff:\t0000000000000001')},
    {status:state.status.replace('NoNewPrivs:\t1','NoNewPrivs:\t0')},
    {interfaces:{eth0:[{internal:false}]}},{mounts:state.mounts.replace('ro,relatime','rw,relatime')},
    {memory:'max'},{memory:'4294967296'},{swap:'1'},{pids:'129'},{cpu:'max 100000'},{cpu:'300000 100000'},
    {shmType:0},{swaps:state.swaps+'/swapfile file 1024 0 -2\n'}]) {
    assert.throws(()=>checkIsolationEvidence({...state,...patch}),/WORKER_ISOLATION_REQUIRED/)
  }
})
test('launcher requires no networking, read-only, no extra privileges and resource limits',async()=>{
  const shell=await readFile(new URL('../worker/petraplan/run-isolated.sh',import.meta.url),'utf8')
  for(const flag of ['--network none','--read-only','--cap-drop ALL','--security-opt=no-new-privileges=true','--memory 2g','--memory-swap 2g','--cpus 2','--pids-limit 128','--user 1000:1000','--shm-size 256m','timeout --signal=KILL']) assert.ok(shell.includes(flag))
  for(const forbidden of ['--privileged','--network host','--mount','--publish','docker.sock']) assert.ok(!shell.includes(forbidden))
})
test('exact official SHA pins and rule-file count preserved',async()=>{
  const m=JSON.parse(await readFile(new URL('../worker/petraplan/engine/tests/invoice-resources.json',import.meta.url),'utf8'))
  assert.equal(m.validator.sha256,'799e64befca97d4080e03608c80b85dd5a5ecc5f4ae4f35d1116ec2855b9a7c9')
  assert.equal(m.configuration.sha256,'2530cd107c414511c5d0462ec10f886910395abfca820db82e83d70bf01221a8')
  assert.equal(m.configuration.files.length,97)
  assert.ok(m.configuration.files.every(x=>/^[a-f0-9]{64}$/.test(x.sha256)))
})

test('archived PDF/A resources pinned to exact release and installed JAR',async()=>{
  const s=await readFile(new URL('../worker/petraplan/install-verapdf.py',import.meta.url),'utf8')
  for(const pin of ['d1693a5f0bf0997180f6d97e8a5568b0cf39e27eee338d439c8adb58435c1e89','442bf0d7f53f9ce30caa7b4d350ca9b0d86084b8cafe60ed4e6d67778a597c22','13DD102B4DD69354D12DE5A83184863278B17FE7'])assert.ok(s.includes(pin))
  assert.ok(s.includes('VALIDSIG')&&s.includes('installer hash mismatch')&&s.includes('installed JAR hash mismatch'))
})
test('all preserved fictional PDF cases are hash-bound',async()=>{
  const {sha256}=await import('../lib/petraplan/petraplan-local-runner.mjs')
  const manifest=JSON.parse(await readFile(new URL('../worker/petraplan/fixtures/sha256.json',import.meta.url),'utf8'))
  assert.equal(Object.keys(manifest).length,10)
  for(const [name,hash] of Object.entries(manifest)){
    const bytes=await readFile(new URL('../worker/petraplan/fixtures/'+name,import.meta.url))
    assert.equal(sha256(bytes),hash)
    assert.equal(bytes.subarray(0,5).toString(),'%PDF-')
  }
})
