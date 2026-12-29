import {DatabaseSync} from 'node:sqlite';
import {createHmac,timingSafeEqual} from 'node:crypto';
import {isAbsolute} from 'node:path';
export function openAnchorStore({path,keyHex}) {
 if(!isAbsolute(path)||! /^[a-f0-9]{64}$/i.test(keyHex??'')) throw Error('ANCHOR_CONFIG');
 const db=new DatabaseSync(path); db.exec('PRAGMA busy_timeout=5000; PRAGMA synchronous=FULL; CREATE TABLE IF NOT EXISTS heads(scope TEXT PRIMARY KEY, seq INTEGER NOT NULL, hash TEXT NOT NULL, mac TEXT NOT NULL)');
 const validScope=s=>{if(!/^[a-f0-9]{64}$/.test(s))throw Error('ANCHOR_SCOPE')};
 const valid=h=>h&&Number.isSafeInteger(h.seq)&&((h.seq===0&&h.hash===null)||(h.seq>0&&/^[a-f0-9]{64}$/.test(h.hash)));
 const mac=(s,h)=>createHmac('sha256',Buffer.from(keyHex,'hex')).update(JSON.stringify(['anchor-v1',s,h.seq,h.hash])).digest('hex');
 function read(s){validScope(s);const r=db.prepare('SELECT seq,hash,mac FROM heads WHERE scope=?').get(s);if(!r)return null;const h={seq:r.seq,hash:r.hash};if(!valid(h)||! /^[a-f0-9]{64}$/.test(r.mac)||!timingSafeEqual(Buffer.from(r.mac,'hex'),Buffer.from(mac(s,h),'hex')))throw Error('ANCHOR_AUTH');return h;}
 return {read,advance(s,expected,next){validScope(s);if(!valid(expected)||!valid(next)||next.seq!==expected.seq+1)throw Error('ANCHOR_SEQUENCE');db.exec('BEGIN IMMEDIATE');try{const old=read(s)??{seq:0,hash:null};if(old.seq!==expected.seq||old.hash!==expected.hash){db.exec('ROLLBACK');return false;}db.prepare('INSERT INTO heads VALUES(?,?,?,?) ON CONFLICT(scope) DO UPDATE SET seq=excluded.seq,hash=excluded.hash,mac=excluded.mac').run(s,next.seq,next.hash,mac(s,next));db.exec('COMMIT');return true;}catch(e){db.exec('ROLLBACK');throw e;}},close(){db.close();}};
}
