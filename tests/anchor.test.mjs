import {test} from 'node:test'
import assert from 'node:assert/strict'
import {mkdtemp,rm,readdir,readFile,writeFile} from 'node:fs/promises'
import {join} from 'node:path'
import {tmpdir} from 'node:os'
import {makeProofLedger} from '../lib/mila-core/petraplan-proof-ledger.mjs'
const scope={actorId:'a',clientId:'c',caseId:'x',documentId:'d'}
async function setup(t){
 const root=await mkdtemp(join(tmpdir(),'anchor-'));t.after(()=>rm(root,{recursive:true,force:true}));
 let remote=null; const anchor={read:async()=>remote,advance:async(id,old,next)=>{if(JSON.stringify(remote??{seq:0,hash:null})!==JSON.stringify(old))return false;remote=next;return true}}
 const ledger=makeProofLedger({root,keyHex:'a'.repeat(64),anchor,requireAnchor:true});
 const begin=()=>ledger.transact(scope,x=>x.begin(),{create:true});
 return {root,ledger,begin,anchor}
}
test('valid old journal is rejected',async t=>{const {root,begin}=await setup(t);await begin();const p=join(root,(await readdir(root))[0],'journal.json');const old=await readFile(p);await begin();await writeFile(p,old);await assert.rejects(begin(),{code:'ANCHOR_MISMATCH'})})
test('deleted scope cannot restart',async t=>{const {root,begin}=await setup(t);await begin();await rm(join(root,(await readdir(root))[0]),{recursive:true});await assert.rejects(begin(),{code:'ANCHOR_MISMATCH'})})
test('normal continuation',async t=>{const {begin}=await setup(t);assert.equal((await begin()).seq,1);assert.equal((await begin()).seq,2)})
test('anchor failure blocks append',async t=>{const {begin,anchor}=await setup(t);anchor.advance=async()=>false;await assert.rejects(begin(),{code:'ANCHOR_CONFLICT'})})
test('required anchor cannot be omitted',()=>assert.throws(()=>makeProofLedger({root:'/tmp/a',keyHex:'a'.repeat(64),requireAnchor:true}),{code:'ANCHOR_NOT_CONFIGURED'}))
