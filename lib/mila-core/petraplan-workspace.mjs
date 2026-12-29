import { lstat, realpath, statfs, readFile, mkdtemp, rm } from 'node:fs/promises'
import { join } from 'node:path'
const fail = () => { throw new Error('ENGINE_RAM_WORKSPACE_UNAVAILABLE') }
export async function createRamWorkspace(root='/dev/shm') {
  if(process.platform !== 'linux' || root !== '/dev/shm') fail()
  let dir
  try {
    const st=await lstat(root)
    if(!st.isDirectory() || st.isSymbolicLink() || st.uid!==0 || !(st.mode&0o1000) || await realpath(root)!==root) fail()
    if((await statfs(root)).type!==0x01021994) fail()
    const swaps=await readFile('/proc/swaps','utf8')
    const lines=swaps.trim().split('\n')
    if(!/^Filename\s+Type\s+Size\s+Used\s+Priority\s*$/.test(lines[0]) || lines.length!==1) fail()
    dir=await mkdtemp(join(root,'mila-petraplan-'))
    const own=await lstat(dir)
    if(!own.isDirectory() || own.uid!==process.getuid() || (own.mode&0o777)!==0o700 || (await statfs(dir)).type!==0x01021994) fail()
    return dir
  } catch {
    if(dir) await rm(dir,{recursive:true,force:true})
    fail()
  }
}
