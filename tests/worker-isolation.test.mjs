import test from 'node:test'
import assert from 'node:assert/strict'
import {isolatedWorkerCommand,inspectLocalInvoice} from '../lib/mila-core/petraplan-local-runner.mjs'
const cfg={python:'/usr/bin/python3',workerGuard:'/opt/petra/guard.py',dir:'/dev/shm/mila-petraplan-test',engineRoot:'/opt/petra/engine',resources:'/opt/petra/resources',argv:['/opt/petra/engine/pruefen.py']}
test('isolated command uses namespaces and explicit mounts',()=>{const {executable,args}=isolatedWorkerCommand(cfg);assert.equal(executable,'/usr/bin/bwrap');for(const flag of ['--unshare-all','--clearenv','--die-with-parent','--cap-drop'])assert.ok(args.includes(flag));assert.equal(args.filter(x=>x==='--bind').length,1);assert.ok(!args.includes('/'));assert.ok(!args.includes('/home'))})
test('unsafe mounts and disk workspace refused',()=>{for(const patch of [{engineRoot:'/home'},{resources:'/etc'},{engineRoot:'/'},{dir:'/tmp/test'},{workerGuard:'/opt/../etc/passwd'}])assert.throws(()=>isolatedWorkerCommand({...cfg,...patch}),/ENGINE_SANDBOX_CONFIG/)})
test('required missing guard blocks',async()=>{const r=await inspectLocalInvoice(Buffer.from('<invoice/>'),{engineRoot:cfg.engineRoot,resources:cfg.resources,requireWorkerGuard:true});assert.deepEqual(r.blockerCodes,['WORKER_GUARD_NOT_CONFIGURED'])})
