import test from 'node:test'
import assert from 'node:assert/strict'
import {demo,register,validate} from './desk.js'
import {draft} from './choices.js'
import {check} from './investigate.js'
const plan=()=>({question:'Style?',reason:'Shared design',exceptions:'Focus',rows:demo.items.map(i=>{
  const action=i.protected?'Untouched':'Close'
  return {id:i.id,action,reply:draft(i,action)}
})})
for(const [name,mutate] of Object.entries({
  protected:p=>p.rows[5].action='Close',
  hidden:p=>p.rows[5].reply='hidden',
  missing:p=>p.rows.pop(),
  duplicate:p=>p.rows[2]=p.rows[1],
  blank:p=>p.rows[0].reply=' ',
  invalid:p=>p.rows[0].action='Merge'
})){
  test('reject '+name,()=>{const p=plan();mutate(p);assert.throws(()=>validate(demo,p))})
}
test('live preview never closes',()=>assert.throws(()=>validate({...demo,mode:'preview'},plan())))
test('AI requires reasons and respects protected items',()=>{
  const p=plan()
  assert.throws(()=>check(demo,p))
  for(const row of p.rows) row.why='Test'
  check(demo,p)
  p.rows[5].action='Close'
  assert.throws(()=>check(demo,p))
})
test('one confirmation wins; retry touches blocked row only',()=>{
  const db=register(':memory:')
  const id=db.save(demo,plan())
  assert.throws(()=>db.save(demo,plan()))
  db.run(id,true)
  assert.equal(db.history()[0].receipts[4].status,'Blocked')
  db.run(id);db.run(id)
  assert.deepEqual(db.history()[0].receipts.map(r=>r.attempts),[1,1,1,1,2])
  db.close()
})
import {parseLines} from './investigate.js'
test('model lines preserve protected action, omissions fail closed',()=>{
  const text=['Question|Style?','Reason|Shared','Exceptions|Tab',...plan().rows.map(r=>[r.id,r.action,'Because'].join('|'))].join('\n')
  check(demo,parseLines(text))
  assert.throws(()=>check(demo,parseLines(text.replace('6|Untouched','6|Close'))))
  assert.throws(()=>check(demo,parseLines(text.split('\n').slice(0,-1).join('\n'))))
})
test('excluded proposal has no receipt',()=>{
  const db=register(':memory:')
  const p=plan()
  p.rows[1]={id:2,action:'Untouched',reply:''}
  db.save(demo,p)
  assert.deepEqual(db.history()[0].receipts.map(r=>r.item),[1,3,4,5])
  db.close()
})
test('new samples do not overwrite previous repository evidence',()=>{
  const db=register(':memory:')
  const a={...demo,mode:'preview',repo:'example/first'}
  const b={...a,repo:'example/second'}
  const key=db.remember(a)
  assert.notEqual(key,db.remember(b))
  assert.equal(db.remember(a),key)
  assert.deepEqual(db.lookup(key),a)
  db.close()
})
test('repeat sandbox is a separate decision and preserves prior receipts',()=>{
  const db=register(':memory:')
  const id=db.save(demo,plan())
  db.run(id,true)
  const next=db.save({...demo,round:id},plan())
  db.run(next)
  assert.deepEqual(db.history().map(d=>d.receipts.at(-1).status),['Simulated','Blocked'])
  db.close()
})
test('public reply drafts do not presume a button or design policy',()=>{
  for(const action of ['Review','Ask']) assert.doesNotMatch(draft({title:'Parser'},action),/button|shared component|usability/)
})
test('closure proposals require an explanation and never execute',()=>{
  const db=register(':memory:')
  const packet={...demo,mode:'preview'}
  const p=plan()
  p.rows=p.rows.map(({id})=>({id,action:'Untouched',reply:''}))
  const action='Propose closure'
  p.rows[0]={id:1,action,reply:draft(packet.items[0],action)}
  assert.throws(()=>db.save(packet,p))
  p.rows[0].reply+='the feature already shipped.'
  const id=db.save(packet,p)
  db.run(id);db.run(id)
  const [receipt]=db.history()[0].receipts
  assert.equal(receipt.status,'Preview only')
  assert.equal(receipt.attempts,0)
  db.close()
})
