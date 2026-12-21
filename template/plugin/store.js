// Thin persistence seam for Clawback.
// Standalone runs SQLite locally; a multi-maintainer teamserver can supply
// any compatible store implementation to desk(dir, {store, actor, adapters})
// without modifying workflow, execution, recall, or UI modules.
import {DatabaseSync} from 'node:sqlite'
import {mkdirSync} from 'node:fs'
import {join} from 'node:path'

export function sqliteStore(dir){
  mkdirSync(dir,{recursive:true,mode:0o700})
  const db=new DatabaseSync(join(dir,'queue.sqlite'))
  db.exec([
    'PRAGMA busy_timeout=3000;',
    'CREATE TABLE IF NOT EXISTS cases (key TEXT PRIMARY KEY, version INTEGER, data TEXT);',
    'CREATE TABLE IF NOT EXISTS batches (id INTEGER PRIMARY KEY, data TEXT);',
    'CREATE TABLE IF NOT EXISTS patches (key TEXT, pr INTEGER, updated TEXT, data TEXT, PRIMARY KEY(key,pr));',
    'CREATE TABLE IF NOT EXISTS settings (key TEXT PRIMARY KEY, value TEXT NOT NULL);',
    'CREATE TABLE IF NOT EXISTS shared_decisions (id INTEGER PRIMARY KEY, data TEXT NOT NULL);',
    'CREATE TABLE IF NOT EXISTS shared_drafts (id TEXT PRIMARY KEY, version INTEGER, data TEXT NOT NULL);',
    'CREATE TABLE IF NOT EXISTS briefs (id TEXT PRIMARY KEY, data TEXT NOT NULL);',
    'CREATE TABLE IF NOT EXISTS reasoning_cache (hash TEXT PRIMARY KEY, data TEXT NOT NULL);',
    'CREATE TABLE IF NOT EXISTS policy_options (id TEXT PRIMARY KEY, case_id TEXT, data TEXT NOT NULL);',
    'CREATE TABLE IF NOT EXISTS action_receipts (id TEXT PRIMARY KEY, decision_id INTEGER NOT NULL, item_key TEXT NOT NULL, data TEXT NOT NULL);',
    'CREATE TABLE IF NOT EXISTS activity_log (id INTEGER PRIMARY KEY AUTOINCREMENT, at TEXT NOT NULL, operation_id TEXT, mode TEXT NOT NULL, source TEXT NOT NULL, action TEXT NOT NULL, target TEXT, effect TEXT NOT NULL, status TEXT NOT NULL, duration_ms INTEGER, detail TEXT);'
  ].join(' '))

  const SECRET_RE=/\b(gh[pousr]_[A-Za-z0-9_]{12,}|github_pat_[A-Za-z0-9_]{16,}|sk-[A-Za-z0-9_-]{16,}|Bearer\s+[A-Za-z0-9._-]{12,})\b/gi
  function redact(value){
    if(typeof value==='string')return value.replace(SECRET_RE,'[REDACTED]').slice(0,4000)
    if(Array.isArray(value))return value.slice(0,30).map(redact)
    if(value&&typeof value==='object'){
      const out={}
      for(const [k,v] of Object.entries(value)){
        if(/authorization|token|secret|cookie|password|apikey|api_key/i.test(k))continue
        out[k]=redact(v)
      }
      return out
    }
    return value
  }

  return {
    transaction(fn){
      db.exec('BEGIN IMMEDIATE')
      try{
        const out=fn()
        db.exec('COMMIT')
        return out
      }catch(e){
        db.exec('ROLLBACK')
        throw e
      }
    },
    savepoint(name,fn){
      const id=String(name).replace(/[^a-z0-9_]/gi,'_')||'sp'
      db.exec('SAVEPOINT '+id)
      try{
        const out=fn()
        db.exec('RELEASE '+id)
        return out
      }catch(e){
        db.exec('ROLLBACK TO '+id+'; RELEASE '+id)
        throw e
      }
    },

    // Cases (single GitHub threads + decisions)
    getCase(key){
      const row=db.prepare('SELECT data FROM cases WHERE key=?').get(key)
      return row?JSON.parse(row.data):null
    },
    allCases(){
      return db.prepare('SELECT data FROM cases').all().map(r=>JSON.parse(r.data))
    },
    allCaseEntries(){
      return db.prepare('SELECT key,data FROM cases').all().map(r=>({key:r.key,row:JSON.parse(r.data)}))
    },
    countCases(){
      return db.prepare('SELECT count(*) AS n FROM cases').get().n
    },
    insertCase(key,version,row){
      db.prepare('INSERT INTO cases VALUES(?,?,?)').run(key,version,JSON.stringify(row))
    },
    upsertCase(key,version,row){
      db.prepare('INSERT OR REPLACE INTO cases VALUES(?,?,?)').run(key,version,JSON.stringify(row))
    },
    updateCaseVersioned(key,oldVersion,newVersion,row){
      return db.prepare('UPDATE cases SET version=?,data=? WHERE key=? AND version=?')
        .run(newVersion,JSON.stringify(row),key,oldVersion).changes>0
    },
    updateCaseInPlace(key,row){
      db.prepare('UPDATE cases SET data=? WHERE key=?').run(JSON.stringify(row),key)
    },

    // Scan batches
    hasBatch(){
      return Boolean(db.prepare('SELECT 1 FROM batches LIMIT 1').get())
    },
    latestBatch(){
      const row=db.prepare('SELECT data FROM batches ORDER BY id DESC LIMIT 1').get()
      return row?JSON.parse(row.data):null
    },
    insertBatch(batch){
      db.prepare('INSERT INTO batches(data) VALUES(?)').run(JSON.stringify(batch))
    },

    // Cached PR patch snapshots
    getPatch(key,pr,updated){
      const row=db.prepare('SELECT data FROM patches WHERE key=? AND pr=? AND updated=?').get(key,pr,updated)
      return row?JSON.parse(row.data):null
    },
    savePatch(key,pr,updated,patch){
      db.prepare('INSERT OR REPLACE INTO patches VALUES(?,?,?,?)').run(key,pr,updated,JSON.stringify(patch))
    },

    // Key-value settings
    getSetting(key,fallback=null){
      const row=db.prepare('SELECT value FROM settings WHERE key=?').get(key)
      return row?JSON.parse(row.value):fallback
    },
    setSetting(key,value){
      if(value===undefined||value===null)db.prepare('DELETE FROM settings WHERE key=?').run(key)
      else db.prepare('INSERT OR REPLACE INTO settings VALUES(?,?)').run(key,JSON.stringify(value))
    },

    // Shared decisions & drafts
    allSharedDecisions(){
      return db.prepare('SELECT id,data FROM shared_decisions ORDER BY id DESC').all().map(({id,data})=>({id,...JSON.parse(data)}))
    },
    insertSharedDecision(entry){
      return db.prepare('INSERT INTO shared_decisions(data) VALUES(?)').run(JSON.stringify(entry)).lastInsertRowid
    },
    updateSharedDecision(id,entry){
      const copy={...entry}
      delete copy.id
      return db.prepare('UPDATE shared_decisions SET data=? WHERE id=?').run(JSON.stringify(copy),id).changes>0
    },
    allSharedDraftIds(){
      return new Set(db.prepare('SELECT id FROM shared_drafts').all().map(d=>d.id))
    },
    getSharedDraft(family){
      const row=db.prepare('SELECT * FROM shared_drafts WHERE id=?').get(family)
      return row?{id:row.id,version:row.version,data:JSON.parse(row.data)}:null
    },
    saveSharedDraft(family,version,data){
      db.prepare('INSERT OR REPLACE INTO shared_drafts VALUES(?,?,?)').run(family,version,JSON.stringify(data))
    },
    deleteSharedDraft(family){
      db.prepare('DELETE FROM shared_drafts WHERE id=?').run(family)
    },

    // Prepared briefs, policy options & reasoning cache
    allBriefs(){
      return db.prepare('SELECT data FROM briefs ORDER BY rowid DESC').all().map(r=>JSON.parse(r.data))
    },
    insertBrief(id,proposal){
      db.prepare('INSERT INTO briefs VALUES (?,?)').run(id,JSON.stringify(proposal))
    },
    deleteBrief(id){
      db.prepare('DELETE FROM briefs WHERE id=?').run(id)
    },
    getCache(hash){
      const row=db.prepare('SELECT data FROM reasoning_cache WHERE hash=?').get(hash)
      return row?JSON.parse(row.data):null
    },
    setCache(hash,value){
      db.prepare('INSERT OR REPLACE INTO reasoning_cache VALUES (?,?)').run(hash,JSON.stringify(value))
    },
    policyOptionsFor(ids){
      const list=Array.isArray(ids)?ids.filter(Boolean):[ids].filter(Boolean)
      const seen=new Set(), found=[]
      for(const id of list){
        for(const row of db.prepare('SELECT data FROM policy_options WHERE case_id=? ORDER BY rowid').all(id)){
          const option=JSON.parse(row.data)
          const key=option.evaluation?.id||option.id||option.label
          if(seen.has(key))continue
          seen.add(key)
          found.push(option)
        }
      }
      return found
    },
    insertPolicyOption(id,caseId,option){
      db.prepare('INSERT OR IGNORE INTO policy_options VALUES(?,?,?)').run(id,caseId,JSON.stringify(option))
    },
    replacePolicyOption(removeIds,id,caseId,option){
      for(const oldId of removeIds)db.prepare('DELETE FROM policy_options WHERE id=?').run(oldId)
      if(id)db.prepare('INSERT INTO policy_options VALUES(?,?,?)').run(id,caseId,JSON.stringify(option))
    },

    // Per-action execution receipts
    loadReceipts(decisionId){
      const rows=decisionId!==undefined
        ?db.prepare('SELECT data FROM action_receipts WHERE decision_id=?').all(decisionId)
        :db.prepare('SELECT data FROM action_receipts').all()
      const map=new Map()
      for(const {data} of rows){
        const rec=JSON.parse(data)
        map.set(rec.id,rec)
      }
      return map
    },
    saveReceipt(receipt){
      db.prepare('INSERT OR REPLACE INTO action_receipts VALUES(?,?,?,?)')
        .run(receipt.id,receipt.decisionId,receipt.key,JSON.stringify(receipt))
      return receipt
    },

    // Append-only operational audit log (GitHub, Database, Sessions)
    appendLog(entry){
      const at=entry.at||new Date().toISOString()
      const detail=entry.detail!==undefined&&entry.detail!==null?JSON.stringify(redact(entry.detail)):null
      const res=db.prepare(
        'INSERT INTO activity_log(at,operation_id,mode,source,action,target,effect,status,duration_ms,detail) VALUES(?,?,?,?,?,?,?,?,?,?)'
      ).run(
        at,
        entry.operationId||null,
        String(entry.mode||'simulation'),
        String(entry.source||'database'),
        redact(String(entry.action||'Event')).slice(0,300),
        entry.target?redact(String(entry.target)).slice(0,200):null,
        String(entry.effect||'executed'),
        String(entry.status||'ok').slice(0,80),
        Number.isFinite(entry.durationMs)?Math.max(0,Math.round(entry.durationMs)):null,
        detail
      )
      return Number(res.lastInsertRowid)
    },
    listLogs({source,hideSimulated=false,errorsOnly=false,query='',limit=150}={}){
      const where=[], params=[]
      if(source&&['github','database','session','apply'].includes(source)){where.push('source=?');params.push(source)}
      if(hideSimulated){where.push("effect!='simulated'")}
      if(errorsOnly){where.push("(status='error' OR status='failed' OR status='blocked' OR effect='failed')")}
      const q=String(query||'').trim().toLowerCase()
      if(q){
        where.push('(lower(action) LIKE ? OR lower(coalesce(target,\'\')) LIKE ? OR lower(coalesce(operation_id,\'\')) LIKE ? OR lower(coalesce(detail,\'\')) LIKE ?)')
        const like='%'+q+'%'
        params.push(like,like,like,like)
      }
      const max=Math.max(1,Math.min(Number(limit)||150,400))
      params.push(max)
      const sql='SELECT id,at,operation_id,mode,source,action,target,effect,status,duration_ms,detail FROM activity_log'
        +(where.length?' WHERE '+where.join(' AND '):'')
        +' ORDER BY id DESC LIMIT ?'
      return db.prepare(sql).all(...params).map(r=>({
        id:r.id,
        at:r.at,
        operationId:r.operation_id||null,
        mode:r.mode,
        source:r.source,
        action:r.action,
        target:r.target||'',
        effect:r.effect,
        status:r.status,
        durationMs:r.duration_ms,
        detail:r.detail?JSON.parse(r.detail):null
      }))
    },
    countLogs(){
      return db.prepare('SELECT count(*) AS n FROM activity_log').get().n
    },

    close(){
      db.close()
    }
  }
}
