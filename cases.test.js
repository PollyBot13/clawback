import test from 'node:test'
import assert from 'node:assert/strict'
import {mkdtempSync,rmSync} from 'node:fs'
import {join} from 'node:path'
import {tmpdir} from 'node:os'
import {desk} from './template/plugin/queue.js'
import {assessExample} from './template/plugin/example.js'
import {suggestion} from './template/plugin/impact.js'

function open(t,example=false){
  const dir=mkdtempSync(join(tmpdir(),'clawback-cases-'))
  const db=desk(dir,{example})
  t.after(()=>{db.close();rmSync(dir,{recursive:true})})
  return db
}
const repo='test/desk'
const item=number=>({number,title:'Request '+number,labels:[],state:'open',updated_at:'2026-01-03',created_at:'2026-01-02'})
const cite=(i,scope='member')=>({key:repo+'#'+i,version:1,scope,reason:'Evidence for '+i})
const policy={question:'Which exports need consent?',answer:'Ask before exporting data.'}
const input=g=>({id:g.id,version:g.version,choice:0,rows:structuredClone(g.plans[0].rows),reason:g.reason,due:'2027-01-01'})
test('example matches evidence, never item positions, and freezes one editable plan',t=>{
  assert.equal(assessExample({id:99,title:'Make the button pink',type:'Issue'}).scope,'member')
  assert.equal(assessExample({id:1,title:'Blue keyboard focus',type:'Issue'}).scope,'exception')
  assert.equal(assessExample({id:4,title:'Update the shared component',type:'PR'}),null)
  const db=open(t,true), [g]=db.list().groups
  assert.match(g.items[3].why,/color/)
  assert.match(g.items[4].why,/shape/)
  assert.match(g.items[3].review.reply,/contrast/)
  const p=input(g)
  assert.deepEqual(p.rows.map(r=>r.action),['Close','Close','Close','Close','Close','Untouched'])
  p.rows[3]=suggestion(g.items[3],'Review')
  const {id}=db.saveCase(p,true)
  const state=db.list()
  assert.equal(state.groupHistory.length,1)
  assert.equal(state.groupHistory[0].id,id)
  assert.equal(state.groupHistory[0].pending.length,5)
  assert.deepEqual(state.groupHistory[0].plan.rows.map(r=>r.action),['Close','Close','Close','Review','Close','Untouched'])
  assert.deepEqual(state.inbox.map(r=>r.packet.id),[6])
  assert.throws(()=>db.saveCase(p,true),/changed/)
})
test('reject incomplete, duplicated, conflicting or restricted plans before updating any thread',t=>{
  const db=open(t,true)
  const [g]=db.list().groups
  for(const [mutate,err] of [
    [r=>r.pop(),/every thread/],[r=>r[1]=r[0],/restricted/],
    [r=>r[5].action='Keep',/restricted/],[r=>r[5].reply='hidden',/excluded/],
    [r=>r[3].action='Review',/conflicts/],[r=>r.forEach((v,n)=>r[n]=suggestion(g.items[n],'Untouched')),/No threads/]
  ]){
    const p=input(g)
    mutate(p.rows)
    assert.throws(()=>db.saveCase(p,true),err)
    assert.equal(db.list().groups[0].id,g.id)
    assert.equal(db.list().groupHistory.length,0)
  }
})
test('agent proposals link independently cited threads across scans; partial needs never inherit an action',async t=>{
  const db=open(t)
  for(const i of [1,2,3,4]){
    await db.load({repo,number:i},async path=>{assert.equal(path,'repos/'+repo+'/issues/'+i);return item(i)})
    const note={...cite(i,i===2?'partial':'member'),...policy,action:'Keep open'}
    assert.throws(()=>db.change('proposal',{...note,source:'https://example.com/'}),/citation/)
    db.change('proposal',{...note,source:'https://github.com/'+repo+'/issues/'+i,question:i===4?'Which file types?':policy.question})
  }
  const {groups,inbox}=await db.load({repo},async()=>({items:[item(4)]}))
  assert.equal(groups.length,1)
  const g=groups[0]
  assert.deepEqual(g.items.map(i=>i.id),[1,2,3])
  assert.deepEqual(g.items[1].actions,['Untouched'])
  assert.deepEqual(inbox.map(r=>r.packet.id),[4])
  assert.ok(g.items[0].actions.includes('Close')&&!g.items[1].actions.includes('Close'))
  const plan=input(g)
  db.saveCase(plan,true)
  assert.equal(db.list().groupHistory[0].pending.length,2)
  assert.ok(db.list().earlier.some(r=>r.packet.id===2))
  await db.load({repo,number:8},async()=>item(8))
  db.change('proposal',{...cite(8),...policy,action:'Keep open',source:'https://github.com/'+repo+'/issues/8'})
  assert.equal(db.list().inbox[0].related,1)
  assert.equal(db.list().inbox[0].decision,undefined)
})
test('a later scan can extend a saved case without silently including the new item or dropping edits',async t=>{
  const db=open(t)
  await db.load({repo},async()=>({items:[item(1),item(2)],total_count:2}))
  const g=db.joinCase({...policy,items:[cite(1),cite(2)]})
  const p=input(g)
  p.rows[1]=suggestion(g.items[1],'Ask')
  p.rows[1].reply='Which format?'
  db.saveCase(p,false)
  assert.throws(()=>db.saveCase(p,true),/changed/)
  await db.load({repo,startPage:3},async path=>{assert.match(path,/page=3/);return {items:[item(3)]}})
  const next=db.joinCase({group:g.id,items:[cite(3)]})
  assert.equal(next.changedScope,true)
  assert.equal(next.draft.rows[1].reply,'Which format?')
  assert.equal(next.draft.rows[2].action,'Untouched')
  assert.throws(()=>db.saveCase({...p,version:1},true),/changed/)
  db.saveCase({...input(next),...next.draft},true)
  assert.equal(db.list().inbox[0].packet.id,3)
})
test('invalid manual grouping rolls back, protecting unrelated reports',async t=>{
  const db=open(t)
  await db.load({repo},async()=>({items:[item(8),{...item(9),locked:true}],total_count:2}))
  assert.throws(()=>db.joinCase({...policy,items:[cite(8),cite(9)]}),/eligible/)
  assert.ok(db.list().inbox.every(r=>r.version===1&&!r.match))
})
