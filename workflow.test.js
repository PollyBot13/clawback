import test from 'node:test'
import assert from 'node:assert/strict'
import {mkdtempSync,rmSync} from 'node:fs'
import {join} from 'node:path'
import {tmpdir} from 'node:os'
import {desk} from './template/plugin/queue.js'
import {leads,protections,recommendedLead} from './template/plugin/workflow.js'
import plugin from './template/plugin/index.js'

const repo='example/desk', opts={repo}, head='c'.repeat(40)
const key=repo+'#1', base={key,version:1}
const item={number:1,title:'Example',body:'PR #23',labels:[],state:'open',updated_at:'2026-01-01',created_at:'2025-01-01'}
const pull={number:23,title:'Fix',body:'Example',base:{repo:{full_name:repo},ref:'main',sha:'b'.repeat(40)},head:{sha:head},changed_files:1,state:'open'}
const change={action:'Review patch',pr:23,head,verdict:'Covers the need',reason:'Observed the selection marker.',next:'Verify after merge.',due:'2027-01-01'}
const close={action:'Propose closure',category:'Not planned',reason:'Outside project scope',reply:'Thanks, this falls outside the supported scope.'}
const feed=(issue=item,patch=pull)=>async path=>{
  if(path.startsWith('search/issues?'))return {items:[issue],total_count:1}
  if(path.endsWith('/issues/1'))return issue
  if(path.endsWith('/pulls/23'))return patch
  if(path.endsWith('/files?per_page=100'))return [{filename:'select.ts',patch:'+ selection',additions:1,deletions:0}]
  if(path.endsWith('/issues/8'))return {...issue,number:8}
  if(path.endsWith('/commits/main'))return {sha:head}
  if(path==='repos/'+repo)return {default_branch:'main'}
  throw Error('Unexpected request: '+path)
}
async function fixture(t,p=item){
  const dir=mkdtempSync(join(tmpdir(),'clawback-flow-'))
  const a=desk(dir)
  t.after(()=>{a.close();rmSync(dir,{recursive:true})})
  await a.load(opts,feed(p))
  return {a,dir}
}
test('candidate PRs come from same-repo evidence, not generated prose',()=>{
  const p={...item,comments:[{text:'https://github.com/else/desk/pull/42 and https://github.com/example/desk/pull/86',url:'source'}],repo,id:1}
  assert.deepEqual(leads(p).map(c=>c.id),[86,23])
  assert.equal(recommendedLead({packet:p,proposal:{action:'Review patch',source:'source'}}).id,86)
  assert.deepEqual(protections({locked:true,title:'Security and screen-reader support'}),['Locked discussion','Accessibility','Security'])
})
test('opening a PR is read-only; an old review is resumable and not a verdict',async t=>{
  const {a,dir}=await fixture(t)
  a.change('decision',{...base,action:'Review patch',reason:'Check focus.'})
  const b=desk(dir)
  t.after(()=>b.close())
  const {followUp,inbox}=b.list()
  assert.equal(inbox.length,0)
  assert.equal(followUp[0].task.pr,23)
  assert.equal(followUp[0].task.type,'review')
  const r={...base,version:2,pr:23}
  const {patch}=await b.review(r,feed())
  assert.equal(patch.files[0].name,'select.ts')
  assert.equal(b.list().history.length,1)
  await assert.rejects(b.record({...r,...change},feed()),/existing decision/)
  const decided=await b.record({...r,...change,revise:true},feed())
  assert.equal(decided.decision.patch.head,head)
  const after=a.list()
  assert.equal(after.history.length,2)
  assert.equal(after.followUp[0].task.type,'check')
  assert.equal(after.history[1].superseded,true)
  assert.equal(after.history[1].decision.reason,'Check focus.')
  await assert.rejects(a.record({...r,...change,revise:true},feed()),/changed/)
  await assert.rejects(a.reconcile({key,version:3},feed()),/Still open/)
  await a.reconcile({key,version:3},feed({...item,state:'closed',closed_at:'2026-12-01'}))
  assert.equal(b.list().followUp.length,0)
  assert.equal(b.list().history[0].receipt.state,'Observed closed on GitHub')
})
test('no verdict for guessed PR, changed issue, uninspected or moved patch',async t=>{
  const {a}=await fixture(t)
  const input={...base,...change}
  await assert.rejects(a.review({...base,pr:42},feed()),/referenced/)
  await assert.rejects(a.record(input,feed()),/changed/)
  await a.review(input,feed())
  await assert.rejects(a.record(input,feed({...item,updated_at:'2026-02-02'})),/Issue changed/)
  await assert.rejects(a.record(input,feed(item,{...pull,head:{sha:'d'.repeat(40)}})),/Patch changed/)
  await assert.rejects(a.record(input,feed(item,{...pull,merged_at:'today'})),/Patch changed/)
  const stale=await a.review({...input,refresh:true},async()=>{throw Error('limit')})
  assert.equal(stale.warning,'limit')
  assert.equal(a.list().history.length,0)
})
test('do not mix patch revisions while fetching files',async t=>{
  const {a}=await fixture(t)
  let calls=0
  await assert.rejects(a.review({...base,pr:23},async path=>{
    if(path.endsWith('/23')&&++calls>1)return {...pull,head:{sha:'e'.repeat(40)}}
    return feed()(path)
  }),/moved/)
})
test('old closure proposals with a missing category need a new decision, not a fabricated reason',async t=>{
  const {a}=await fixture(t)
  a.change('proposal',{...base,action:'Keep open',reason:'Still relevant',source:'https://github.com/'+repo+'/issues/1'})
  a.change('decision',{...base,version:2,action:'Propose closure',reason:'Still relevant'})
  const result=a.list()
  assert.equal(result.inbox.length,0)
  assert.equal(result.followUp[0].task.type,'repair')
  const input={...base,version:3,...close,revise:true}
  await assert.rejects(a.record({...input,reason:' STILL  relevant '},feed()),/different choice/)
  await a.record(input,feed())
  assert.equal(a.list().history[1].decision.reason,'Still relevant')
  assert.equal(a.list().followUp[0].task.type,'preview')
})
test('draft per alternative, no reuse of text, reject stale writes',async t=>{
  const {a}=await fixture(t)
  a.draft({...base,...close})
  const ask={key,version:2,action:'Request evidence',reason:'Missing control',reply:'What happens without the option?'}
  assert.throws(()=>a.draft({...ask,reply:close.reply}),/different choice/)
  a.draft(ask)
  assert.equal(a.list().inbox[0].drafts['Not planned'].reason,close.reason)
  assert.throws(()=>a.draft(ask),/Decision changed/)
  await assert.rejects(a.record({...ask,version:3},feed()),/next check/)
  await assert.rejects(a.record({...ask,version:3,next:'Check replies'},feed()),/date/)
})
for(const [category,evidence] of Object.entries({'Not planned':'','Fixed on main':'commit/'+head,'Duplicate':'issues/8','Solved differently':'pull/23','No longer applicable':'issues/1#issuecomment-567'})){
  test('closure proposal stays unsent: '+category,async t=>{
    const {a}=await fixture(t)
    const input={...base,...close,category}
    if(evidence)await assert.rejects(a.record(input,feed()),/supporting/)
    const r=await a.record({...input,evidence:evidence?'https://github.com/'+repo+'/'+evidence:''},feed())
    assert.equal(r.decision.category,category)
    assert.equal(r.decision.reply,close.reply)
    assert.equal(a.list().followUp.length,1)
    assert.equal(a.list().inbox.length,0)
    assert.equal(r.receipt,undefined)
  })
}
test('protected issues, missing evidence, wrong main SHA, and self-duplicates are blocked',async t=>{
  const {a}=await fixture(t)
  await assert.rejects(a.record({...base,...close,category:''},feed()),/Select why/)
  const evidence='https://github.com/'+repo+'/'
  await assert.rejects(a.record({...base,...close,category:'Fixed on main',evidence:evidence+'commit/'+'a'.repeat(40)},feed()),/tip/)
  await assert.rejects(a.record({...base,...close,category:'Duplicate',evidence:evidence+'issues/1'},feed()),/different issue/)
  const {a:b}=await fixture(t,{...item,labels:[{name:'accessibility'}]})
  await assert.rejects(b.record({...base,...close},feed()),/Protected/)
  assert.throws(()=>b.draft({...base,...close}),/Protected/)
})
test('refill past unchanged decisions; route fresh evidence back to reviewer with history',async t=>{
  const {a}=await fixture(t)
  await a.record({...base,...close},feed())
  const opts1={repo,limit:1}
  const state=await a.load(opts1,async path=>({items:[path.endsWith('page=1')?item:{...item,number:2}],total_count:2}))
  assert.equal(state.inbox[0].packet.id,2)
  assert.equal(state.followUp[0].packet.id,1)
  const result=await a.load(opts,feed({...item,updated_at:'2026-03-03'}))
  assert.equal(result.inbox[0].packet.id,1)
  assert.equal(result.history[0].decision.reason,close.reason)
  assert.equal(result.inbox[0].prior.length,1)
})
test('agent and dashboard share the same register; no agent decision tool',async t=>{
  const dir=mkdtempSync(join(tmpdir(),'clawback-api-'))
  t.after(()=>rmSync(dir,{recursive:true}))
  const db=desk(join(dir,'clawback'))
  await db.load(opts,feed())
  db.close()
  const tools={},methods={}
  plugin.register({runtime:{state:{resolveStateDir:()=>dir}},registerTool:t=>tools[t.name]=t,
    registerGatewayMethod:(name,fn,opts)=>methods[name]={fn,opts}})
  assert.equal(methods['clawback.record'].opts.scope,'operator.write')
  assert.equal(methods['clawback.recall'].opts.scope,'operator.read')
  assert.deepEqual(Object.keys(tools),['clawback_queue','clawback_propose','clawback_review','clawback_recall','clawback_link_pr','clawback_unlock_code'])
  await tools.clawback_propose.execute('1',{...base,action:'Keep open',source:'https://github.com/'+repo+'/issues/1',reason:'Needs proof',gap:'Test missing'})
  const call=async(name,params)=>{
    let reply
    await methods[name].fn({params,respond:(...args)=>{reply=args}})
    return reply
  }
  assert.equal((await call('clawback.queue',{}))[1].inbox[0].proposal.gap,'Test missing')
  assert.equal((await call('clawback.record',{key,version:2,...close,reason:'Needs proof'}))[0],false)
  assert.equal((await call('clawback.record',{key,version:2,action:'Keep open',reason:'Needs proof',next:'Verify',due:'2026-12-25'}))[0],true)
  const response=await tools.clawback_queue.execute('2',{})
  assert.equal(JSON.parse(response.content[0].text).followUp.length,1)
})
test('a review guide is pinned to paths and revisions; it cannot change the decision',async t=>{
  const {a}=await fixture(t)
  const input={...base,pr:23}
  const {patch}=await a.review(input,feed())
  const note={need:'Selection',file:'select.ts',observation:'Marker changed',test:'Arrow down'}
  const attach=checks=>a.annotate({...input,head:patch.head,base:patch.base,checks})
  assert.throws(()=>attach([{...note,file:'missing.ts'}]),/visible patch/)
  attach([note])
  const same=await a.review({...input,refresh:true},feed())
  assert.deepEqual(same.patch.checks,[note])
  const moved=await a.review({...input,refresh:true},feed(item,{...pull,head:{sha:'f'.repeat(40)}}))
  assert.equal(moved.patch.checks,undefined)
  assert.throws(()=>attach([note]),/Refresh/)
  assert.equal(a.list().history.length,0)
})
test('a descriptive PR reference resolves the cited lead, ambiguous sources do not pick the first',()=>{
  const packet={...item,id:1,repo,comments:[{text:'I opened a PR that adds a new mode: #36',url:'source'}]}
  const proposal={action:'Review patch',source:'source'}
  assert.equal(recommendedLead({packet,proposal}).id,36)
  packet.comments[0].text+=' or PR #98'
  assert.equal(recommendedLead({packet,proposal}),null)
})
test('a later viewer refreshing the base cannot validate a verdict from an older base',async t=>{
  const {a}=await fixture(t)
  const input={...base,...change,base:pull.base.sha}
  await a.review(input,feed())
  const newer=feed(item,{...pull,base:{...pull.base,sha:'a'.repeat(40)}})
  await a.review({...input,refresh:true},newer)
  await assert.rejects(a.record(input,newer),/Patch changed/)
})
