import {deliberate,evaluatePolicy,fingerprint,redraft,suggestClusters} from './deliberation.js'
import {github,verifyIssue} from './evidence.js'
import {allowed} from './choices.js'
import {suggestion} from './impact.js'
import {automated,groupRestrictions,protections} from './workflow.js'
import {policy} from './example.js'

// Only the selected register packets can become evidence. Comment bodies, prior
// single-thread verdicts, proposed replies and reviewer names never enter a prompt.
function source(row,example,existing,question=''){
  const p=row.packet
  const restricted=groupRestrictions(p,question).join(' · ')
  const bot=automated(p)
  const exclusion=existing?.exclusion||restricted||(bot?'Automated report · lead only':'')
  const type=p.type||'Issue'
  const actions=allowed({mode:example?'simulation':'decision'},{type,protected:!!exclusion}).filter(a=>a!=='Propose closure')
  return {key:p.key,id:p.id,version:row.version,type,example:!!example,title:p.title,body:bot?'':p.body,
    source:p.url,url:p.url,head:p.head,base:p.base,updated:p.updated,actions,exclusion,why:exclusion?existing?.why||exclusion:undefined,
    leads:p.comments.map(c=>({url:c.url,author:c.author,bot:c.bot}))}
}

async function patchEvidence(repo,item,get){
  const path='repos/'+repo+'/pulls/'+item.id
  async function check(){
    const pr=await get(path)
    if(pr.number!==item.id||pr.state!=='open'||pr.head.sha!==item.head||pr.base.sha!==item.base||
      pr.base.repo.full_name.toLowerCase()!==repo.toLowerCase()){
      throw Error('PR #'+item.id+' changed. Refresh its evidence before comparing options.')
    }
  }
  await check()
  const files=await get(path+'/files?per_page=100')
  await check()
  const excerpts=files.filter(f=>f.patch).slice(0,3).map(f=>({path:f.filename,excerpt:f.patch.slice(0,650)}))
  return {partial:true,excerpts}
}

function gather(input,list,current,example){
  const {inbox,earlier,groups,groupHistory,batch}=list()
  const base=groups.find(g=>g.id===input.group)
  if(input.group&&(!base||base.brief||base.version!==input.version||base.draft))throw Error('Case changed or already drafted. Reload before preparing a new brief.')
  const requests=base?base.items:input.items
  if(!Array.isArray(requests)||requests.length<2||new Set(requests.map(i=>i.key)).size!==requests.length)throw Error('Select at least two distinct threads.')
  const available=new Set([...inbox,...earlier].filter(r=>!r.draft).map(r=>r.packet.key))
  const covered=new Set(groups.filter(g=>g!==base).flatMap(g=>g.items.map(i=>i.key)))
  const focus=example?policy.question:base?.question||input.focus?.trim()||''
  if(focus.length>800)throw Error('Keep the question under 800 characters.')
  const items=requests.map(i=>{
    const row=current(i)
    if((!base&&(!available.has(i.key)||covered.has(i.key)))||row.decision||row.draft||
      row.packet.repo.toLowerCase()!==batch.repo.toLowerCase())throw Error('Choose undecided threads without another case or draft.')
    return source(row,example,base?i:null,focus)
  }).sort((a,b)=>a.id-b.id)
  const startingAnswer=!example&&base&&(!base.positions||base.positions.length===1)?base.answer:undefined
  const keys=new Set(items.map(i=>i.key))
  const prior=groupHistory.filter(e=>e.group.repo.toLowerCase()===batch.repo.toLowerCase()&&
    (e.group.question===focus||e.group.items.some(i=>keys.has(i.key)))).slice(0,3)
    .map(e=>({id:e.id,question:e.group.question,answer:e.plan.answer||e.group.plans[e.plan.choice].label,reason:e.plan.reason.slice(0,600)}))
  return {repo:batch.repo,items,focus,startingAnswer,example,prior,baseId:base?.id}
}

export function research(store,{current,example}){
  const cache={
    get:key=>store.getCache(key),
    set:(key,v)=>store.setCache(key,v)
  }
  function overlay(groups,rows){
    const open=new Map(rows.map(r=>[r.packet.key,r]))
    const prepared=store.allBriefs()
      .filter(g=>g.items.every(i=>open.get(i.key)?.version===i.version)&&(!g.baseId||groups.some(m=>m.id===g.baseId)))
    const replaced=new Set(prepared.map(g=>g.baseId))
    return [...prepared,...groups.filter(g=>!replaced.has(g.id))]
  }
  async function prepare(input,list,{get=github,progress=()=>{},signal,run,model}={}){
    const data=gather(input,list,current,example)
    const snapshot=fingerprint(data)
    if(!example)for(const item of data.items){
      if(item.type!=='PR'||item.exclusion)continue
      signal?.throwIfAborted()
      progress('Checking PR #'+item.id+' at '+item.head.slice(0,10))
      item.patch=await patchEvidence(data.repo,item,get)
    }
    const result=await deliberate(data,{run,model,signal,progress,cache})
    signal?.throwIfAborted()
    const {repo,baseId}=data
    const id=fingerprint([snapshot,result.brief.trace,result.brief.at])
    const proposal={...result,id,repo,baseId,family:id,example,gaps:[],version:0}
    store.transaction(()=>{
      if(fingerprint(gather(input,list,current,example))!==snapshot)throw Error('Evidence changed. Reload before preparing the decision.')
      store.insertBrief(id,proposal)
    })
    return {id}
  }
  // Append options for this exact case revision. Never replace a draft, or
  // shift existing choices when another tab evaluates a second policy.
  function optionsFor(ids){
    return store.policyOptionsFor(ids)
  }
  function addOption(input,list){
    const g=list().groups.find(g=>g.id===input.id)
    if(!g||g.version!==input.version)throw Error('Case changed. Reload before adding a policy.')
    if(typeof input.policy!=='string'||!input.policy.trim()||input.policy.length>3000)throw Error('Enter a policy of up to 3,000 characters.')
    const label=input.policy.trim()
    const existing=g.plans.findIndex(p=>p.label.toLowerCase()===label.toLowerCase())
    if(existing>=0)return {plans:g.plans,choice:existing}
    const id=fingerprint(['local',g.id,label])
    const option={id,label,reason:label,cost:'',local:true,rows:g.items.map(i=>suggestion(i,i.exclusion?'Untouched':'Keep',label))}
    store.transaction(()=>{
      const latest=list().groups.find(x=>x.id===input.id)
      if(!latest||latest.version!==input.version)throw Error('Case changed. Reload before adding a policy.')
      store.insertPolicyOption(id,g.id,option)
    })
    const updated=list().groups.find(x=>x.id===input.id)
    return {plans:updated.plans,choice:updated.plans.findIndex(p=>p.id===id||p.label.toLowerCase()===label.toLowerCase())}
  }
  async function evaluate(input,list,{get=github,progress=()=>{},signal,run,model}={}){
    function read(){
      const g=list().groups.find(g=>g.id===input.id)
      if(!g||g.version!==input.version)throw Error('Case changed. Reload before evaluating a policy.')
      return g
    }
    const group=read()
    if(typeof input.policy!=='string'||!input.policy.trim()||input.policy.length>3000)throw Error('Enter a policy of up to 3,000 characters.')
    const items=[]
    for(const entry of group.items){
      signal?.throwIfAborted()
      const row=current(entry)
      const item=source(row,example,entry,group.question)
      item.why=entry.why
      if(!item.body.trim())item.exclusion||='No report body'
      if(!item.exclusion){
        if(!item.actions.includes('Decline'))item.actions.push('Decline')
        if(group.practice)item.actions=item.actions.filter(a=>a!=='Close')
        if(!example){
          progress('Checking '+item.type+' #'+item.id)
          await verifyIssue(row.packet,get)
          if(item.type==='PR')item.patch=await patchEvidence(group.repo,item,get)
        }
      }
      items.push(item)
    }
    const plan=await evaluatePolicy({...group,items},input.policy,{run,model,progress,signal,cache})
    plan.evaluation.id=fingerprint([group.id,plan.label,plan.evaluation.trace])
    plan.evaluation.sources=items.filter(i=>plan.evaluation.citations.includes(i.id)).map(i=>({id:i.id,quote:i.body}))
    plan.evaluation.patches=items.filter(i=>i.patch).map(i=>({id:i.id,head:i.head,base:i.base,files:i.patch.excerpts}))
    signal?.throwIfAborted()
    store.transaction(()=>{
      const latest=read()
      const removeIds=latest.plans
        .filter(p=>p.local&&!p.evaluation&&p.id&&p.label.toLowerCase()===plan.label.toLowerCase())
        .map(p=>p.id)
      const insertId=latest.plans.some(p=>p.evaluation?.id===plan.evaluation.id)?null:plan.evaluation.id
      store.replacePolicyOption(removeIds,insertId,group.id,plan)
    })
    const updated=read()
    return {plans:updated.plans,choice:updated.plans.findIndex(p=>p.evaluation?.id===plan.evaluation.id)}
  }
  async function revise(input,list,options){
    function read(){
      const g=list().groups.find(g=>g.id===input.id)
      if(!g||(!g.brief&&!g.plans[input.choice]?.evaluation)||g.version!==input.version)throw Error('Case changed. Reload before drafting.')
      return g
    }
    const group=read()
    const n=group.items.findIndex(i=>i.key===input.key)
    if(!Number.isInteger(input.choice)||!group.plans[input.choice]||input.action==='Untouched'||!group.items[n]?.actions.includes(input.action))throw Error('Select an eligible action.')
    const row=await redraft(group,n,input.choice,input.action,{...options,cache})
    read()
    return row
  }
  async function suggest(list,options={}){
    const {inbox,earlier,groups,groupHistory,batch}=list()
    if(example||!batch)throw Error('Scan a repository before suggesting case groups.')
    const occupied=new Set(groups.flatMap(g=>g.items.map(i=>i.key)))
    const candidates=[...inbox,...earlier].filter(r=>!r.draft&&!occupied.has(r.packet.key))
    if(candidates.length<2)throw Error('Need at least two ungrouped open threads to suggest cases.')
    const candidateIds=new Set(candidates.map(r=>r.packet.id))
    const extractLinkedIds=p=>{
      const text=[p.title||'',p.body||'',...(p.comments||[]).filter(c=>!c.bot).map(c=>c.text||'')].join('\n')
      const refs=new Set()
      for(const m of text.matchAll(/(?:closes|fixes|resolves|for|see|pr|issue)?\s*#(\d+)/gi)){
        const num=Number(m[1])
        if(num!==p.id&&candidateIds.has(num))refs.add(num)
      }
      return [...refs]
    }
    const items=candidates.map(r=>({
      key:r.packet.key,id:r.packet.id,version:r.version,type:r.packet.type||'Issue',
      title:r.packet.title,body:r.packet.body,url:r.packet.url,labels:r.packet.labels||[],
      linkedIds:extractLinkedIds(r.packet),
      ...(r.packet.type==='PR'&&Number.isFinite(r.packet.changedFiles)?{changedFiles:r.packet.changedFiles,additions:r.packet.additions,deletions:r.packet.deletions}:{}),
      bot:automated(r.packet),protected:protections(r.packet).length>0
    }))
    const byId=new Map(items.map(i=>[i.id,i]))
    const prior=groupHistory.filter(e=>e.group.repo.toLowerCase()===batch.repo.toLowerCase()).slice(0,4)
      .map(e=>({id:e.id,question:e.group.question,answer:e.plan.answer||e.group.plans[e.plan.choice].label}))
    const result=await suggestClusters(items,prior,{...options,cache})
    const enrich=entry=>{
      const t=byId.get(entry.id)
      return {...entry,key:t.key,version:t.version,type:t.type,title:t.title,url:t.url}
    }
    return {
      repo:batch.repo,model:result.model,at:result.at,
      clusters:result.clusters.map(c=>({...c,members:c.members.map(enrich),exceptions:c.exceptions.map(enrich)})),
      ungrouped:result.ungrouped.map(u=>({...u,title:byId.get(u.id)?.title,type:byId.get(u.id)?.type}))
    }
  }
  return {overlay,prepare,revise,evaluate,addOption,optionsFor,suggest}
}
