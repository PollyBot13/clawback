import {DatabaseSync} from 'node:sqlite'
import {createHash} from 'node:crypto'
import assert from 'node:assert/strict'

export const hash = data => createHash('sha256').update(JSON.stringify(data)).digest('hex')
export {demo} from './template/plugin/example.js'

import {allowed,draft} from './choices.js'
export {allowed} from './choices.js'
export function validate(packet,plan){
  assert.equal(plan.rows.length,packet.items.length)
  for(const [i,item] of packet.items.entries()){
    const row=plan.rows[i]
    assert.equal(row.id,item.id)
    assert(allowed(packet,item).includes(row.action))
    assert(typeof row.reply==='string' && row.reply.length<=3000)
    if(row.action==='Propose closure') assert(row.reply.trim()!==draft(item,row.action).trim())
    assert(draft(item,row.action)?row.reply.trim():!row.reply)
  }
  for(const field of ['question','reason','exceptions']){
    assert(typeof plan[field]==='string' && plan[field].trim() && plan[field].length<=3000)
  }
  assert(plan.rows.some(r=>r.action!=='Untouched'))
}
export function register(path){
  const db=new DatabaseSync(path)
  db.exec(`PRAGMA foreign_keys=ON;
    CREATE TABLE IF NOT EXISTS decisions(
      id INTEGER PRIMARY KEY, fingerprint TEXT UNIQUE, created TEXT DEFAULT CURRENT_TIMESTAMP,
      packet TEXT NOT NULL, plan TEXT NOT NULL);
    CREATE TABLE IF NOT EXISTS receipts(
      decision INTEGER REFERENCES decisions(id), item INTEGER, status TEXT NOT NULL,
      attempts INTEGER DEFAULT 0, PRIMARY KEY(decision,item));`)
  function save(packet,plan){
    validate(packet,plan)
    db.exec('BEGIN IMMEDIATE')
    try{
      const id=db.prepare('INSERT INTO decisions(fingerprint,packet,plan) VALUES(?,?,?)')
        .run(hash(packet),JSON.stringify(packet),JSON.stringify(plan)).lastInsertRowid
      for(const row of plan.rows){
        if(!row.reply) continue
        db.prepare('INSERT INTO receipts(decision,item,status) VALUES(?,?,?)')
          .run(id,row.id,packet.mode==='simulation'?'Pending':'Preview only')
      }
      db.exec('COMMIT')
      return id
    }catch(error){db.exec('ROLLBACK');throw error}
  }
  // Local simulation only. Successful rows cannot be replayed, even after restart.
  function run(id,fail=false){
    const rows=db.prepare("SELECT item FROM receipts WHERE decision=? AND status IN ('Pending','Blocked') ORDER BY item").all(id)
    for(const [index,row] of rows.entries()){
      db.prepare("UPDATE receipts SET status=?, attempts=attempts+1 WHERE decision=? AND item=? AND status IN ('Pending','Blocked')")
        .run(fail && index===rows.length-1?'Blocked':'Simulated',id,row.item)
    }
  }
  function history(){
    return db.prepare('SELECT * FROM decisions ORDER BY id DESC').all().map(d=>({
      ...d,packet:JSON.parse(d.packet),plan:JSON.parse(d.plan),
      receipts:db.prepare('SELECT * FROM receipts WHERE decision=? ORDER BY item').all(d.id)
    }))
  }
  db.exec('CREATE TABLE IF NOT EXISTS samples(key TEXT PRIMARY KEY, packet TEXT NOT NULL)')
  function remember(packet){
    const key=hash(packet)
    db.prepare('INSERT OR IGNORE INTO samples VALUES(?,?)').run(key,JSON.stringify(packet))
    return key
  }
  function lookup(key){
    const match=db.prepare('SELECT packet FROM samples WHERE key=?').get(key)
    return match && JSON.parse(match.packet)
  }
  return {save,run,history,remember,lookup,close:()=>db.close()}
}
