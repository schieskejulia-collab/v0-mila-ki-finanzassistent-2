// Runtime preconditions supplement, but do not replace, the trusted host's
// Docker policy. No passing an environment flag to bypass these checks.
import { readFile, statfs } from 'node:fs/promises'
import { networkInterfaces } from 'node:os'
const MAX_MEMORY = 2 * 1024 * 1024 * 1024
const read = p => readFile(p, 'utf8')
const statusValue = (status,key) => status.match(new RegExp('^'+key+':\\s*(.+)$','m'))?.[1].trim()
function integer(text) {
  const clean=text.trim()
  if (!/^\d+$/.test(clean)) throw Error('WORKER_ISOLATION_REQUIRED')
  const n=Number(clean)
  if(!Number.isSafeInteger(n)) throw Error('WORKER_ISOLATION_REQUIRED')
  return n
}
export function checkIsolationEvidence({ uid,status,interfaces,mounts,memory,swap,pids,cpu,shmType,swaps }) {
  const fail=()=>{throw Error('WORKER_ISOLATION_REQUIRED')}
  if (!Number.isInteger(uid)||uid===0) fail()
  if (!/^0+$/.test(statusValue(status,'CapEff')??'') ||
      !/^0+$/.test(statusValue(status,'CapBnd')??'') ||
      statusValue(status,'NoNewPrivs')!=='1' || statusValue(status,'Seccomp')!=='2') fail()
  if (Object.values(interfaces).flat().some(i=>!i?.internal)) fail()
  const root=mounts.split('\n').map(l=>l.split(' ')).find(f=>f[4]==='/')
  if(!root?.[5]?.split(',').includes('ro')||shmType!==0x01021994) fail()
  if(swaps.trim().split('\n').length!==1 || !/^Filename\s+Type\s+Size\s+Used\s+Priority\s*$/.test(swaps.trim())) fail()
  if (integer(memory)>MAX_MEMORY || integer(memory)<256*1024*1024 ||
      integer(swap)!==0 || integer(pids)>128 || integer(pids)<8) fail()
  const [quota,period,...rest]=cpu.trim().split(/\s+/)
  if(rest.length||integer(period)<=0||integer(quota)<=0||integer(quota)>2*integer(period)) fail()
  return { nonRoot:true, noCapabilities:true, noNewPrivileges:true, seccomp:true, noExternalInterfaces:true,
    readOnlyRoot:true, ramWorkspace:true, noSwap:true, boundedMemory:true, boundedPids:true, boundedCPU:true }
}
export async function inspectIsolation() {
  if(process.platform!=='linux'||typeof process.getuid!=='function') throw Error('WORKER_ISOLATION_REQUIRED')
  return checkIsolationEvidence({
    uid:process.getuid(),status:await read('/proc/self/status'),interfaces:networkInterfaces(),
    mounts:await read('/proc/self/mountinfo'),memory:await read('/sys/fs/cgroup/memory.max'),
    swap:await read('/sys/fs/cgroup/memory.swap.max'),pids:await read('/sys/fs/cgroup/pids.max'),
    cpu:await read('/sys/fs/cgroup/cpu.max'),shmType:(await statfs('/dev/shm')).type,swaps:await read('/proc/swaps'),
  })
}
