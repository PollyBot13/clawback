import {button,details,el,field,getCsrfToken,link,notice,renderThreadBadge,request,routePrefix,stamp,turn} from './view.js'
import {refreshJobs,startBackgroundJob} from './jobs-ui.js'

async function stream(path,input,signal,onUpdate){
  const prefix=routePrefix()
  const csrf=getCsrfToken()
  const headers={'Content-Type':'application/json',...(csrf?{'X-Clawback-Csrf':csrf}:{})}
  const response=await fetch(prefix+path,{method:'POST',credentials:'same-origin',headers,body:JSON.stringify(input),signal})
  if(!response.ok)throw Error(response.status===409?await response.text():'Reconnect to the desk to prepare a decision.')
  const reader=response.body.pipeThrough(new TextDecoderStream()).getReader()
  let buffer=''
  while(true){
    const {value,done}=await reader.read()
    if(done)throw Error('Connection interrupted. Check the inbox before retrying.')
    buffer+=value
    const lines=buffer.split('\n')
    buffer=lines.pop()
    for(const line of lines){
      const event=JSON.parse(line)
      if(event.error)throw Error(event.error)
      if(event.result)return event.result
      onUpdate(event.status)
    }
  }
}

function runControl(parent,caption,path,input,complete,cls){
  const wrap=el(parent,'div',null,'run')
  const go=button(wrap,caption,async()=>{
    let args
    try{args=input()}
    catch(error){status.textContent=error.message;return}
    const n=turn()
    const controller=new AbortController()
    const abort=()=>controller.abort()
    window.addEventListener('hashchange',abort,{once:true})
    window.addEventListener('pagehide',abort,{once:true})
    cancel.onclick=abort
    cancel.hidden=false
    status.textContent='Starting local OpenClaw…'
    setTimeout(()=>refreshJobs(),350)
    try{
      const answer=await stream(path,args,controller.signal,text=>{status.textContent=text+'…'})
      if(n===turn()&&!controller.signal.aborted){status.textContent='';complete(answer,args)}
    }catch(error){
      status.textContent=controller.signal.aborted?'Stopped waiting. Check the inbox before retrying.':error.message
    }finally{
      cancel.hidden=true
      refreshJobs()
      window.removeEventListener('hashchange',abort)
      window.removeEventListener('pagehide',abort)
    }
  },cls)
  const cancel=button(wrap,'Cancel',()=>{})
  cancel.hidden=true
  const status=el(wrap,'p',null,'note')
  status.setAttribute('role','status')
  return {wrap,go}
}

const isLocalSandbox=()=>['/example/','/practice/'].includes(location.pathname)

export function prepare(parent,input,caption='Compare options with OpenClaw'){
  if(!isLocalSandbox()){
    return bgControl(parent,caption,()=>({kind:'prepare',...input()})).go
  }
  return runControl(parent,caption,'/case/prepare',input,({id})=>{
    location.hash='group/'+id
  }).go
}

export function policyEditor(parent,g,state,accept){
  const bar=el(parent,'div',null,'policy-tools')
  const actions=el(bar,'div',null,'policy-triggers')
  const drawer=el(bar,'div',null,'policy-editor')
  drawer.hidden=true
  const toggle=button(actions,'+ Try your own policy',()=>{
    drawer.hidden=!drawer.hidden
    toggle.setAttribute('aria-expanded',String(!drawer.hidden))
    if(!drawer.hidden)fieldNode.focus()
  },'inline-trigger')
  toggle.setAttribute('aria-expanded','false')
  const fieldNode=field(drawer,'Proposed policy',state.policy,null,'textarea')
  fieldNode.placeholder='What rule should apply to these threads?'
  fieldNode.rows=3
  fieldNode.oninput=()=>{state.policy=fieldNode.value}
  el(drawer,'p','OpenClaw evaluates trade-offs and updates the impact across issues, PRs, closure reasons, and contributor drafts.','note')
  if(!isLocalSandbox()){
    bgControl(drawer,'Evaluate with OpenClaw',()=>{
      if(!fieldNode.value.trim())throw Error('Enter a policy to evaluate.')
      drawer.hidden=true
      toggle.setAttribute('aria-expanded','false')
      return {kind:'evaluate',id:g.id,version:g.version,policy:fieldNode.value}
    },'primary')
    return
  }
  let startingChoice
  runControl(drawer,'Evaluate with OpenClaw','/case/evaluate',()=>{
    if(!fieldNode.value.trim())throw Error('Enter a policy to evaluate.')
    startingChoice=state.choice
    return {id:g.id,version:g.version,policy:fieldNode.value}
  },(result,args)=>{
    const preview=startingChoice===state.choice&&args.policy===fieldNode.value&&args.version===state.version
    if(preview){drawer.hidden=true;toggle.setAttribute('aria-expanded','false')}
    accept(result,preview)
  },'primary')
}

export function evaluateLocal(parent,g,state,option,accept){
  const box=el(parent,'div',null,'local-eval')
  el(box,'span','Added locally — adjust rows below or ask OpenClaw to review trade-offs and draft replies.','note')
  if(!isLocalSandbox()){
    bgControl(box,'Evaluate with OpenClaw',()=>({kind:'evaluate',id:g.id,version:g.version,policy:option.label}),'inline-trigger')
    return
  }
  let startingChoice
  runControl(box,'Evaluate with OpenClaw','/case/evaluate',()=>{
    startingChoice=state.choice
    return {id:g.id,version:g.version,policy:option.label}
  },(result)=>{
    accept(result,startingChoice===state.choice&&g.version===state.version)
  },'inline-trigger')
}

export function policyAdvice(parent,g,option,savedAnswer){
  const e=option.evaluation
  const tone=e.advice==='Adopt'?'advice-adopt':'advice-caution'
  const block=el(parent,'section',null,'policy-advice '+tone)
  const h=el(block,'h2')
  h.tabIndex=-1
  el(h,'span','OpenClaw advice · ')
  el(h,'span',e.advice,'verdict')
  if(savedAnswer&&savedAnswer!==option.label)el(block,'p','Evaluated wording: '+option.label,'note')
  if(savedAnswer&&option.cost)el(block,'p','Trade-off: '+option.cost,'note')
  el(block,'p',e.assessment)
  if(!savedAnswer)el(block,'p','The rows below preview this policy. Adjust any thread or switch options above.','bridge')
  const sources=details(block,'Reasoning & evidence · '+e.citations.map(id=>'#'+id).join(', '))
  for(const [label,text] of [['Why choose it',option.reason],['Strongest objection',e.objection],['What would change the advice?',e.revisit]]){
    el(sources,'h3',label)
    el(sources,'p',text)
  }
  el(sources,'h3','Sources')
  for(const {id,quote} of e.sources){
    const i=g.items.find(i=>i.id===id)
    const title=i.type+' #'+i.id+' · '+i.title
    if(i.url)link(sources,title,i.url)
    else el(sources,'strong',title)
    el(sources,'p',quote)
  }
  for(const patch of e.patches){
    const diff=details(sources,'PR #'+patch.id+' · excerpts at '+patch.head.slice(0,10))
    for(const file of patch.files){el(diff,'strong',file.path);el(diff,'pre',file.excerpt)}
    if(!patch.files.length)el(diff,'p','No readable diff returned.')
  }
  el(sources,'p','Local model · '+e.model+' · '+stamp(e.at)+'. Advice based on excerpts, not proof of behavior.','note')
}

// The local model runs one job at a time. Queue rapid changes across rows
// and abandon detached or edited rows rather than overwriting human text.
let drafts=Promise.resolve()
export function redraft(parent,input,current,accept){
  const status=el(parent,'p','Refining draft…','note')
  status.setAttribute('role','status')
  const controller=new AbortController()
  let stopRetry
  const cancel=()=>{controller.abort();stopRetry?.()}
  const active=()=>parent.isConnected&&!controller.signal.aborted&&current()
  const retry=()=>{stopRetry=redraft(parent,input,current,accept)}
  window.addEventListener('hashchange',cancel,{once:true})
  window.addEventListener('pagehide',cancel,{once:true})
  drafts=drafts.then(async()=>{
    try{
      if(!active())return
      const result=await stream('/case/redraft',input,controller.signal,()=>{
        if(!active())cancel()
      })
      if(active()&&result.key===input.key&&result.action===input.action)accept(result)
    }catch(error){
      if(active()){
        status.textContent='Couldn’t refine this draft. Edit it directly or retry.'
        status.title=error.message
        button(status,'Retry',()=>{
          status.remove()
          if(active())retry()
        })
      }
    }finally{
      window.removeEventListener('hashchange',cancel)
      window.removeEventListener('pagehide',cancel)
      if(!active()||!status.querySelector('button'))status.remove()
    }
  })
  return ()=>{cancel();status.remove()}
}

// Background OpenClaw prefill for single-thread outcomes. Never overwrites human edits
// and fails silently to the instant starter draft if local inference is unavailable.
export function draftSingle(parent,input,current,accept){
  const status=el(parent,'p','Refining suggestion with OpenClaw…','draft-status')
  status.setAttribute('role','status')
  const controller=new AbortController()
  const cancel=()=>{controller.abort();status.remove()}
  const active=()=>parent.isConnected&&!controller.signal.aborted&&current()
  window.addEventListener('hashchange',cancel,{once:true})
  window.addEventListener('pagehide',cancel,{once:true})
  drafts=drafts.then(async()=>{
    try{
      if(!active())return
      const result=await stream('/thread/draft',input,controller.signal,()=>{
        if(!active())cancel()
      })
      if(active()&&result)accept(result)
    }catch{
      // Keep the instant starter draft quietly when offline or no model is running.
    }finally{
      window.removeEventListener('hashchange',cancel)
      window.removeEventListener('pagehide',cancel)
      status.remove()
    }
  })
  return cancel
}

export function renderSuggestedClusters(out,result){
  out.replaceChildren()
  if(!result.clusters?.length){
    el(out,'p','No shared decision clusters found across these threads. Handle them individually or group manually.','note')
    return
  }
  for(const c of result.clusters){
    const card=el(out,'article',null,'cluster-card')
    el(card,'h3',c.question)
    el(card,'p',c.summary,'note')
    const dir=el(card,'p',null,'meta-line')
    el(dir,'strong','Starting direction: ')
    el(dir,'span',c.answer)
    for(const m of c.members){
      const row=el(card,'p',null,'cluster-item')
      const strong=el(row,'strong')
      renderThreadBadge(strong,m)
      strong.append(' · '+m.title+' ')
      el(row,'span','— '+m.reason,'note')
    }
    for(const ex of c.exceptions||[]){
      const row=el(card,'p',null,'cluster-item cluster-exc')
      const strong=el(row,'strong','Separate · ')
      renderThreadBadge(strong,ex)
      strong.append(' · '+ex.title+' ')
      el(row,'span','— '+ex.reason,'note')
    }
    const joinItems=[...c.members,...(c.exceptions||[])].map(({key,version,scope,reason})=>({key,version,scope,reason}))
    const bar=el(card,'div',null,'action-buttons')
    button(bar,'Open case',async()=>{
      const n=turn()
      const group=await request('/case/join',{maintainer:true,question:c.question,answer:c.answer,items:joinItems})
      if(n===turn())location.hash='group/'+group.id
    },'primary')
    if(!isLocalSandbox()){
      bgControl(bar,'Compare options with OpenClaw',()=>({
        kind:'prepare',
        focus:c.question,
        items:joinItems.map(({key,version})=>({key,version}))
      }),'inline-action')
    }else{
      runControl(bar,'Compare options with OpenClaw','/case/prepare',()=>({
        focus:c.question,
        items:joinItems.map(({key,version})=>({key,version}))
      }),({id})=>{location.hash='group/'+id},'inline-action')
    }
  }
  if(result.ungrouped?.length){
    el(out,'p','Left standalone: '+result.ungrouped.map(u=>'#'+u.id).join(', ')+'.','note')
  }
}

export function runSuggestControl(parent,out){
  return runControl(parent,'Find related cases','/case/suggest',()=>({}),result=>{
    renderSuggestedClusters(out,result)
  })
}

export function runCompareControl(parent,input,caption='Compare options with OpenClaw'){
  if(!isLocalSandbox()){
    return bgControl(parent,caption,()=>({kind:'prepare',...input()}))
  }
  return runControl(parent,caption,'/case/prepare',input,({id})=>{
    location.hash='group/'+id
  })
}

export function briefSummary(parent,g){
  const b=g.brief
  const box=el(parent,'div',null,'recommendation')
  el(box,'h2','Why this recommendation')
  el(box,'p',g.plans[0].reason)
  const alt=el(box,'p',null,'meta-line')
  el(alt,'strong','Alternative: ')
  el(alt,'span',g.plans[1].reason)
  if(b.checks[0]?.revisit){
    const rev=el(box,'p',null,'meta-line')
    el(rev,'strong','What could change this: ')
    el(rev,'span',b.checks[0].revisit)
  }
  if(b.citations?.length){
    const refs=el(box,'div',null,'cite-links')
    el(refs,'span','Sources: ','note')
    for(const id of b.citations){
      const item=g.items.find(i=>i.id===id)
      if(!item)continue
      if(item.source)link(refs,item.type+' #'+id+' ↗',item.source)
      else el(refs,'span',item.type+' #'+id)
    }
  }
}

export function briefView(parent,g,history=false){
  const b=g.brief
  if(history){
    el(parent,'p',b.need,'brief')
    const alternatives=el(parent,'div',null,'why')
    for(const plan of g.plans.slice(0,2)){
      el(alternatives,'h3',plan.label)
      el(alternatives,'p',plan.reason)
      if(plan.cost)el(alternatives,'p','Trade-off: '+plan.cost,'note')
    }
  }
  el(parent,'p','Local model · '+b.model+' · '+stamp(b.at),'note')
  el(parent,'p',(g.example?'Example rules classify the fictional threads and supply the visibility test scenario. ':'')+'Two options, a separate challenge and an AI check of the drafts. Source excerpts were matched to the reports. The reasoning is a proposal, not independent verification. Discussion comments were not used as votes or draft text.','note')
  if(!g.example)el(parent,'p','Saved repository excerpts only. PR samples cover at most three files. No tests were run on the patches.','note')
  if(b.checks.length){
    el(parent,'h3','Challenges worth checking')
    for(const check of b.checks){
      el(parent,'p',check.objection)
      if(check.revisit)el(parent,'p','Check: '+check.revisit,'note')
    }
  }
  for(const prior of b.prior)link(parent,'Prior decision D-'+prior.id+' · '+prior.answer,'#saved/'+prior.id,'plain')
}

export function leaveBrief(parent,g){
  if(g.draft)return
  button(parent,'Set aside AI proposal',async()=>{
    const n=turn()
    const {baseId}=await request('/case/aside',{id:g.id,version:g.version})
    if(n===turn())location.hash=baseId?'group/'+baseId:'threads'
  },'set-aside')
}

export function draftCopy(parent,text,label='Copy reply'){
  if(!navigator.clipboard)return
  button(parent,label,async()=>{
    await navigator.clipboard.writeText(text)
    notice.textContent='Copied to clipboard. Nothing sent.'
  })
}

function bgControl(parent,caption,makePayload,cls){
  const wrap=el(parent,'div',null,'run')
  const go=button(wrap,caption,async()=>{
    let payload
    try{payload=makePayload()}
    catch(error){status.textContent=error.message;return}
    status.textContent=''
    try{
      await startBackgroundJob(payload)
    }catch(error){
      status.textContent=error.message
    }
  },cls)
  const status=el(wrap,'p',null,'note')
  status.setAttribute('role','status')
  return {wrap,go}
}

export function adviseSingle(parent,input,onReady,{label='Get OpenClaw advice',cls}={}){
  void onReady
  const make=typeof input==='function'?input:()=>input
  return bgControl(parent,label,()=>({kind:'advise',targetKind:'thread',...make()}),cls)
}

export function adviseCaseControl(parent,inputFn,onReady,{label='Get OpenClaw advice',cls}={}){
  void onReady
  const make=typeof inputFn==='function'?inputFn:()=>inputFn
  return bgControl(parent,label,()=>({kind:'advise',targetKind:'group',...make()}),cls)
}

export function expandSeedControl(parent,inputFn,onReady,{path='/thread/expand',label='Expand related threads',cls}={}){
  void path; void onReady
  const make=typeof inputFn==='function'?inputFn:()=>inputFn
  return bgControl(parent,label,()=>({kind:'expand',...make()}),cls)
}

export function refreshInboxControl(parent,inputFn,onReady,{label='Refresh & expand',cls}={}){
  void onReady
  const make=typeof inputFn==='function'?inputFn:()=>inputFn
  return bgControl(parent,label,()=>({kind:'refresh',...make()}),cls)
}

export function draftSplitSingle(parent,input,isCurrent,accept,{path='/thread/draft-split'}={}){
  const status=el(parent,'p','Drafting narrow follow-up issue with OpenClaw…','note')
  status.setAttribute('role','status')
  const controller=new AbortController()
  const abort=()=>{controller.abort();status.remove()}
  window.addEventListener('hashchange',abort,{once:true})
  window.addEventListener('pagehide',abort,{once:true})
  ;(async()=>{
    try{
      const result=await stream(path,input,controller.signal,text=>{
        if(isCurrent())status.textContent=text+'…'
      })
      if(isCurrent()&&!controller.signal.aborted){
        status.textContent='Drafted by OpenClaw — review and edit before saving.'
        accept(result)
      }
    }catch(err){
      if(isCurrent()&&!controller.signal.aborted){
        status.textContent='Using default split template ('+(err?.message||'local model unavailable')+').'
      }
    }finally{
      window.removeEventListener('hashchange',abort)
      window.removeEventListener('pagehide',abort)
    }
  })()
  return abort
}
