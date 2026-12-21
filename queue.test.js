import test from 'node:test'
import assert from 'node:assert/strict'
import {mkdtempSync,rmSync} from 'node:fs'
import {join} from 'node:path'
import {tmpdir} from 'node:os'
import {desk,scan} from './template/plugin/queue.js'
const item={number:1,title:'Example',state:'open',labels:[],updated_at:'2026-01-01',locked:false}
const options={repo:'test/example'}
const feed=(row=item)=>async()=>({items:[row]})
test('issue search defaults to two oldest and supports activity order',async()=>{
  for(const [order,sort,direction] of [[undefined,'created','asc'],['active','updated','desc'],['quiet','updated','asc'],['newest','created','desc']]){
    await scan({...options,order},async path=>{
      const q=new URLSearchParams(path.split('?')[1])
      assert.match(q.get('q'),/is:issue/)
      assert.deepEqual(['sort','order','per_page'].map(k=>q.get(k)),[sort,direction,'2'])
      return {items:[item]}
    })
  }
  await assert.rejects(scan({...options,limit:11},feed()))
})
test('draft handoff, citations, stale and duplicate saves, retained history',async t=>{
  const dir=mkdtempSync(join(tmpdir(),'desk-'))
  const a=desk(dir),b=desk(dir)
  t.after(()=>{a.close();b.close();rmSync(dir,{recursive:true})})
  const {packet}= (await a.load(options,feed())).items[0]
  const input={key:packet.key,action:'Propose closure',reason:'Superseded',version:1}
  assert.throws(()=>a.change('proposal',input))
  a.change('proposal',{...input,source:packet.url})
  a.change('draft',{...input,version:2})
  assert.equal(b.list().items[0].draft.reason,input.reason)
  assert.throws(()=>b.change('draft',input))
  b.change('decision',{...input,version:3})
  assert.throws(()=>a.change('decision',{...input,version:4}))
  const next=await a.load(options,feed({...item,title:'Accessibility',updated_at:'2026-02-01'}))
  assert.equal(next.history.length,1)
  assert.equal(next.items[0].proposal,undefined)
  assert.throws(()=>a.change('decision',{...input,version:5}),/Protected/)
})
