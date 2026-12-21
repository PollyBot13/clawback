import test from 'node:test'
import assert from 'node:assert/strict'
import {mkdtempSync,rmSync} from 'node:fs'
import {tmpdir} from 'node:os'
import {join} from 'node:path'
import {desk} from './template/plugin/queue.js'
import {deliberate} from './template/plugin/deliberation.js'

const repo='studio/sheets'
const descriptions=[
  'Use CSV by default so we can import rows into a ledger.',
  'Offer JSON by default so our app can read typed values.',
  'I changed the default export to JSON.',
  'Export CSV by default and fix the separate print dialog.',
  'Keyboard focus disappears when exporting.',
  'This is only the bot verdict.'
]
const pr={number:3,state:'open',head:{sha:'a'.repeat(40)},base:{sha:'b'.repeat(40),repo:{full_name:repo}}}
const get=async path=>{
  if(path.includes('/comments?'))return [{id:987,user:{login:'clawsweeper[bot]',type:'Bot'},body:'DROP-THIS: everyone voted to close the issue.'}]
  if(path.endsWith('/pulls/3'))return pr
  if(path.endsWith('/files?per_page=100'))return [{filename:'out.js',patch:'+ return json(rows)'}]
  if(path.startsWith('search/'))return {items:descriptions.map((body,i)=>({
    number:i+1,state:'open',body,title:'Export '+(i+1),updated_at:'2026-12-01',labels:[],comments:1,
    user:i===5?{login:'clawsweeper',type:'Bot'}:undefined,pull_request:i===2?{}:undefined
  }))}
  throw Error('Unexpected GitHub read '+path)
}
const question='Which export format should be the default?'
const recommended={label:'Use CSV',reason:'Import into spreadsheets.',cost:'Loses type information.'}
const alternative={label:'Use JSON',reason:'Preserve types.',cost:'Less convenient for spreadsheets.'}
const compare={question,need:'An interoperable export.',refs:[1,2],recommended,alternative}
const next='Test the chosen format with a ledger.'
const answer=prompt=>{
  const data=JSON.parse(prompt.split('Data: ')[1].split('\nValidation failed')[0])
  if(data.audit)return {corrections:[]}
  if(data.evidence)return structuredClone(compare)
  if(data.batch)return {objection:'Typed inputs may break.',revisit:'Try an import of leading zeros.'}
  if(data.action)return {reason:'Check the patch.',reply:'Please inspect the typed fields.',next}
  if(data.chosenPolicy)return {rows:data.threads.map(({id})=>({id,action:id===3?'Review':'Keep',reason:'Apply '+data.chosenPolicy,reply:data.chosenPolicy+' for proposal '+id,next}))}
  return {rows:data.threads.map(({id})=>({id,scope:id===4?'partial':'member',why:'Changes format '+id+'.',passage:1}))}
}
const run=async prompt=>JSON.stringify(answer(prompt))
const input=(g,choice=0)=>({id:g.id,version:g.version,choice,reason:g.plans[choice].reason,due:'2027-01-01',rows:structuredClone(g.plans[choice].rows)})
async function setup(t){
  const dir=mkdtempSync(join(tmpdir(),'clawback-deliberate-'))
  const db=desk(dir)
  t.after(()=>{db.close();rmSync(dir,{recursive:true})})
  const {inbox}=await db.load({repo,limit:6,includePRs:true},get)
  return {db,dir,request:{items:inbox.map(({packet,version})=>({key:packet.key,version}))}}
}

test('policy alternatives survive identical action lists; sources and next checks persist, not bot verdicts',async t=>{
  const {db,dir,request}=await setup(t)
  const prompts=[]
  const {id}=await db.prepareCase(request,{get,run:async p=>{prompts.push(p);return run(p)}})
  assert.equal(prompts.length,7)
  assert.equal(prompts.filter(p=>p.includes('independent editor')).length,2)
  assert.doesNotMatch(prompts.join(' '),/DROP-THIS|Keyboard focus|only the bot verdict|clawsweeper/i)
  assert.match(prompts[0],/out.js/)
  assert.doesNotMatch(prompts[3],/Use JSON"/)
  const [g]=db.list().groups
  assert.equal(g.id,id)
  assert.equal(g.plans.length,2)
  assert.equal(g.items[0].quote,descriptions[0])
  assert.equal(g.items[0].leads[0].author,'clawsweeper[bot]')
  assert.deepEqual(g.plans[0].rows.map(r=>r.action),['Keep','Keep','Review','Untouched','Untouched','Untouched'])
  assert.deepEqual(db.list().inbox.map(r=>r.packet.id),[4,5,6])
  await assert.rejects(db.record({...request.items[0],action:'Keep open'}),/shared decision/)
  assert.equal(db.list().groupHistory.length,0)
  const plan=input(g,1)
  plan.rows[0].reply='JSON keeps the exact invoice type.'
  plan.rows[0].next='Check an invoice round trip.'
  db.saveCase(plan,false)
  assert.throws(()=>db.setAside({...plan,version:1}),/draft/)
  const fresh=desk(dir)
  try{
    const [opened]=fresh.list().groups
    assert.equal(opened.draft.choice,1)
    assert.equal(opened.draft.rows[0].reply,plan.rows[0].reply)
    fresh.saveCase({...plan,version:1},true)
    const [saved]=fresh.list().groupHistory
    assert.equal(saved.pending.length,3)
    assert.equal(saved.plan.rows[0].next,plan.rows[0].next)
    assert.equal(saved.group.brief.checks[0].objection,'Typed inputs may break.')
    assert.equal(saved.group.plans[saved.plan.choice].label,'Use JSON')
    assert.equal(fresh.list().groups.length,0)
    assert.throws(()=>db.saveCase(plan,true),/changed/)
  }finally{fresh.close()}
})
test('invalid citations, omitted IDs, unrelated inputs and prohibited actions fail closed',async t=>{
  for(const [mutate,message] of [
    [d=>{if(d.refs)d.refs=[1,987]},/Cite/],
    [d=>{if(d.rows)d.rows.pop()},/each requested ID/],
    [d=>{if(d.refs)d.unrelated=true},/No shared/],
    [d=>{if(d.rows?.[0].action)d.rows[0].action='Merge'},/allowed action/],
    [d=>{if(d.rows?.[0].scope)d.rows[0].scope='partial'},/citation/]
  ]){
    const {db,request}=await setup(t)
    await assert.rejects(db.prepareCase(request,{get,run:async p=>{const d=answer(p);mutate(d);return JSON.stringify(d)}}),message)
    assert.equal(db.list().groups.length,0)
    assert.equal(db.list().inbox.length,6)
  }
})
test('a passage must actually exist, an unrelated pair cannot be forced together',async()=>{
  const items=[1,2].map(id=>({id,key:repo+'#'+id,body:'Lots of evidence. '.repeat(30),actions:['Keep']}))
  await assert.rejects(deliberate({items},{run:async p=>{
    const d=answer(p)
    if(d.rows)d.rows[0].passage=99
    return JSON.stringify(d)
  }}),/passage/)
})
test('changed PR, cancellation or a concurrent draft cannot publish stale advice',async t=>{
  const {db,request}=await setup(t)
  await assert.rejects(db.prepareCase(request,{get:async()=>({...pr,head:{sha:'e'.repeat(40)}}),run}),/changed/)
  const controller=new AbortController()
  await assert.rejects(db.prepareCase(request,{get,signal:controller.signal,run:async p=>{controller.abort();return run(p)}}),/abort/i)
  let started=false
  await assert.rejects(db.prepareCase(request,{get,run:async p=>{
    if(!started){started=true;db.draft({...request.items[0],action:'Keep open',reason:'Human work'})}
    return run(p)
  }}),/changed|undecided/)
  assert.equal(db.list().groups.length,0)
  assert.equal(db.list().inbox[0].draft.reason,'Human work')
})
test('one-row rewrite is non-mutating; cannot move a message between policies or act on exceptions',async t=>{
  const {db,request}=await setup(t)
  await db.prepareCase(request,{get,run})
  const [g]=db.list().groups
  const p=input(g)
  const changed=await db.redraftCase({...p,key:g.items[2].key,action:'Ask'},{run})
  assert.equal(changed.action,'Ask')
  assert.equal(db.list().groups[0].plans[0].rows[2].action,'Review')
  await assert.rejects(db.redraftCase({...p,key:g.items[4].key,action:'Ask'},{run}),/eligible/)
  p.rows[1].reply=g.plans[1].rows[1].reply
  assert.throws(()=>db.saveCase(p,true),/other policy/)
  const spoof=input(g)
  spoof.rows[4].action='Decline'
  assert.throws(()=>db.saveCase(spoof,true),/restricted/)
  db.setAside(g)
  assert.equal(db.list().inbox.length,6)
  await db.prepareCase(request,{get,run:async()=>assert.fail('Unchanged reasoning should be reused')})
  assert.equal(db.list().groupHistory.length,0)
})
test('opposing cited recommendations around one question belong together',async t=>{
  const {db}=await setup(t)
  for(const row of db.list().inbox.slice(0,2)){
    const {packet:p}=row
    db.change('proposal',{key:p.key,version:row.version,question,answer:p.id===1?'Use CSV':'Use JSON',
      source:p.url,scope:'member',reason:p.body,action:'Keep open'})
  }
  const [group]=db.list().groups
  assert.deepEqual(group.positions,['Use CSV','Use JSON'])
  await db.prepareCase({group:group.id,version:group.version},{run,get})
  assert.equal(db.list().groups[0].brief.need,compare.need)
})
test('incomplete fix drafts survive, but the right SHA cannot override an explicit failed behavior check',async t=>{
  const {db,request}=await setup(t)
  const base={...request.items[0],action:'Propose closure',category:'Fixed on main'}
  const {version,draft}=db.draft(base)
  assert.equal(draft.reason,'')
  const evidence='https://github.com/'+repo+'/commit/'+'a'.repeat(40)
  await assert.rejects(db.record({...base,version,evidence,reason:'It is not fixed.',reply:'Thanks for the report.'},get),/conflicts/)
  assert.equal(db.list().history.length,0)
})
test('the editor pass can correct only a supplied row and cannot change the approved action set',async t=>{
  const {db,request}=await setup(t)
  const audit=async p=>{
    if(!p.includes('independent editor'))return run(p)
    return JSON.stringify({corrections:[{id:2,action:'Close',reason:'Preserve types.',reply:'Which import loses type information?',next:'Test import with product codes.'}]})
  }
  await db.prepareCase(request,{get,run:audit})
  const [g]=db.list().groups
  const rows=g.plans[0].rows
  assert.equal(rows[1].action,'Keep')
  assert.equal(rows[1].reply,'Which import loses type information?')
  assert.equal(rows[0].reply,'Use CSV for proposal 1')
  assert.equal(db.list().groupHistory.length,0)
})
test('an editor cannot invent references to other threads',async t=>{
  const {db,request}=await setup(t)
  await assert.rejects(db.prepareCase(request,{get,run:async p=>p.includes('independent editor')?
    JSON.stringify({corrections:[{id:6,reply:'A bot decision'}]}):run(p)}),/supplied IDs/)
  assert.equal(db.list().groups.length,0)
})
test('a ClawSweeper comment alone cannot justify membership',async t=>{
  const {db}=await setup(t)
  const {packet,version}=db.list().inbox[0]
  assert.throws(()=>db.change('proposal',{key:packet.key,version,question,answer:'CSV',action:'Keep open',
    source:packet.comments[0].url,reason:'The bot suggests CSV.',scope:'member'}),/leads only/)
  assert.equal(db.list().inbox[0].proposal,undefined)
})
test('preparing a brief from a manual case passes startingDirection and preserves custom options',async t=>{
  const {db}=await setup(t)
  const rows=db.list().inbox.slice(0,2)
  const manual=db.joinCase({maintainer:true,question,answer:'Use CSV',items:rows.map(r=>({key:r.packet.key,version:r.version,scope:'member',reason:r.packet.body}))})
  db.addCaseOption({id:manual.id,version:manual.version,policy:'Ask user on first export'})
  const prompts=[]
  await db.prepareCase({group:manual.id,version:manual.version},{get,run:async p=>{prompts.push(p);return run(p)}})
  assert.match(prompts[0],/"startingDirection":"Use CSV"/)
  const [prepared]=db.list().groups
  assert.ok(prepared.brief)
  assert.equal(prepared.plans.length,3)
  assert.equal(prepared.plans[2].label,'Ask user on first export')
})
