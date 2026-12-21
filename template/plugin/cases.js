import {fingerprint as digest} from './deliberation.js'
import {applyDecisionFollowUp,executeDecisionRow,loadReceipts,markDecisionRow,reopenDecisionRow,summarizeDecision} from './execute.js'
import {research} from './research.js'
import {automated,closeReasons,closeReasonToGithubState,groupRestrictions,normalizeCloseRef,protections} from './workflow.js'
import {allowed} from './choices.js'
import {conflicts,maintainerActions,needsReply,nextStep,suggestion} from './impact.js'
import {practiceGroups} from './practice.js'
import {policy} from './example.js'

const text=(value,label)=>{
  if(typeof value!=='string'||!value.trim()||value.length>3000)throw Error('Provide '+label+' (1–3,000 characters).')
  return value.trim()
}
export function membership(packet,input){
  const source=[packet.url,...packet.comments.map(c=>c.url)].find(u=>u===input.source)
  if(!source)throw Error('Cite the exact report or comment for this thread.')
  const cited=source===packet.url?packet:packet.comments.find(c=>c.url===source)
  if(automated(cited))throw Error('Automated comments are leads only. Cite the underlying report or human evidence.')
  if(!['member','partial','exception'].includes(input.scope))throw Error('Explain the scope of each thread.')
  return {source,scope:input.scope,question:text(input.question,'one shared question'),answer:text(input.answer,'one proposed answer'),reason:text(input.reason,'why this thread belongs or stays separate')}
}
function member(row,example){
  const {packet:p}=row, m=row.match||row.proposal
  const restricted=groupRestrictions(p,m?.question||'')
  const exclusion=restricted.length?restricted.join(' · '):m.scope==='partial'?'Mixed needs':m.scope==='exception'?'Separate need':''
  const type=p.type||'Issue'
  const actions=allowed({mode:example?'simulation':'decision'},{type,protected:!!exclusion})
    .filter(x=>x!=='Propose closure')
  return {key:p.key,id:p.id,version:row.version,title:p.title,type,example:!!example,why:m.reason,source:m.source,
    updated:p.updated,body:p.body,url:p.url,head:p.head,base:p.base,author:p.author,labels:p.labels||[],
    changedFiles:p.changedFiles,additions:p.additions,deletions:p.deletions,branch:p.branch,draft:p.draft,
    exclusion,actions,gap:m.gap,test:m.test,review:example?m.review:undefined,
    suggested:exclusion?'Untouched':example?'Close':m.action==='Request evidence'?'Ask':'Keep'}
}

// Independent agent recommendations may disagree. Preserve the identity of
// explicit manual groups and previously drafted options across upgrades.
function collect(rows,example,drafted){
  const buckets=new Map()
  for(const row of rows){
    const m=row.match||row.proposal
    if(!m?.answer||!m.question||!m.scope||row.draft)continue
    const family=[row.packet.repo.toLowerCase(),m.question,m.answer]
    const id=JSON.stringify(drafted.has(digest(family))?family:family.slice(0,2))
    if(!buckets.has(id))buckets.set(id,{repo:row.packet.repo,question:m.question,answer:m.answer,items:[]})
    const group=buckets.get(id)
    if(row.match)group.manual=true
    if(row.match?.maintainer)group.maintainer=true
    group.items.push({...member(row,example),position:m.answer})
  }
  const groups=[]
  for(const g of buckets.values()){
    const active=g.items.filter(i=>!i.exclusion)
    if(active.length<2&&!(g.maintainer&&g.items.length>=2))continue
    g.items.sort((a,b)=>a.id-b.id)
    g.positions=[...new Set(active.map(i=>i.position))]
    if(g.positions.length>1)g.answer='Keep open while comparing proposals'
    g.id=digest(g.items.map(i=>[i.key,i.version]))
    g.example=example
    g.reason=example?policy.reason:g.positions.length>1?'These threads propose competing answers. Compare them before settling the policy.':(active[0]||g.items[0]).why
    g.family=digest([g.repo.toLowerCase(),g.question,g.answer])
    g.gaps=[...new Set(g.items.flatMap(i=>[i.gap,i.test]).filter(Boolean))]
    const closeOption=!example?[{label:'Close all eligible',action:'Close',closeAll:true}]:[]
    const baseOptions=g.positions.length>1
      ?[...g.positions.map(label=>({label})),...closeOption,{label:'Ask for evidence',action:'Ask',defer:true}]
      :[{label:g.answer},...closeOption,{label:'Ask for evidence',action:'Ask',defer:true},{label:example?'Revisit the design':'Keep open for investigation',action:'Keep',defer:!example}]
    g.plans=baseOptions
      .map(({label,action,defer,closeAll})=>({label,action,...(defer?{defer:true}:{}),...(closeAll?{closeAll:true}:{}),rows:g.items.map(i=>suggestion(i,i.exclusion?'Untouched':action||i.suggested,label))}))
      .filter((p,n,all)=>p.closeAll||g.positions.length>1&&!p.defer||all.findIndex(other=>other.rows.every((r,j)=>r.action===p.rows[j].action))===n)
    groups.push(g)
  }
  return groups
}
function validate(group,input,final,{liveWrite=false}={}){
  const {choice,rows,due}=input
  if(!Number.isInteger(choice)||!group.plans[choice]||!Array.isArray(rows)||rows.length!==group.items.length)throw Error('Choose a plan and include every thread once.')
  const maintainer=input.maintainer===true
  const warnings=[]
  function advise(message){
    if(!maintainer)throw Error(message)
    warnings.push(message)
  }
  function detail(value,label){
    if(maintainer&&!value?.trim()){
      if(final)advise('Missing '+label+'.')
      return ''
    }
    return text(value,label)
  }
  if(!due&&maintainer)advise('No follow-up date set.')
  else if(!/^\d{4}-\d\d-\d\d$/.test(due)||!Number.isFinite(Date.parse(due))||new Date(due).toISOString().slice(0,10)!==due)throw Error('Select a next check date.')
  const reason=detail(input.reason,'shared reasoning')
  const answer=maintainer&&input.answer?text(input.answer,'your decision'):group.plans[choice].label
  const selected=group.plans[choice]
  if(selected.evaluation&&input.policyId!==selected.evaluation.id)throw Error('Policy changed. Reload before saving.')
  if(selected.evaluation&&answer!==selected.label)advise('The answer changed after evaluation. Recheck the suggested actions.')
  const prepared=group.brief||group.practice||selected.evaluation
  const result=group.items.map((item,n)=>{
    const row=rows[n]
    const actions=maintainer?maintainerActions(item):item.actions
    if(row?.key!==item.key||!actions.includes(row.action))throw Error('Invalid thread or restricted action. Check #'+item.id+'.')
    const {action}=row
    if(action==='Untouched'){
      if(row.reply)throw Error('An excluded thread cannot have a reply.')
      return suggestion(item,action)
    }
    if(item.exclusion)advise('#'+item.id+' · '+item.exclusion+'. You chose to include this thread.')
    if(action==='Close'&&!group.example&&!liveWrite)advise('#'+item.id+' · Local closure proposal only. Verify coverage on GitHub.')
    const message=prepared||needsReply(action)
    if(!maintainer&&!message&&row.reply)throw Error('No message for this action.')
    const reply=(row.reply||message&&final)?detail(row.reply,'a draft reply for #'+item.id):''
    const next=(prepared||maintainer&&row.next)?detail(row.next,'a next check for #'+item.id):nextStep[action]
    const closeCategory=action==='Close'&&row.closeCategory&&Object.hasOwn(closeReasons,row.closeCategory)?row.closeCategory:undefined
    const closeRef=action==='Close'?normalizeCloseRef(row.closeRef):''
    const derivedCloseReason=action==='Close'
      ?(['completed','not_planned'].includes(row.closeReason)?row.closeReason:closeCategory?closeReasonToGithubState(closeCategory):undefined)
      :undefined
    const entry={
      key:item.key,action,reply,reason:detail(row.reason,'a reason for #'+item.id),next,
      ...(derivedCloseReason?{closeReason:derivedCloseReason}:{}),
      ...(closeCategory?{closeCategory}:{}),
      ...(closeRef?{closeRef}:{}),
      ...(row.holdReason&&['await_pr','track_pr'].includes(row.holdReason)?{holdReason:row.holdReason}:{})
    }
    if(final&&conflicts(entry))advise('Check the wording for #'+item.id+'. It conflicts with the outcome.')
    return entry
  })
  if(final&&prepared){
    const alternatives=group.plans.filter(p=>p!==selected)
    if(reason!==selected.reason&&alternatives.some(p=>reason===p.reason))advise('Shared reasoning belongs to the other policy.')
    for(const [n,row] of result.entries()){
      if(row.action==='Untouched')continue
      const base=selected.rows[n]
      if(row.reply&&row.reply!==base.reply&&alternatives.some(p=>row.reply===p.rows[n].reply))advise('Reply belongs to the other policy. Check #'+group.items[n].id+'.')
      if(row.reply&&row.action!==base.action&&row.reply===base.reply)advise('Update the reply for the changed outcome on #'+group.items[n].id+'.')
    }
  }
  if(final&&result.every(r=>r.action==='Untouched'))advise('No threads selected. Policy only; no thread outcomes.')
  return {choice,answer,reason,due:due||'',rows:result,warnings}
}

export function caseBook(store,{update,current,example,practice,actor}){
  const analysis=research(store,{current,example})
  function present(rows,indexed){
    const receipts=loadReceipts(store)
    const groupHistory=store.allSharedDecisions().map(entry=>{
      if(entry.group?.items){
        entry.group.items=entry.group.items.map(item=>{
          const cur=indexed.get(item.key)?.packet
          if(!cur)return item
          return {
            ...item,
            labels:item.labels?.length?item.labels:(cur.labels||[]),
            changedFiles:Number.isFinite(item.changedFiles)?item.changedFiles:cur.changedFiles,
            additions:Number.isFinite(item.additions)?item.additions:cur.additions,
            deletions:Number.isFinite(item.deletions)?item.deletions:cur.deletions,
            branch:item.branch||cur.branch,
            draft:item.draft??cur.draft
          }
        })
      }
      const {buckets,rowReceipts,progress}=summarizeDecision(entry,receipts,indexed)
      entry.receipts=rowReceipts
      entry.buckets=buckets
      entry.progress=progress
      entry.pending=[]
      for(const row of entry.plan.rows){
        if(row.action==='Untouched')continue
        const current=indexed.get(row.key)
        const rec=rowReceipts[row.key]
        if(current?.decision?.groupId===entry.id&&!current.receipt&&rec?.status!=='closed'&&rec?.status!=='resolved'){
          entry.pending.push({key:row.key,version:current.version})
        }
      }
      return entry
    })
    const drafted=store.allSharedDraftIds()
    const groups=practice?practiceGroups(indexed):analysis.overlay(collect(rows,example,drafted),rows)
    for(const g of groups){
      if(practice){
        const latest=groupHistory.find(e=>e.group.family===g.family)
        if(latest){
          const selected=latest.group.plans[latest.plan.choice]
          const choice=(selected.evaluation||selected.local)?g.plans.push(selected)-1:latest.plan.choice
          g.latest={id:latest.id,plan:{...latest.plan,choice}}
        }
      }
      g.plans.push(...analysis.optionsFor([g.id,g.baseId]))
      const draft=store.getSharedDraft(g.family)
      g.version=draft?.version||0
      if(draft){
        const {plan,versions,label,policyId}=draft.data
        const previous=new Map(plan.rows.map(r=>[r.key,r]))
        const choice=g.plans.findIndex(p=>policyId?p.evaluation?.id===policyId:p.label===label)
        g.draft={...plan,choice:Math.max(choice,0),rows:g.items.map(i=>{
          if(versions[i.key]===i.version&&previous.has(i.key))return previous.get(i.key)
          return suggestion(i,'Untouched')
        })}
        g.changedScope=choice<0||previous.size!==g.items.length||g.items.some(i=>versions[i.key]!==i.version)
      }
      const keys=new Set(g.items.map(i=>i.key))
      g.previous=groupHistory.filter(e=>e.group.repo.toLowerCase()===g.repo.toLowerCase()&&
        (e.group.question===g.question||e.group.items.some(i=>keys.has(i.key)))).map(e=>e.id)
    }
    const members=new Set(groups.flatMap(g=>g.items.filter(i=>!i.exclusion).map(i=>i.key)))
    const inbox=practice?[]:rows.filter(r=>!members.has(r.packet.key))
    for(const row of inbox){
      const question=(row.match||row.proposal)?.question
      const prior=question&&groupHistory.find(e=>e.group.repo.toLowerCase()===row.packet.repo.toLowerCase()&&e.group.question===question)
      if(prior)row.related=prior.id
    }
    return {groups,groupHistory,inbox}
  }
  function transaction(fn){
    // Seeding both practice decisions is one atomic operation, including these saves.
    return store.savepoint('case_write',fn)
  }
  function join(input,list){
    return transaction(()=>{
      const {inbox,earlier,groups}=list()
      const available=new Set([...inbox,...earlier].map(r=>r.packet.key))
      const target=groups.find(g=>g.id===input.group)
      if(target?.brief)throw Error('Set aside the prepared options before changing membership.')
      if(input.group&&!target)throw Error('Case changed. Reload before adding threads.')
      if(!Array.isArray(input.items)||input.items.length<(target?1:2)||new Set(input.items.map(i=>i.key)).size!==input.items.length)throw Error('Select distinct threads to link.')
      let included=target?2:0
      for(const i of input.items){
        const row=current(i)
        if(!available.has(i.key)||row.draft)throw Error('Use undecided threads without saved drafts.')
        row.match=membership(row.packet,{...i,source:row.packet.url,question:target?.question??input.question,answer:target?.answer??input.answer})
        if(input.maintainer===true)row.match.maintainer=true
        if(!member(row,false).exclusion)included++
        update(row)
      }
      if(included<2&&input.maintainer!==true)throw Error('A shared decision needs two eligible threads.')
      const group=list().groups.find(g=>g.items.some(i=>i.key===input.items[0].key))
      if(!group)throw Error('Unable to build this case.')
      return group
    })
  }
  function save(input,final,list,seed=false,{liveWrite=false}={}){
    return transaction(()=>{
      const group=list().groups.find(g=>g.id===input.id)
      if(!group||group.version!==input.version)throw Error('Case changed. Reload before continuing.')
      const plan=validate(group,input,final,{liveWrite})
      if(!final){
        const version=group.version+1
        const versions=Object.fromEntries(group.items.map(i=>[i.key,i.version]))
        const data={plan,versions,label:group.plans[plan.choice].label,policyId:group.plans[plan.choice].evaluation?.id}
        store.saveSharedDraft(group.family,version,data)
        return {version}
      }
      delete group.draft
      delete group.latest
      // A policy-only save still needs to advance the practice case identity.
      const at=new Date().toISOString()
      const id=store.insertSharedDecision({group,plan,at,seed,...(actor?{actor}:{})})
      for(const [index,entry] of plan.rows.entries()){
        if(entry.action==='Untouched'){
          if(practice)update(current(group.items[index]))
          continue
        }
        const row=current(group.items[index])
        row.decision={...entry,groupId:id,id:'D-'+id+'/'+entry.key,at,due:plan.due,...(actor?{actor}:{})}
        update(row)
      }
      store.deleteSharedDraft(group.family)
      if(group.brief)store.deleteBrief(group.id)
      return {id}
    })
  }
  function setAside(input,list){
    return transaction(()=>{
      const group=list().groups.find(g=>g.id===input.id)
      if(!group?.brief||group.draft||input.version!==group.version)throw Error('Case changed or a draft exists. Reload before continuing.')
      store.deleteBrief(group.id)
      return {baseId:group.baseId}
    })
  }
  function findDecision(id,list){
    const entry=list().groupHistory.find(e=>e.id===Number(id))
    if(!entry)throw Error('Decision not found.')
    return entry
  }
  async function executeRow(input,list,deps){
    const entry=findDecision(input.id,list)
    return executeDecisionRow(store,{entry,key:input.key,close:input.close,closeReason:input.closeReason,body:input.body,dryRun:!!input.dryRun,simulate:!!deps.simulate,operationId:input.operationId||null},deps)
  }
  async function runDecision(input,list,deps){
    const entry=findDecision(input.id,list)
    const targets=entry.buckets.actionNeeded
    if(!targets.length)return {dryRun:!!input.dryRun,simulated:!!deps.simulate,results:[],message:'No ready actions left on D-'+entry.id+'.'}
    const operationId=input.operationId||('op_'+Date.now().toString(36).slice(-5))
    const results=[]
    for(const t of targets){
      results.push(await executeDecisionRow(store,{entry,key:t.key,close:input.close,dryRun:!!input.dryRun,simulate:!!deps.simulate,operationId},deps))
    }
    return {operationId,dryRun:!!input.dryRun,simulated:!!deps.simulate,results}
  }
  async function applyFollowUp(input,list,deps){
    const entry=findDecision(input.id,list)
    const operationId=input.operationId||('op_'+Date.now().toString(36).slice(-5))
    return applyDecisionFollowUp(store,{entry,actions:input.actions,simulate:!!deps.simulate,operationId,progress:input.progress},deps)
  }
  async function reopenRow(input,list,deps){
    const entry=findDecision(input.id,list)
    return reopenDecisionRow(store,{entry,key:input.key,simulate:!!deps.simulate},deps)
  }
  function markRow(input,list){
    const entry=findDecision(input.id,list)
    return markDecisionRow(store,{entry,key:input.key,state:input.state,note:input.note})
  }
  return {present,join,save,prepare:analysis.prepare,evaluate:analysis.evaluate,addOption:analysis.addOption,revise:analysis.revise,suggest:analysis.suggest,setAside,executeRow,runDecision,applyFollowUp,reopenRow,markRow}
}
