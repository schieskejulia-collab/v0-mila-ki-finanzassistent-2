import {test} from 'node:test'
import assert from 'node:assert/strict'
import {mkdtemp,rm,readdir,readFile,writeFile} from 'node:fs/promises'
import {join} from 'node:path'
import {tmpdir} from 'node:os'
import {makeProofLedger} from '../lib/mila-core/petraplan-proof-ledger.mjs'
const scope={actorId:'secret-actor',clientId:'c',caseId:'x',documentId:'d'}
async function setup(t){const root=await mkdtemp(join(tmpdir(),'journal-'));t.after(()=>rm(root,{recursive:true,force:true}));const make=(opts={})=>makeProofLedger({root,keyHex:'a'.repeat(64),encryptJournal:true,...opts});const begin=l=>l.transact(scope,x=>x.begin(),{create:true});const path=async()=>join(root,(await readdir(root))[0],'journal.json');return {make,begin,path}}
test('encrypted journal round trip and no plaintext payload',async t=>{const {make,begin,path}=await setup(t);await begin(make());const env=JSON.parse(await readFile(await path(),'utf8'));assert.equal(env.version,2);assert.equal(Buffer.from(env.payload,'base64').includes(Buffer.from('secret-actor')),false);assert.equal((await begin(make())).seq,2);const next=JSON.parse(await readFile(await path(),'utf8'));assert.notEqual(next.iv,env.iv)})
test('modified authentication tag rejected',async t=>{const {make,begin,path}=await setup(t);await begin(make());const p=await path(),env=JSON.parse(await readFile(p,'utf8'));env.tag=(env.tag[0]==='a'?'b':'a')+env.tag.slice(1);await writeFile(p,JSON.stringify(env));await assert.rejects(begin(make()),{code:'LEDGER_TAMPERED'})})
test('legacy blocked by default and explicit conversion preserves sequence',async t=>{const {make,begin,path}=await setup(t);await begin(make({encryptJournal:false}));await assert.rejects(begin(make()),{code:'LEDGER_TAMPERED'});assert.equal((await begin(make({allowLegacyJournal:true}))).seq,2);assert.equal(JSON.parse(await readFile(await path(),'utf8')).version,2);assert.equal((await begin(make())).seq,3)})
test('wrong key rejected',async t=>{const {make,begin}=await setup(t);await begin(make());await assert.rejects(begin(make({keyHex:'b'.repeat(64)})),{code:'LEDGER_TAMPERED'})})
