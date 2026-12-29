import test from 'node:test'
import assert from 'node:assert/strict'
import {lstat,statfs,rm,readdir} from 'node:fs/promises'
import {createRamWorkspace} from '../lib/mila-core/petraplan-workspace.mjs'
import {inspectLocalInvoice} from '../lib/mila-core/petraplan-local-runner.mjs'
test('RAM workspace private and on tmpfs',async()=>{
 const dir=await createRamWorkspace();try{assert.equal((await lstat(dir)).mode&0o777,0o700);assert.equal((await statfs(dir)).type,0x01021994)}finally{await rm(dir,{recursive:true,force:true})}
})
test('disk path refused',async()=>{await assert.rejects(createRamWorkspace('/tmp'),/ENGINE_RAM_WORKSPACE_UNAVAILABLE/)})
test('engine failure cleans RAM workspace and blocks',async()=>{
 const before=(await readdir('/dev/shm')).filter(x=>x.startsWith('mila-petraplan-')).sort()
 const r=await inspectLocalInvoice(Buffer.from('<invoice/>'),{engineRoot:'/nonexistent',resources:'/nonexistent',python:'/nonexistent',requireRamWorkspace:true})
 assert.equal(r.status,'BLOCKED');assert.equal(r.releaseAllowed,false);assert.deepEqual(r.blockerCodes,['ENGINE_START_FAILED']);assert.deepEqual((await readdir('/dev/shm')).filter(x=>x.startsWith('mila-petraplan-')).sort(),before)
})
