import test from 'node:test'
import assert from 'node:assert/strict'
import {mkdtempSync,rmSync} from 'node:fs'
import {join} from 'node:path'
import {tmpdir} from 'node:os'
import {desk} from './template/plugin/queue.js'

function setup(t,options={}){
  const dir=mkdtempSync(join(tmpdir(),'clawback-practice-'))
  let db=desk(dir,options)
  t.after(()=>{db.close();rmSync(dir,{recursive:true})})
  return {db,restart(){db.close();db=desk(dir,options);return db}}
}
function choice(g){
  return {maintainer:true,id:g.id,version:g.version,choice:0,reason:g.reason,due:'2027-01-02',rows:structuredClone(g.plans[0].rows)}
}
test('practice starts with two saved decisions; revisions and drafts survive restart without reseeding',t=>{
  const {db,restart}=setup(t,{practice:true})
  const {groups,groupHistory}=db.list()
  assert.deepEqual(groupHistory.map(e=>[e.id,e.pending.length]),[[2,2],[1,3]])
  assert.equal(groups.length,2)
  const one=choice(groups[0]),two=choice(groups[1])
  one.reason='Use the last selected export format.'
  db.saveCase(one,false)
  assert.throws(()=>db.saveCase(one,true),/changed/)
  two.rows[2]={...two.rows[2],action:'Close',reason:'Keep this issue open.',reply:''}
  two.answer='Decide by job type'
  db.saveCase(two,true)
  const next=restart().list()
  assert.equal(next.groups[0].draft.reason,one.reason)
  assert.equal(next.groups[1].latest.plan.answer,two.answer)
  assert.equal(next.groupHistory.length,3)
  const [latest,earlier]=next.groupHistory
  assert.equal(earlier.plan.rows[2].action,'Untouched')
  assert.equal(latest.pending.length,3)
  assert.equal(latest.plan.rows[2].action,'Close')
  assert.match(latest.plan.warnings.join(' '),/Accessibility.*conflicts/)
  assert.throws(()=>db.list(),/closed|not open/i)
})
test('human choice can be policy only, but cannot substitute or duplicate thread identities',t=>{
  const {db}=setup(t,{example:true})
  const [g]=db.list().groups
  const p=choice(g)
  p.rows=p.rows.map(r=>({...r,action:'Untouched',reply:''}))
  assert.throws(()=>db.saveCase({...p,rows:p.rows.map(()=>p.rows[0])},true),/Invalid thread/)
  db.saveCase(p,true)
  const state=db.list()
  assert.equal(state.groupHistory[0].pending.length,0)
  assert.equal(state.groups[0].items.length,6)
})
const repo='test/fixtures'
const issue=n=>({number:n,title:'Keyboard focus '+n,body:'Focus lost',state:'open',labels:[],locked:true,created_at:'2025-01-02',updated_at:'2026-01-03'})
const scan=db=>db.load({repo},async()=>({items:[issue(1),issue(2)],total_count:2}))
test('a human can include sensitive reports without changing what the system recommends',async t=>{
  const {db}=setup(t)
  const {inbox}=await scan(db)
  const g=db.joinCase({maintainer:true,question:'One behavior?',answer:'Investigate together',items:inbox.map(r=>({key:r.packet.key,version:r.version,scope:'member',reason:'Same keyboard step.'}))})
  const p=choice(g)
  assert.ok(p.rows.every(r=>r.action==='Untouched'))
  p.rows[1].action='Close'
  db.saveCase(p,true)
  const [saved]=db.list().groupHistory
  assert.equal(saved.pending.length,1)
  assert.match(saved.plan.warnings.join(' '),/Locked/)
})
test('a human choice with conflicting text, no proof or a failed check never creates verified evidence',async t=>{
  const {db}=setup(t)
  const {inbox}=await scan(db)
  const input={maintainer:true,key:inbox[0].packet.key,version:1,action:'Propose closure',category:'Fixed on main',reason:'It is not fixed.',evidence:'javascript:alert(1)'}
  const draft=db.draft(input)
  const saved=await db.record({...input,version:draft.version},async()=>{throw Error('offline')})
  assert.match(saved.decision.warnings.join(' '),/Protected.*conflicts.*offline/)
  assert.equal(saved.decision.referenceNote,input.evidence)
  for(const name of ['checkedAt','reference','evidence'])assert.equal(saved.decision[name],undefined)
  assert.equal(saved.receipt,undefined)
  assert.equal(db.list().followUp.length,1)
  await assert.rejects(db.record(input),/changed/)
})
test('a failed external check never authorizes overwriting a concurrent local edit',async t=>{
  const {db}=setup(t)
  const {inbox}=await scan(db)
  const input={maintainer:true,key:inbox[0].packet.key,version:1,action:'Propose closure',category:'Not planned'}
  await assert.rejects(db.record(input,async()=>{
    db.draft({...input,reason:'Newer note'})
    throw Error('offline')
  }),/Concurrent/)
  assert.equal(db.list().inbox[0].draft.reason,'Newer note')
  assert.equal(db.list().history.length,0)
})
