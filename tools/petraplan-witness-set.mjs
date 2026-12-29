#!/usr/bin/env node
import {capturePetraPlanWitnessSet,verifyPetraPlanWitnessSet} from '../lib/mila-core/petraplan-durable-anchor.mjs'
try{
 const [action,destination,flag,...extra]=process.argv.slice(2)
 if(extra.length||!['capture','verify'].includes(action)||
   (action==='capture'?flag!=='--confirmed-offline-maintenance':flag!==undefined))throw Error('RECOVERY_CONFIRMATION_REQUIRED')
 const result=action==='capture'?capturePetraPlanWitnessSet(process.env,{destination,maintenanceConfirmed:true}):verifyPetraPlanWitnessSet(process.env,{destination})
 process.stdout.write(JSON.stringify(result,null,2)+'\n')
}catch(e){
 const raw=e?.code??e?.message
 const code=typeof raw==='string'&&/^(RECOVERY|ANCHOR)_[A-Z_]+$/.test(raw)?raw:'RECOVERY_WITNESS_SET_DENIED'
 process.stderr.write(JSON.stringify({status:'DENIED',code,releaseAllowed:false,execution:'not_executed'})+'\n')
 process.exitCode=1
}
