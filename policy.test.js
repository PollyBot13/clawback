import test from 'node:test'
import assert from 'node:assert/strict'
import {mkdtempSync,rmSync} from 'node:fs'
import {join} from 'node:path'
import {tmpdir} from 'node:os'
import {desk} from './template/plugin/queue.js'
import {privateReader} from './template/plugin/private.js'

const policy='Require a stable job ID. Ask the operator before retrying.'
function fixture(t,opts={practice:true}){
  const dir=mkdtempSync(join(tmpdir(),'clawback-custom-'))
  let db=desk(dir,opts)
  t.after(()=>{db.close();rmSync(dir,{recursive:true})})
  return {db,restart(){db.close();db=desk(dir,opts);return db}}
}
function model(prompt){
  const d=JSON.parse(prompt.split('Data: ')[1].split('\nValidation failed')[0])
  if(d.proposedPolicy)return {caseFor:'A stable ID could limit duplicate deliveries.',advice:'Revise',reason:'A stable ID helps, but an operator may be asleep.',cost:'Overnight delays.',objection:'Late reports.',revisit:'Simulate a lost receipt.',refs:d.evidence.slice(0,2).map(i=>i.id)}
  if(d.audit)return {corrections:[]}
  return {rows:d.threads.map(({id,type})=>({id,action:type==='PR'?'Review':'Ask',reason:'Check the ID.',reply:'Can we compare attempt '+id+' with the original?',next:'Check for duplicate receipts.'}))}
}
const run=async p=>JSON.stringify(model(p))
const proposal=g=>({id:g.id,version:g.version,policy})
function payload(g,choice){
  const p=g.plans[choice]
  return {maintainer:true,id:g.id,version:g.version,policyId:p.evaluation?.id,choice,rows:structuredClone(p.rows),answer:p.label,reason:p.reason,due:'2027-01-01'}
}

test('evaluating a policy adds a reviewed option, not a decision, and preserves the human wording and edits',async t=>{
  const {db,restart}=fixture(t)
  const g=db.list().groups[1],prompts=[]
  const result=await db.evaluateCase(proposal(g),{run:async p=>{prompts.push(p);return run(p)}})
  assert.equal(prompts.length,4)
  assert.match(prompts[1],/fact-check/)
  assert.match(prompts[3],/independent editor/)
  assert.match(prompts[3],/newly generated ID/)
  for(const p of prompts){
    assert.ok(p.includes(policy))
    assert.doesNotMatch(p,/Tab skips|Keyboard focus/)
  }
  assert.equal(result.choice,2)
  assert.deepEqual(result.plans.slice(0,2),g.plans)
  const option=result.plans[2]
  assert.equal(option.label,policy)
  assert.deepEqual(option.rows.map(r=>r.action),['Ask','Review','Untouched'])
  assert.deepEqual(option.evaluation.citations,[21,22])
  assert.equal(option.evaluation.advice,'Revise')
  assert.notEqual(option.reason,option.evaluation.assessment)
  const redrafted=await db.redraftCase({...proposal(g),key:g.items[1].key,choice:result.choice,action:'Ask'},{run:async prompt=>{
    assert.ok(prompt.includes(policy))
    assert.ok(!prompt.includes(option.evaluation.assessment))
    return JSON.stringify({reason:'Check the ID.',reply:'Would you reuse the ID?',next:'Compare receipt counts.'})
  }})
  assert.equal(redrafted.action,'Ask')
  assert.equal(db.list().groupHistory.length,2)
  await db.evaluateCase(proposal(g),{run:()=>assert.fail('expected a cache hit')})
  assert.equal(db.list().groups[1].plans.length,3)
  await db.evaluateCase({...proposal(g),policy:'Pause every job.'},{run})
  const fresh=db.list().groups[1]
  assert.equal(fresh.plans.length,4)
  const input=payload(fresh,3)
  assert.throws(()=>db.saveCase({...input,policyId:option.evaluation.id},false),/Policy changed/)
  input.rows[1].reply='Compare receipt counts before the timeout and after restarting.'
  db.saveCase(input,false)
  const next=restart()
  const reopened=next.list().groups[1]
  assert.equal(reopened.draft.choice,3)
  assert.equal(reopened.draft.rows[1].reply,input.rows[1].reply)
  assert.throws(()=>next.saveCase(input,true),/changed/)
  next.saveCase({...input,version:1,answer:'Only pause the first job.'},true)
  const {groups,groupHistory}=next.list()
  const entry=groupHistory[0]
  assert.match(entry.plan.warnings.join(' '),/changed after evaluation/)
  assert.equal(entry.group.plans[entry.plan.choice].label,'Pause every job.')
  assert.equal(groups[1].plans[groups[1].latest.plan.choice].label,'Pause every job.')
  assert.equal(entry.pending.length,2)
  assert.equal(entry.plan.rows[2].action,'Untouched')
  assert.equal(groupHistory[1].group.plans.length,2)
})
test('newer manual draft wins over in-flight evaluation; invalid, cancelled or unsupported advice cannot replace a plan',async t=>{
  const {db}=fixture(t)
  const g=db.list().groups[1],input=proposal(g)
  await assert.rejects(db.evaluateCase({...input,policy:'   '},{run}),/Enter a policy/)
  await assert.rejects(db.evaluateCase(input,{run:async()=>'{'}),/No decision saved/)
  await assert.rejects(db.evaluateCase(input,{run:async p=>JSON.stringify({...model(p),refs:[21,23]})}),/Cite/)
  await assert.rejects(db.evaluateCase(input,{run:async p=>JSON.stringify({...model(p),objection:"The maintainer's direction is to retry."})}),/intent/)
  await assert.rejects(db.evaluateCase(input,{run:async p=>p.includes('fact-check')?'{}':run(p)}),/Adopt/)
  await assert.rejects(db.evaluateCase(input,{run,signal:AbortSignal.abort()}),/abort/i)
  await assert.rejects(db.evaluateCase(input,{run:async p=>{
    if(p.includes('independent editor'))db.saveCase(payload(g,1),false)
    return run(p)
  }}),/Case changed/)
  const after=db.list().groups[1]
  assert.equal(after.plans.length,2)
  assert.equal(after.draft.choice,1)
  assert.equal(db.list().groupHistory.length,2)
})
test('the six-thread case and manual entries share the same assessment flow',async t=>{
  const {db}=fixture(t,{example:true})
  const [g]=db.list().groups
  const {plans,choice}=await db.evaluateCase({...proposal(g),policy:'Use a single color but allow a local shape.'},{run})
  assert.equal(plans[choice].rows.length,6)
  assert.equal(plans[choice].rows[5].action,'Untouched')
  db.saveCase(payload(db.list().groups[0],choice),true)
  assert.equal(db.list().groupHistory[0].pending.length,5)
})
test('private reader allows only constrained search and GitHub read routes for the pinned repository',async t=>{
  const repo='sample/test',root='repos/'+repo,calls=[]
  const api=async p=>{
    calls.push(p)
    if(p===root)return {full_name:repo,private:true,default_branch:'main'}
    if(p.startsWith('search/'))return {items:[],total_count:0}
    return {}
  }
  const reader=await privateReader(repo,api)
  const {db}=fixture(t,{reader,privateRepo:repo})
  await db.load({repo,limit:10,includePRs:true})
  await reader(root+'/pulls/3/files?per_page=100')
  await reader(root+'/issues/7/comments?per_page=100&page=1')
  await assert.rejects(db.load({repo:'other/repo'}),/limited/)
  for(const path of [root+'/../../user',root+'/secrets',root+'-other/issues/3','user','repos/other/repo/issues/1','search/issues?q=repo:sample/test+is:open+repo:other/test',root+'/issues/1?access_token=x']){
    await assert.rejects(reader(path),/only reads/)
  }
  assert.equal(calls.length,4)
  await assert.rejects(privateReader(repo,async()=>({full_name:repo,private:false})),/exact private/)
  const wrong=await privateReader(repo,async p=>p===root?api(p):{items:[{repository_url:'https://api.github.com/repos/other/test'}]})
  await assert.rejects(wrong(calls[1]),/only reads/)
})
test('a single introduced JSON answer is checked; multiple answers and incomplete plans are refused',async t=>{
  const {db}=fixture(t)
  const g=db.list().groups[1],input=proposal(g)
  await assert.rejects(db.evaluateCase(input,{run:async p=>'{}\n'+await run(p)}),/exact JSON/)
  await assert.rejects(db.evaluateCase(input,{run:async p=>'Result:\n'+JSON.stringify({...model(p),refs:[21,999]})}),/Cite/)
  const {plans,choice}=await db.evaluateCase(input,{run:async p=>'Result:\n'+await run(p)})
  assert.equal(plans[choice].label,policy)
  assert.equal(plans[choice].rows[2].action,'Untouched')
})

test('local custom policy adds instantly, persists across restart, upgrades cleanly on evaluation, and survives brief overlay',async t=>{
  const {db,restart}=fixture(t)
  const g=db.list().groups[1]
  const added=db.addCaseOption({id:g.id,version:g.version,policy})
  assert.equal(added.choice,2)
  assert.equal(added.plans[2].local,true)
  assert.equal(added.plans[2].label,policy)
  assert.equal(added.plans[2].rows[2].action,'Untouched')
  // Duplicate local add is idempotent
  const dup=db.addCaseOption({id:g.id,version:g.version,policy})
  assert.equal(dup.choice,2)
  assert.equal(dup.plans.length,3)
  // Survives restart
  const reopened=restart()
  assert.equal(reopened.list().groups[1].plans.length,3)
  // Evaluating the same wording replaces the local stub cleanly without duplicates
  const evaluated=await reopened.evaluateCase({id:g.id,version:g.version,policy},{run})
  assert.equal(evaluated.plans.length,3)
  assert.equal(evaluated.choice,2)
  assert.equal(evaluated.plans[2].evaluation.advice,'Revise')
})
