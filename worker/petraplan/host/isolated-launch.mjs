// Fixed arguments, no secret environment, no host mounts, no persisted Docker logs.
import {spawn} from 'node:child_process'
import {randomBytes} from 'node:crypto'
import { MAX_REMOTE_BYTES, MAX_REMOTE_RESULT } from '../../../lib/petraplan/remote-protocol.mjs'
export function argsFor(image,name){
  if(!/^sha256:[a-f0-9]{64}$/.test(image)||!/^mila-petra-[a-f0-9]{32}$/.test(name))throw Error('WORKER_IMAGE_REQUIRED')
  return ['run','--rm','--name',name,'-i','--pull','never','--log-driver','none','--network','none','--read-only','--cap-drop','ALL','--security-opt=no-new-privileges=true','--user','1000:1000','--memory','2g','--memory-swap','2g','--cpus','2','--pids-limit','128','--shm-size','256m','--tmpfs','/tmp:rw,noexec,nosuid,nodev,size=128m','--ulimit','core=0:0','--ulimit','nofile=256:256',image]
}
export function launchIsolated(bytes,image){
  if(!(bytes instanceof Uint8Array)||!bytes.length||bytes.length>MAX_REMOTE_BYTES)throw Error('INPUT_LIMIT')
  const name='mila-petra-'+randomBytes(16).toString('hex'),args=argsFor(image,name)
  // Dedicated host provisioned to access a trusted Docker daemon; no API-exposed socket.
  const env={PATH:'/usr/bin:/bin',HOME:process.env.HOME??'/var/empty',LANG:'C.UTF-8'}
  return new Promise((resolve,reject)=>{
    let chunks=[],size=0,stopped=false,settled=false
    const child=spawn('/usr/bin/docker',args,{env,stdio:['pipe','pipe','ignore']})
    const stop=()=>{stopped=true;child.kill('SIGKILL')}
    const timer=setTimeout(stop,45_000)
    child.stdout.on('data',chunk=>{size+=chunk.length;if(size>MAX_REMOTE_RESULT)stop();else chunks.push(chunk)})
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
