import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtemp, cp, rm, appendFile, readFile, writeFile } from 'node:fs/promises'
import { spawnSync } from 'node:child_process'
import { fileURLToPath } from 'node:url'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

const worker=fileURLToPath(new URL('../worker/petraplan/',import.meta.url))
const run=(dir)=>spawnSync('python3',[join(worker,'materialize-engine.py'),dir,'--verify-only'],{encoding:'utf8'})

test('generated, digest-pinned canonical engine verifies; changed or extra source stops',async()=>{
  const lock=JSON.parse(await readFile(join(worker,'engine-lock.json'),'utf8'))
  assert.match(lock.commit,/^[a-f0-9]{40}$/)
  assert.equal(lock.repository,'schieskejulia-collab/petraplan')
  assert.equal(Object.keys(lock.files).length,10)
  const root=await mkdtemp(join(tmpdir(),'canonical-engine-test-'))
  try{
    const engine=join(root,'engine')
    await cp(join(worker,'engine'),engine,{recursive:true})
    assert.equal(run(engine).status,0)
    await writeFile(join(engine,'injected.py'),'# extra file\n')
    assert.notEqual(run(engine).status,0)
    await rm(join(engine,'injected.py'))
    await appendFile(join(engine,'pruefen.py'),'\n# tampered\n')
    assert.notEqual(run(engine).status,0)
    assert.equal(run(join(worker,'engine')).status,0)
  }finally{await rm(root,{recursive:true,force:true})}
})
