// Fixed arguments, no secret environment, no host mounts, no persisted Docker logs.
import {spawn,execFileSync} from 'node:child_process'
import {lstatSync,readFileSync} from 'node:fs'
import {randomBytes} from 'node:crypto'
import { MAX_REMOTE_BYTES, MAX_REMOTE_RESULT } from '../../../lib/petraplan/remote-protocol.mjs'
import { CAPTURE_LIMIT, CAPTURE_RESPONSE_LIMIT } from '../engine/scripts/invoice-worker/shared-capture-protocol.mjs'
export function argsFor(image,name,mode='summary'){
  if(!['summary','capture-xml'].includes(mode))throw Error('WORKER_MODE_REQUIRED')
  if(!/^sha256:[a-f0-9]{64}$/.test(image)||!/^mila-petra-[a-f0-9]{32}$/.test(name))throw Error('WORKER_IMAGE_REQUIRED')
  return ['run','--rm','--name',name,'-i','--pull','never','--log-driver','none','--network','none','--read-only','--cap-drop','ALL','--security-opt=no-new-privileges=true','--user','1000:1000','--memory','2g','--memory-swap','2g','--cpus','2','--pids-limit','128','--shm-size','256m','--tmpfs','/tmp:rw,noexec,nosuid,nodev,size=128m','--ulimit','core=0:0','--ulimit','nofile=256:256',image,...(mode==='capture-xml'?['capture-xml']:[])]
}
// Production uses only the dedicated user's rootless Unix socket. Never
// accept a caller-supplied Docker endpoint or fall back to the root daemon.
export function dockerExecutionEnv({rootless=process.env.MILA_WORKER_ROOTLESS==='1',uid=process.getuid?.(),home=process.env.HOME,stat=lstatSync}={}){
  const env={PATH:'/usr/bin:/bin',HOME:home??'/var/empty',LANG:'C.UTF-8',DOCKER_HOST:'unix:///var/run/docker.sock'}
  if(rootless){
    if(!Number.isInteger(uid)||uid<=0)throw Error('ROOTLESS_USER_REQUIRED')
    const dir='/run/user/'+uid,socket=dir+'/docker.sock'
    const d=stat(dir),s=stat(socket)
    if(!d.isDirectory()||d.uid!==uid||(d.mode&0o077)!==0||!s.isSocket()||s.uid!==uid)throw Error('ROOTLESS_SOCKET_REQUIRED')
    return {...env,XDG_RUNTIME_DIR:dir,DOCKER_HOST:'unix://'+socket}
  }
  return env
}
export function assertRootlessHost(){
  const env=dockerExecutionEnv({rootless:true})
  const info=JSON.parse(execFileSync('/usr/bin/docker',['info','--format','{{json .}}'],{env,encoding:'utf8',timeout:5000,stdio:['ignore','pipe','ignore'],maxBuffer:512*1024}))
  if(!Array.isArray(info.SecurityOptions)||!info.SecurityOptions.includes('name=rootless')||String(info.CgroupVersion)!=='2'||info.CgroupDriver!=='systemd'||
     !Number.isFinite(info.NCPU)||info.NCPU<2||!Number.isFinite(info.MemTotal)||info.MemTotal<3*1024*1024*1024||
     readFileSync('/proc/swaps','utf8').trim().split('\n').length!==1)throw Error('ROOTLESS_HOST_NOT_READY')
}
export function launchIsolated(bytes,image,mode='summary'){
  if(!(bytes instanceof Uint8Array)||!bytes.length||bytes.length>(mode==='capture-xml'?CAPTURE_LIMIT:MAX_REMOTE_BYTES))throw Error('INPUT_LIMIT')
  const name='mila-petra-'+randomBytes(16).toString('hex'),args=argsFor(image,name,mode)
  // Dedicated host provisioned to access a trusted Docker daemon; no API-exposed socket.
  const env=dockerExecutionEnv()
  return new Promise((resolve,reject)=>{
    let chunks=[],size=0,stopped=false,settled=false
    const child=spawn('/usr/bin/docker',args,{env,stdio:['pipe','pipe','ignore']})
    const stop=()=>{stopped=true;child.kill('SIGKILL')}
    const timer=setTimeout(stop,45_000)
    child.stdout.on('data',chunk=>{size+=chunk.length;if(size>(mode==='capture-xml'?CAPTURE_RESPONSE_LIMIT:MAX_REMOTE_RESULT))stop();else chunks.push(chunk)})
    child.stdin.on('error',stop)
    const finish=(code)=>{
      if(settled)return;settled=true;clearTimeout(timer)
      const clean=spawn('/usr/bin/docker',['rm','-f',name],{env,stdio:'ignore'});const ct=setTimeout(()=>clean.kill('SIGKILL'),3000)
      let verified=false
      const verifyAbsent=()=>{
        if(verified)return;verified=true;clearTimeout(ct)
        // --rm may already have removed the container. A daemon error is not proof of cleanup.
        const check=spawn('/usr/bin/docker',['ps','-a','--filter','name='+name,'--format','{{.Names}}'],{env,stdio:['ignore','pipe','ignore']})
        let output='',over=false;const vt=setTimeout(()=>check.kill('SIGKILL'),3000)
        check.stdout.on('data',c=>{output+=c.toString();if(output.length>1000){over=true;check.kill('SIGKILL')}})
        check.once('error',()=>{clearTimeout(vt);reject(Error('WORKER_CLEANUP_UNVERIFIED'))})
        check.once('close',status=>{
          clearTimeout(vt)
          if(status!==0||over||output.trim()||stopped||code!==0){reject(Error('WORKER_FAILED'));return}
          try{resolve(JSON.parse(Buffer.concat(chunks).toString('utf8')))}catch{reject(Error('WORKER_FAILED'))}
        })
      }
      clean.once('error',verifyAbsent);clean.once('close',verifyAbsent)
    }
    child.once('error',()=>finish(1));child.once('close',finish);child.stdin.end(bytes)
  })
}
