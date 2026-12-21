import {prCueFor,renderUnifiedAdviceCard} from './advice-ui.js'
import {button,caseRoute,count,decisionRoute,details,el,field,heading,identity,link,main,notice,prSession,renderThreadBadge,request,reviewChatButton,stamp,threadLabel,turn} from './view.js'
import {actionLabel,asksForChange,conflicts,maintainerActions,needsReply,nextStep,patchRequest,suggestion,summary} from './impact.js'
import {briefSummary,briefView,draftCopy,draftSplitSingle,evaluateLocal,expandSeedControl,leaveBrief,policyAdvice,policyEditor,redraft,refreshInboxControl,runCompareControl,runSuggestControl} from './brief.js'
import {executionBadge,followRoute} from './followup.js'
import {CANONICAL_CLOSE_REASONS,closeReasonNeedsRef,closeReasonToGithubState,closureReplyFor,formatCloseReason,normalizeCloseRef} from './workflow.js'

const edits=new Map()
const preferredChoices=new Map()
export function clearGroupEdit(id){if(id)edits.delete(id);else edits.clear()}
export function selectGroupChoice(id,choice){
  if(id&&Number.isInteger(choice)&&choice>=0)preferredChoices.set(id,choice)
}
const groupRoute=g=>'#group/'+g.id
const savedRoute=id=>'#saved/'+id
export const threadFollowRoute=key=>'#thread-followup/'+encodeURIComponent(key)
const thread=i=>threadLabel(i)
const currentGroups=s=>s.groupHistory.filter(e=>e.pending.length)
const queue=s=>[
  ...s.groups.map(g=>({label:g.question,href:groupRoute(g)})),
  ...s.inbox.map(r=>({label:threadLabel(r.packet)+' · '+r.packet.title,href:caseRoute(r)}))
]
// Single source of truth for the Follow-up tab counter, overview list, and scoped top picker.
export function followQueue(s){
  const hasGroupReply=e=>Object.values(e.receipts||{}).some(r=>r?.latestReply)
  const items=[
    ...currentGroups(s).map(e=>({
      kind:'group',
      replied:hasGroupReply(e),
      due:e.plan?.due||'',
      at:e.at||'',
      href:followRoute(e.id),
      label:'D-'+e.id+' · '+e.group.question+(e.progress?' · '+e.progress.closed+' of '+e.progress.total+' closed':''),
      data:e
    })),
    ...(s.followUp||[]).map(r=>({
      kind:'thread',
      replied:Boolean(r.execution?.latestReply),
      due:r.task?.due||r.decision?.due||'',
      at:r.decision?.at||'',
      href:threadFollowRoute(r.packet.key),
      label:threadLabel(r.packet)+' · '+r.packet.title,
      data:r
    }))
  ]
  return items.sort((a,b)=>
    Number(b.replied)-Number(a.replied)||
    (a.due||'9999').localeCompare(b.due||'9999')||
    b.at.localeCompare(a.at)
  )
}
export function nextFollowUpHref(s,currentHref){
  const list=followQueue(s)
  const idx=list.findIndex(x=>x.href===currentHref)
  if(idx>=0&&list[idx+1])return list[idx+1].href
  const other=list.find(x=>x.href!==currentHref)
  return other?other.href:'#follow'
}
export function followPicker(s,href){
  const options=followQueue(s).map(({label,href})=>({label,href}))
  if(options.length)showPicker(options,href,'Current follow-up',{allHref:'#follow',allLabel:'All follow-ups',alwaysShow:true})
}
let modeDocCloser=null
export function counters(s){
  const records=s.history.length+s.groupHistory.length
  const pending=followQueue(s).length
  const size=queue(s).length
  const counts={home:size,follow:pending,history:records,log:s.example?undefined:s.logCount||0}
  for(const a of document.querySelectorAll('nav a')){
    const n=counts[a.hash.slice(1)]
    if(n!==undefined&&!(a.hash==='#log'&&n===0))a.dataset.count=n
    else delete a.dataset.count
  }
  if(s.practice)document.querySelector('nav a[href="#home"]').textContent='Cases'
  const mode=document.querySelector('.mode')
  mode.classList.remove('mode-training')
  mode.replaceChildren()
  if(modeDocCloser){document.removeEventListener('click',modeDocCloser);modeDocCloser=null}
  if(s.example){
    link(mode,s.practice?'Exit practice':'Exit example','/#home')
    return
  }
  const repo=s.settings?.connectedRepo?.repo||s.privateRepo||s.batch?.repo||''
  const repoList=Array.isArray(s.repos)?s.repos:[]
  if(s.trainingMode||s.sandboxWrite||repoList.length){
    const isLive=Boolean(s.sandboxWrite&&!s.trainingMode)
    const btn=el(mode,'button',null,'mode-box '+(isLive?'mode-box-live':'mode-box-sim'))
    btn.type='button'
    btn.setAttribute('aria-expanded','false')
    el(btn,'span','','dot')
    btn.append((isLive?'LIVE':'Simulation')+(repo?' · '+repo:'')+' ▾')
    const pop=el(mode,'div',null,'mode-popover')
    pop.hidden=true
    el(pop,'strong',isLive?'Live GitHub writes enabled':'Simulation mode (read-only GitHub)')
    el(pop,'p',isLive
      ?'Actions post comments and close issues/PRs live on '+(repo||'GitHub')+'. Closures ask for confirmation before sending.'
      :'GitHub reads & preflight checks run live against '+(repo||'GitHub')+'; writes are simulated locally and recorded in Activity log.')
    el(pop,'p','AI model: '+(s.settings?.model||'Automatic (OpenClaw default/utility)'),'note')
    if(!s.pinned&&repoList.length){
      const rSec=el(pop,'div',null,'repo-switcher')
      el(rSec,'span','Repositories ('+repoList.length+')','section-label')
      const rList=el(rSec,'div',null,'repo-list')
      for(const r of repoList){
        const opt=el(rList,'button',null,'repo-opt'+(r.active?' repo-opt-active':''))
        opt.type='button'
        opt.dataset.repo=r.repo
        opt.setAttribute('aria-pressed',String(Boolean(r.active)))
        el(opt,'span','','dot '+(r.liveWrite?'dot-live':'dot-sim'))
        const body=el(opt,'span',null,'repo-opt-body')
        el(body,'strong',r.repo)
        const sub=[r.liveWrite?'LIVE':'Sim',r.inboxCount?r.inboxCount+' inbox':'0 inbox',r.followUpCount?r.followUpCount+' follow-up':''].filter(Boolean).join(' · ')
        el(body,'span',sub,'repo-opt-sub')
        el(opt,'span',r.active?'✓':'','repo-opt-check')
        opt.onclick=async()=>{
          pop.hidden=true
          btn.setAttribute('aria-expanded','false')
          if(r.active)return
          try{
            await request('/repos/switch',{repo:r.repo})
            notice.textContent='Switched to '+r.repo+'.'
            window.dispatchEvent(new CustomEvent('clawback:repo-switched',{detail:{repo:r.repo,href:'#home'}}))
          }catch(err){
            notice.textContent=err.message
          }
        }
      }
    }
    const links=el(pop,'div',null,'mode-popover-links')
    if(!s.pinned){
      const addLink=link(links,'+ Add repo','#settings','plain')
      addLink.onclick=()=>{
        pop.hidden=true;btn.setAttribute('aria-expanded','false')
        setTimeout(()=>document.querySelector('#field-github-repo')?.focus(),80)
      }
    }
    const logLink=link(links,(s.logCount?count(s.logCount,'action')+' · ':'')+'View in Log →','#log','plain')
    const setLink=link(links,'Settings','#settings','plain')
    logLink.onclick=setLink.onclick=()=>{pop.hidden=true;btn.setAttribute('aria-expanded','false')}
    btn.onclick=ev=>{
      ev.stopPropagation()
      const show=pop.hidden
      pop.hidden=!show
      btn.setAttribute('aria-expanded',String(show))
    }
    modeDocCloser=ev=>{
      if(!mode.contains(ev.target)){pop.hidden=true;btn.setAttribute('aria-expanded','false')}
    }
    document.addEventListener('click',modeDocCloser)
  }else{
    mode.textContent=repo?'Read-only · '+repo:'Local'
  }
}
export function savedPicker(s,href){
  const options=[
    ...s.groupHistory.map(e=>({label:'D-'+e.id+' · '+e.group.question,href:savedRoute(e.id)})),
    ...s.history.map(r=>({label:r.packet.key+' · '+r.packet.title,href:decisionRoute(r)}))
  ]
  if(options.length>1)showPicker(options,href,'Current decision')
}
export function picker(s,href){
  const options=queue(s)
  if(options.length>1)showPicker(options,href,'Current case',{allHref:!s.example?'#threads':null,allLabel:'All threads'})
  else if(!s.example&&s.groups.length)link(main,'All threads','#threads','plain')
}
function showPicker(options,href,label,{allHref=null,allLabel='All threads',alwaysShow=false}={}){
  const index=options.findIndex(o=>o.href===href)
  if(index<0)return
  if(!alwaysShow&&options.length<=1)return
  const bar=el(main,'div',null,'picker')
  function step(caption,direction){
    const next=options[index+direction]
    const b=button(bar,caption,()=>{location.hash=next.href})
    b.disabled=!next
  }
  step('Previous',-1)
  const select=el(bar,'select')
  select.setAttribute('aria-label',label)
  options.forEach(({label,href},i)=>{
    const position=(i+1)+' of '+options.length
    el(select,'option',index===i&&matchMedia('(max-width:570px)').matches?position:position+' · '+label).value=href
  })
  select.value=href
  select.onchange=()=>{location.hash=select.value}
  step('Next',1)
  if(allHref)link(bar,allLabel,allHref,'plain')
}
// The page is only a window. Indices always address the full plan, never the filtered subset.
const pageSize=12
function browse(parent,items,label,draw,filters={}){
  const host=el(parent,'div',null,'browser')
  if(items.length<=pageSize){
    items.forEach((item,index)=>draw(host,item,index))
    return
  }
  const tools=el(host,'div',null,'filters')
  const search=el(tools,'input')
  search.type='search'
  search.placeholder='Find by number or title'
  search.setAttribute('aria-label','Search '+label)
  const filter=el(tools,'select')
  filter.setAttribute('aria-label','Filter '+label)
  for(const name of ['All threads','Issues','PRs',...Object.keys(filters)])el(filter,'option',name)
  const pager=el(host,'div',null,'pagination')
  let start=0
  function move(delta){
    start+=delta
    paint()
    pager.scrollIntoView({block:'nearest'})
  }
  const back=button(pager,'Back',()=>move(-pageSize))
  const status=el(pager,'span')
  status.setAttribute('role','status')
  const more=button(pager,'More',()=>move(pageSize))
  const list=el(host,'div')
  function paint(){
    const term=search.value.trim().toLowerCase()
    const matches=[]
    items.forEach((item,n)=>{
      const text=[thread(item),item.key,item.title,item.why].join(' ').toLowerCase()
      if(!text.includes(term))return
      if(filter.value==='Issues'&&item.type==='PR'||filter.value==='PRs'&&item.type!=='PR')return
      if(filters[filter.value]&&!filters[filter.value](n))return
      matches.push(n)
    })
    if(start>=matches.length)start=0
    const end=Math.min(start+pageSize,matches.length)
    back.disabled=start===0
    more.disabled=end===matches.length
    back.hidden=more.hidden=matches.length<=pageSize
    status.textContent=matches.length?(start+1)+'–'+end+' of '+matches.length:'No matches'
    list.replaceChildren()
    for(const n of matches.slice(start,end))draw(list,items[n],n)
  }
  search.oninput=filter.onchange=()=>{start=0;paint()}
  paint()
}
function parseThreadRef(raw,defaultRepo,privateRepo){
  const text=raw.trim()
  if(!text)throw Error('Enter an issue/PR number or GitHub URL.')
  const urlMatch=text.match(/^https:\/\/github\.com\/([-\w]+\/[\w.-]+)\/(?:issues|pull)\/(\d+)(?:[/?#].*)?$/i)
  if(urlMatch){
    const repo=urlMatch[1], number=Number(urlMatch[2])
    if(privateRepo&&repo.toLowerCase()!==privateRepo.toLowerCase()){
      throw Error('This desk is limited to '+privateRepo+'.')
    }
    return {repo:privateRepo||repo,number}
  }
  const numMatch=text.match(/^#?(\d+)$/)
  if(numMatch){
    const repo=privateRepo||defaultRepo
    if(!repo)throw Error('Paste a full GitHub issue/PR URL or configure a repository in Settings.')
    return {repo,number:Number(numMatch[1])}
  }
  throw Error('Use a thread number (like #12) or a GitHub issue/PR URL.')
}
export function joinControl(s){
  if(s.example)return
  const available=[...s.inbox,...s.earlier].filter(r=>!r.draft).map(r=>({...r.packet,...identity(r),type:r.packet.type||'Issue'}))
  const groups=s.groups.filter(g=>!g.brief)
  const occupied=new Set(s.groups.flatMap(g=>g.items.map(i=>i.key)))
  const open=available.filter(i=>!occupied.has(i.key))

  const toolbar=el(main,'div',null,'inbox-toolbar')
  const suggestDrawer=el(main,'section',null,'inbox-drawer')
  suggestDrawer.hidden=true
  const groupDrawer=el(main,'section',null,'inbox-drawer join')
  groupDrawer.hidden=true
  const addDrawer=el(main,'section',null,'inbox-drawer')
  addDrawer.hidden=true

  const closeAll=except=>{
    for(const d of [suggestDrawer,groupDrawer,addDrawer]){
      if(d!==except)d.hidden=true
    }
  }

  // 1. Find related cases (AI clustering) — quiet single button, opens inline results drawer on demand.
  if(open.length>=2){
    const out=el(suggestDrawer,'div',null,'cluster-results')
    const {wrap,go}=runSuggestControl(toolbar,out)
    wrap.classList.add('inline-run')
    const origClick=go.onclick
    go.onclick=async()=>{
      closeAll(suggestDrawer)
      suggestDrawer.hidden=false
      out.replaceChildren()
      el(out,'p','Scanning '+open.length+' ungrouped threads for shared policy questions…','note')
      await origClick()
    }
  }

  // 2. Group manually (unifies manual grouping & OpenClaw policy comparison in ONE drawer).
  if(available.length>=2||groups.length){
    const toggleGroup=button(toolbar,'Group manually',()=>{
      const show=groupDrawer.hidden
      closeAll(show?groupDrawer:null)
      groupDrawer.hidden=!show
      toggleGroup.setAttribute('aria-pressed',String(show))
    })
    el(groupDrawer,'h2','Group threads around one decision')
    el(groupDrawer,'p','Pick threads whose handling depends on the same policy answer, then open a case or compare options with OpenClaw.','note')
    const target=field(groupDrawer,'Decision case','new',{new:'New case',...Object.fromEntries(groups.map(g=>[g.id,g.question]))})
    target.hidden=target.labels[0].hidden=!groups.length
    const question=field(groupDrawer,'Shared question','',null,'textarea')
    const answer=field(groupDrawer,'Proposed answer (optional for OpenClaw compare)','',null,'textarea')
    question.rows=answer.rows=2
    target.onchange=()=>{
      const active=s.groups.find(g=>g.id===target.value)
      question.disabled=answer.disabled=!!active
      question.value=active?.question||''
      answer.value=active?.answer||''
    }
    const inputs=available.map(item=>({key:item.key,version:item.version,scope:'skip',reason:''}))
    const status=el(groupDrawer,'p',null,'note')
    function update(){status.textContent=inputs.filter(i=>i.scope!=='skip').length+' selected across '+available.length+' available threads'}
    update()
    browse(groupDrawer,available,'candidates',(list,p,n)=>{
      const data=inputs[n]
      const box=el(list,'section')
      link(box,thread(p)+' · '+p.title,p.url)
      el(box,'p',p.body,'note')
      const scope=field(box,'Scope for #'+p.id,data.scope,{skip:'Outside this case',member:'Depends on the answer',partial:'Only partly covered',exception:'Separate need'})
      const why=field(box,'Explain the scope of #'+p.id,data.reason,null,'textarea')
      why.rows=2
      why.disabled=data.scope==='skip'
      scope.onchange=()=>{data.scope=scope.value;why.disabled=data.scope==='skip';update()}
      why.oninput=()=>{data.reason=why.value}
    },{Selected:n=>inputs[n].scope!=='skip'})
    const bar=el(groupDrawer,'div',null,'action-buttons')
    button(bar,'Preview shared case',async()=>{
      const items=inputs.filter(i=>i.scope!=='skip')
      const n=turn()
      const group=target.value==='new'?undefined:target.value
      const result=await request('/case/join',{maintainer:true,items,group,question:question.value,answer:answer.value})
      if(n===turn())location.hash=groupRoute(result)
    },'primary')
    runCompareControl(bar,()=>{
      const chosen=inputs.filter(i=>i.scope!=='skip')
      if(chosen.length<2)throw Error('Select at least two threads to compare.')
      return {focus:question.value,items:chosen.map(({key,version})=>({key,version}))}
    },'Compare options with OpenClaw')
  }

  // 3. + Add issue or PR — load a specific GitHub thread by # or URL right from Inbox,
  // with optional one-click seed-and-expand to pull in all related open issues & PRs.
  const toggleAdd=button(toolbar,'+ Add issue or PR',()=>{
    const show=addDrawer.hidden
    closeAll(show?addDrawer:null)
    addDrawer.hidden=!show
    toggleAdd.setAttribute('aria-pressed',String(show))
    if(show)refInput.focus()
  })
  // 4. Refresh & expand — refresh loaded open cases and expand unexpanded seeds.
  if(available.length||s.groups.length){
    const {wrap}=refreshInboxControl(toolbar,()=>({expand:true}),res=>{
      const expandedCount=(res.expanded||[]).filter(x=>x.added>0).length
      const addedTotal=(res.expanded||[]).reduce((sum,x)=>sum+(x.added||0),0)
      notice.textContent='Refreshed '+count(res.refreshed,'thread')+(addedTotal?' · pulled '+count(addedTotal,'related thread')+' across '+count(expandedCount,'case')+'.':'.')
      window.dispatchEvent(new HashChangeEvent('hashchange'))
    },{label:'Refresh & expand'})
    wrap.classList.add('inline-run')
  }
  el(addDrawer,'h2','Add an issue or PR')
  el(addDrawer,'p','Enter a thread number'+(s.privateRepo?' in '+s.privateRepo:'')+' or paste a GitHub issue/PR URL. Use Load & expand to pull in all open linked PRs, cross-references, and related issues into one complete case.','note')
  const addRow=el(addDrawer,'div',null,'add-thread-row')
  const refInput=el(addRow,'input')
  refInput.placeholder=s.privateRepo?'#12 or https://github.com/'+s.privateRepo+'/issues/12':'#12 or https://github.com/owner/repo/pull/12'
  refInput.setAttribute('aria-label','Issue or PR number or URL')
  button(addRow,'Load thread',async()=>{
    const {repo,number}=parseThreadRef(refInput.value,s.batch?.repo,s.privateRepo)
    const n=turn()
    await request('/scan',{repo,number,order:s.batch?.order||'oldest',limit:s.batch?.limit||10})
    if(n===turn())location.hash='#case/'+encodeURIComponent(repo.toLowerCase()+'#'+number)
  })
  const expandHost=el(addDrawer,'div',null,'add-expand-row')
  expandSeedControl(expandHost,()=>{
    const {repo,number}=parseThreadRef(refInput.value,s.batch?.repo,s.privateRepo)
    return {repo,number,includeSearch:true,createGroup:true}
  },res=>{
    if(res.groupId){
      notice.textContent='Expanded into '+count(res.totalThreads,'thread')+' ('+res.added+' pulled from GitHub).'
      location.hash='group/'+res.groupId
    }else{
      notice.textContent=res.message||'Loaded standalone thread.'
      location.hash='#case/'+encodeURIComponent(res.seedKey)
    }
  },{label:'Load & expand related threads',cls:'primary'})
}
export function evidence(parent,g){
  const sources=details(parent,'Evidence by thread · '+g.items.length)
  browse(sources,g.items,'evidence',(list,item)=>{
    const block=el(list,'section',null,'citation')
    const name=thread(item)+' · '+item.title
    if(item.source)link(block,name+' ↗',item.source)
    else el(block,'strong',name)
    if(item.quote)el(block,'p','“'+item.quote+'”','test')
    const metaParts=[]
    if(item.type==='PR'&&Number.isFinite(item.changedFiles))metaParts.push(count(item.changedFiles,'file')+' (+'+item.additions+' −'+item.deletions+')')
    if(item.labels?.length)metaParts.push(...item.labels.slice(0,4))
    if(metaParts.length)el(block,'div',metaParts.join(' · '),'meta-inline')
    el(block,'p',item.why)
    if(item.position&&g.positions?.length>1)el(block,'p','Thread proposal: '+item.position,'note')
    for(const lead of item.leads||[])link(block,'Discussion lead · '+(lead.author||'unknown author')+' ↗',lead.url,'plain')
    if(item.patch){
      const diff=details(block,'PR sample · not the complete diff')
      for(const file of item.patch.excerpts){el(diff,'strong',file.path);el(diff,'pre',file.excerpt)}
      if(!item.patch.excerpts.length)el(diff,'p','No readable diff returned.')
    }
    for(const check of [item.gap,item.test])if(check)el(block,'p',check,'note')
    if(item.head)el(block,'small','Head '+item.head.slice(0,10)+' · Base '+item.base.slice(0,10))
    if(item.body&&item.body!==item.why&&item.body!==item.quote)el(block,'p',item.body,'note')
    if(item.updated)el(block,'small','Updated '+stamp(item.updated))
  })
}
function briefSnippet(item){
  const raw=(item.why||item.body||'')
    .replace(/<!--[\s\S]*?-->/g,'')
    .replace(/<img\b[^>]*>/gi,'[image]')
    .replace(/<\/?[a-z][^>]*>/gi,' ')
  const body=raw.split('\n').map(l=>l.trim()).find(Boolean)||''
  if(!body||body.toLowerCase()===item.title.toLowerCase())return ''
  return body.length>140?body.slice(0,139)+'…':body
}
function story(left,g,s){
  const meta=el(left,'div',null,'story-meta')
  const active=g.items.filter(i=>!i.exclusion)
  const issues=active.filter(i=>i.type==='Issue').length
  const exceptions=g.items.filter(i=>i.exclusion)
  const coverage=[count(issues,'issue'),count(active.length-issues,'PR')]
  if(exceptions.length)coverage.push(exceptions.length+' separate')
  el(meta,'span',(g.practice?'Practice · '+g.practice.topic:g.example?'Example · Design':g.repo)+' · '+coverage.join(' · '),'eyebrow')
  const h=el(left,'h1',g.question)
  document.title='Clawback · '+h.textContent
  const jump=button(left,'Jump to review impact ↓',()=>{
    const impact=document.querySelector('.impact-title h2')
    if(!impact)return
    impact.tabIndex=-1
    impact.focus({preventScroll:true})
    impact.scrollIntoView({block:'start'})
  },'jump jump-mobile')
  jump.title='Go to review impact'
  const caseAdvice=!g.example&&!g.practice?(s?.groupAdvice?.[g.id]||s?.groupAdvice?.['family:'+g.family]||null):null
  if(g.practice){
    el(left,'p',g.practice.context,'lead')
  }else if(g.brief){
    el(left,'p',g.brief.need,'lead')
  }else if(g.example){
    el(left,'p','Three requests ask for blue, pink, or rounder corners. Two patches implement local overrides outside the shared primary button.','lead')
  }else{
    const list=el(left,'div',null,'case-threads')
    const shown=active.slice(0,5)
    for(const item of shown){
      const row=el(list,'div',null,'case-thread')
      const head=el(row,'div',null,'case-thread-head')
      if(item.source){
        const a=link(head,'',item.source)
        renderThreadBadge(a,item)
        a.append(' · '+item.title+' ↗')
      }else{
        renderThreadBadge(head,item)
        head.append(' · '+item.title)
      }
      const pieces=[]
      if(item.type==='PR'&&Number.isFinite(item.changedFiles)){
        const stat=document.createElement('span')
        stat.className='mono'
        stat.textContent=count(item.changedFiles,'file')+' (+'+item.additions+' −'+item.deletions+')'
        pieces.push(stat)
      }
      if(item.author)pieces.push('@'+item.author)
      for(const lbl of (item.labels||[]).slice(0,3))pieces.push(lbl)
      const cue=prCueFor(item,caseAdvice)
      if(cue)pieces.push(el(document.createElement('span'),null,cue,'cue'))
      if(pieces.length){
        const metaLine=el(row,'div',null,'meta-inline')
        pieces.forEach((p,idx)=>{
          if(idx)metaLine.append(' · ')
          metaLine.append(p)
        })
      }
      const note=briefSnippet(item)
      if(note)el(row,'p',note,'note')
    }
    if(active.length>shown.length)el(list,'p','+ '+count(active.length-shown.length,'more thread')+' in Evidence below.','note')
  }
  if(g.brief){
    briefSummary(left,g)
  }else if(g.practice){
    const rec=el(left,'div',null,'quiet-inset')
    el(rec,'h2','Why this recommendation')
    el(rec,'p',g.plans[0].reason)
    el(rec,'p','Alternative: '+g.plans[1].reason,'note')
    el(rec,'p','What could change this: '+g.practice.revisit,'note')
  }else if(g.example){
    const rec=el(left,'div',null,'quiet-inset')
    el(rec,'h2','Why this recommendation')
    el(rec,'p',g.reason)
  }
  if(g.items.length>pageSize&&exceptions.length){
    const sep=el(left,'div',null,'q-separate-line')
    el(sep,'strong','Separate · '+count(exceptions.length,'thread')+' ')
    sep.append('— Filter by “Separate” to inspect.')
  }else if(exceptions.length){
    for(const i of exceptions){
      const sep=el(left,'div',null,'q-separate-line')
      el(sep,'strong','Separate · '+thread(i)+' ')
      const why=i.why&&i.why!==i.title?i.title+' — '+i.why:i.title
      sep.append('— '+why)
    }
  }
  if(!g.brief&&!g.practice&&!g.example&&g.gaps.length){
    const why=details(left,'Open questions')
    if(g.gaps.length>3)el(why,'p',count(g.gaps.length,'open check')+' in the evidence below.','note')
    else for(const gap of g.gaps)el(why,'p',gap,'note')
  }
  evidence(left,g)
  if(g.brief)briefView(details(left,'Evidence & limits'),g)
  const splitHost=el(left,'div',null,'group-split-host')
  const links=el(left,'div',null,'story-links')
  let splitToggle=null
  if(!g.example&&!g.practice){
    splitToggle=button(links,'Split scope',()=>{},'inline-action')
    const {wrap}=expandSeedControl(links,()=>({groupId:g.id,includeSearch:true,createGroup:true}),res=>{
      if(res.added>0&&res.groupId){
        notice.textContent='Pulled '+count(res.added,'more related thread')+' into this case ('+res.totalThreads+' total).'
        if(location.hash==='#group/'+res.groupId)window.dispatchEvent(new HashChangeEvent('hashchange'))
        else location.hash='group/'+res.groupId
      }else{
        notice.textContent=res.message||'No additional open related threads found.'
      }
    },{path:'/case/expand',label:'Find more related threads',cls:'inline-action'})
    wrap.classList.add('inline-run')
  }
  if(g.latest)link(links,'Last saved decision · D-'+g.latest.id,savedRoute(g.latest.id),'plain')
  if(!g.practice)for(const id of g.previous)link(links,'Compare earlier decision D-'+id,savedRoute(id),'plain')
  if(g.brief)leaveBrief(links,g)
  if(!links.children.length)links.remove()
  if(!g.example&&!g.practice){
    renderGroupSplits(splitHost,s,{kind:'group',id:g.id,group:g,toggleBtn:splitToggle})
  }
  return {openSplit:()=>splitToggle?.click()}
}

function renderGroupSplits(host,s,{kind,id,group,decisionId=null,toggleBtn=null,onDone=null}){
  const scopeKey='family:'+group.family
  const decKey=decisionId?'decision:'+decisionId:null
  const liveWrite=Boolean(s?.sandboxWrite&&!group.example)
  const listWrap=el(host,'div',null,'group-splits-list')
  const drawer=el(host,'section',null,'group-split-drawer')
  drawer.hidden=true

  const getSaved=()=>{
    const map=s?.groupSplits||{}
    const seen=new Set(), out=[]
    for(const k of [decKey,scopeKey].filter(Boolean)){
      for(const rec of Array.isArray(map[k])?map[k]:[]){
        if(!seen.has(rec.id)){seen.add(rec.id);out.push(rec)}
      }
    }
    return out
  }

  function paintList(){
    listWrap.replaceChildren()
    const saved=getSaved()
    if(!saved.length)return
    for(const rec of saved){
      const box=el(listWrap,'div',null,'split-record-box')
      const head=el(box,'div',null,'advice-card-head')
      el(head,'h3',rec.createdNumber?'Split issue #'+rec.createdNumber+' · '+rec.title:'Split draft · '+rec.title)
      el(head,'span',rec.mode==='dry_run'?'Simulated (dry-run)':rec.status==='failed'?'Needs retry':'Created on GitHub','saved-outcome')
      if(rec.note)el(box,'p',rec.note,rec.status==='failed'?'guard':'note')
      if(rec.sourceIds?.length)el(box,'p','Linked threads: '+rec.sourceIds.map(n=>'#'+n).join(', '),'note')
      const acts=el(box,'div',null,'advice-card-actions')
      if(rec.createdUrl)link(acts,'Open #'+rec.createdNumber+' on GitHub ↗',rec.createdUrl,'plain')
      draftCopy(acts,'# '+rec.title+'\n\n'+rec.body,'Copy issue draft')
      if(rec.parentReply)draftCopy(acts,rec.parentReply,'Copy comment')
      if(rec.status==='failed'&&rec.mode==='github'){
        button(acts,'Retry link/close',async()=>{
          const res=await request('/case/split',{
            kind,id,retryId:rec.id,sourceKeys:rec.sourceKeys,title:rec.title,body:rec.body,
            parentReply:rec.parentReply,linkSources:rec.linkSources,closeSources:rec.closeSources
          })
          s.groupSplits={...(s.groupSplits||{}),[scopeKey]:res.splits,...(decKey?{[decKey]:res.splits}:{})}
          notice.textContent=res.split.note||'Retry complete.'
          paintList()
          onDone?.()
        },'primary')
      }
    }
  }
  paintList()

  // Drawer UI for splitting leftover scope out of a multi-thread case.
  el(drawer,'h3','Split leftover scope into a narrow issue')
  el(drawer,'p','Keep the shared policy focused by moving an orthogonal or leftover need into its own tracked issue.', 'note')
  const separateKeys=new Set(group.items.filter(i=>i.exclusion).map(i=>i.key))
  const selectedKeys=new Set(separateKeys.size?separateKeys:group.items.slice(0,Math.min(3,group.items.length)).map(i=>i.key))
  const srcDetails=details(drawer,'Source threads to reference & link ('+selectedKeys.size+' of '+group.items.length+')')
  const srcList=el(srcDetails,'div',null,'split-source-list')
  const updateSrcSummary=()=>{srcDetails.querySelector('summary').textContent='Source threads to reference & link ('+selectedKeys.size+' of '+group.items.length+')'}
  for(const item of group.items){
    const lbl=el(srcList,'label',null,'split-source-item')
    const cb=el(lbl,'input')
    cb.type='checkbox'
    cb.checked=selectedKeys.has(item.key)
    cb.onchange=()=>{
      if(cb.checked)selectedKeys.add(item.key)
      else selectedKeys.delete(item.key)
      updateSrcSummary()
    }
    el(lbl,'span',thread(item)+' · '+item.title+(item.exclusion?' (Separate)':''))
  }
  const focusInput=field(drawer,'What leftover scope should be split out? (optional)','')
  focusInput.placeholder='e.g. Per-backend config knob or separate accessibility follow-up'
  const draftBar=el(drawer,'div',null,'advice-card-actions')
  const draftStatusHost=el(drawer,'div')
  const titleInput=field(drawer,'New narrow follow-up issue title','')
  titleInput.maxLength=256
  const bodyInput=field(drawer,'New follow-up issue body (markdown)','',null,'textarea')
  bodyInput.rows=5;bodyInput.maxLength=12000
  const replyInput=field(drawer,'Comment for selected source thread(s)','',null,'textarea')
  replyInput.rows=3;replyInput.maxLength=5000
  const linkWrap=el(drawer,'label',null,'split-check')
  const linkCheck=el(linkWrap,'input');linkCheck.type='checkbox';linkCheck.checked=true
  el(linkWrap,'span','Post reciprocal backlink comment on selected source threads')
  const closeWrap=el(drawer,'label',null,'split-check')
  const closeCheck=el(closeWrap,'input');closeCheck.type='checkbox';closeCheck.checked=false
  el(closeWrap,'span','Close selected broad threads as superseded after the new issue is created and verified')

  let stopDraft=null
  let dirtyTitle=false,dirtyBody=false,dirtyReply=false
  titleInput.oninput=()=>{dirtyTitle=true}
  bodyInput.oninput=()=>{dirtyBody=true}
  replyInput.oninput=()=>{dirtyReply=true}

  const runDraft=(force=false)=>{
    stopDraft?.()
    draftStatusHost.replaceChildren()
    const keys=[...selectedKeys]
    const n=turn()
    stopDraft=draftSplitSingle(draftStatusHost,{kind,id,sourceKeys:keys,focus:focusInput.value.trim()},()=>n===turn()&&!drawer.hidden,res=>{
      if(res.title&&(force||!dirtyTitle))titleInput.value=res.title
      if(res.body&&(force||!dirtyBody))bodyInput.value=res.body
      if(res.parentReply&&(force||!dirtyReply))replyInput.value=res.parentReply
    },{path:'/case/draft-split'})
  }
  button(draftBar,'Draft with OpenClaw',()=>{dirtyTitle=dirtyBody=dirtyReply=false;runDraft(true)})

  const splitConfirmHost=el(drawer,'div')
  const footerBar=el(drawer,'div',null,'advice-card-actions')
  const submitLabel=liveWrite?'Create follow-up issue':'Simulate split (dry-run)'
  const executeSplit=async()=>{
    splitConfirmHost.replaceChildren()
    const res=await request('/case/split',{
      kind,id,sourceKeys:[...selectedKeys],title:titleInput.value,body:bodyInput.value,
      parentReply:replyInput.value,linkSources:linkCheck.checked,closeSources:closeCheck.checked
    })
    s.groupSplits={...(s.groupSplits||{}),[scopeKey]:res.splits,...(decKey?{[decKey]:res.splits}:{})}
    notice.textContent=res.split.note||'Split recorded.'
    drawer.hidden=true
    if(toggleBtn)toggleBtn.setAttribute('aria-expanded','false')
    paintList()
    onDone?.()
  }
  button(footerBar,submitLabel,()=>{
    if(liveWrite){
      const ids=[...selectedKeys].map(k=>'#'+k.split('#').pop())
      splitConfirmHost.replaceChildren()
      const box=el(splitConfirmHost,'div',null,'live-confirm-bar')
      el(box,'strong','Confirm live GitHub writes on '+group.repo)
      const parts=['Create new issue “'+(titleInput.value.trim()||'Follow-up').slice(0,80)+'”']
      if(linkCheck.checked&&ids.length)parts.push('comment on '+ids.join(', '))
      if(closeCheck.checked&&ids.length)parts.push('close '+ids.join(', ')+' as superseded')
      el(box,'p',parts.join(' · ')+'.')
      const acts=el(box,'div',null,'action-buttons')
      button(acts,'Confirm & execute on GitHub',executeSplit,'primary')
      button(acts,'Cancel',()=>{splitConfirmHost.replaceChildren()},'btn-neutral')
      return
    }
    executeSplit()
  },'primary')
  button(footerBar,'Cancel',()=>{
    stopDraft?.()
    drawer.hidden=true
    if(toggleBtn)toggleBtn.setAttribute('aria-expanded','false')
  })

  if(toggleBtn){
    toggleBtn.setAttribute('aria-expanded','false')
    toggleBtn.onclick=()=>{
      const open=drawer.hidden
      drawer.hidden=!open
      toggleBtn.setAttribute('aria-expanded',String(open))
      if(open){
        if(!titleInput.value.trim()){
          const refs=[...selectedKeys].map(k=>'#'+k.split('#').pop()).join(', ')
          titleInput.value='Follow-up: leftover scope from '+group.question.replace(/\?+$/,'').slice(0,120)
          bodyInput.value='## Remaining scope\n\nSplit out from shared decision “'+group.question+'”'+(refs?' ('+refs+')':'')+'.\n\n## Acceptance check\n\n- [ ] Verify the separated behavior independently.'
          replyInput.value='Thanks everyone for the reports and discussion. We are moving this leftover scope into a focused follow-up issue so the main decision stays clear.'
          runDraft(false)
        }
        titleInput.focus()
      }else{
        stopDraft?.()
      }
    }
  }
}
function nextWeek(){
  const date=new Date()
  date.setDate(date.getDate()+7)
  return [date.getFullYear(),String(date.getMonth()+1).padStart(2,'0'),String(date.getDate()).padStart(2,'0')].join('-')
}
function startingRows(g,p){
  // Old generated options may predate the change-request wording. Never
  // rewrite a saved decision, a persisted draft or a hand-edited variant.
  return structuredClone(p.rows).map((r,n)=>{
    if(r.action==='Ask'&&g.items[n].type==='PR'&&!asksForChange(r.reply,p.label))r.reply=patchRequest(p.label)
    return r
  })
}
const planKey=p=>p.evaluation?.id||p.id||p.label
function makePlanState(g,p,n,due=nextWeek()){
  return {
    rows:startingRows(g,p),due,answer:p.label,
    reason:p.reason||(n===0?g.reason:p.action==='Ask'?'Ask what users need before choosing a direction.':p.label)
  }
}
function draftState(g){
  const cached=edits.get(g.id)
  if(cached?.version===g.version){
    const byKey=new Map(cached.keys.map((k,i)=>[k,cached.plans[i]]))
    cached.plans=g.plans.map((p,n)=>byKey.get(planKey(p))||makePlanState(g,p,n))
    cached.keys=g.plans.map(planKey)
    if(!cached.plans[cached.choice])cached.choice=0
    return cached
  }
  const pref=preferredChoices.has(g.id)?preferredChoices.get(g.id):null
  if(pref!==null)preferredChoices.delete(g.id)
  const initial=g.draft||g.latest?.plan
  const startChoice=(pref!==null&&g.plans[pref])?pref:(initial?.choice??0)
  const state={version:g.version,choice:startChoice,keys:g.plans.map(planKey),
    plans:g.plans.map((p,n)=>makePlanState(g,p,n)),variants:new Map()}
  if(pref===null&&initial&&state.plans[state.choice])state.plans[state.choice]=structuredClone(initial)
  if(pref!==null&&g.plans[pref]?.evaluation)state.adviceSeeded=true
  edits.set(g.id,state)
  return state
}
function optionSubline(g,p,n){
  if(p.cost)return {prefix:'Trade-off: ',text:p.cost}
  if(p.closeAll)return {text:'Close all eligible issues & PRs with the selected closure reason and editable per-row replies.'}
  if(p.defer)return {text:'Hold off on setting a policy and ask authors for missing details first.'}
  if(p.local)return {text:'Added locally — pick thread actions below or ask OpenClaw to review it.'}
  if(g.manual&&!g.brief)return {text:'Starting baseline — adjust actions below, use Quick set all, or get OpenClaw advice.'}
  if(g.example&&n===0)return {text:'Keep one shared primary button style across the app.'}
  if(g.example&&p.action==='Keep')return {text:'Keep appearance requests open to revisit the shared button design.'}
  return null
}
function optionRole(g,p,n){
  if(p.evaluation){
    const cls=p.evaluation.advice==='Adopt'?'role-tag role-adopt':'role-tag role-caution'
    return {text:'Yours · '+p.evaluation.advice,cls}
  }
  if(p.closeAll)return {text:'Close all',cls:'role-tag role-caution'}
  if(p.local)return {text:'Yours · Local',cls:'role-tag'}
  if(p.defer)return {text:'Defer',cls:'role-tag'}
  if(!n&&!(g.positions?.length>1)){
    const rec=g.example||g.brief
    return {text:rec?'Recommended':g.manual?'Starting direction':'Proposal',cls:rec?'role-tag role-rec':'role-tag'}
  }
  return null
}
function dotToneFor(row){
  if(row.action==='Untouched')return 'sep'
  if(row.action==='Close'&&row.closeReason==='completed')return 'done'
  if(row.action==='Close'||row.action==='Decline')return 'close'
  if(row.action==='Review'||row.holdReason==='await_pr'||row.holdReason==='track_pr')return 'pr'
  if(row.action==='Ask')return 'pr'
  return 'sep'
}
function seedAdviceRows(g,plan,adv){
  const prMap=new Map((adv.prStrategy?.prs||[]).map(r=>[r.id,r]))
  const candId=adv.prStrategy?.candidatePr||null
  const isPrStrategy=['Open superseding PR','Adopt PR','Work on new PR'].includes(adv.outcome)
  plan.reason=adv.reason||plan.reason
  for(let i=0;i<g.items.length;i++){
    const item=g.items[i]
    if(item.exclusion)continue
    if(item.type==='PR'){
      const info=prMap.get(item.id)
      if(candId&&item.id===candId){
        plan.rows[i]=suggestion(item,'Review',plan.answer)
        if(info?.note)plan.rows[i].reason=info.note
      }else if(info?.status==='close'){
        const r=suggestion(item,'Close',plan.answer)
        const cat=info.closeCategory||'Not planned'
        const ref=normalizeCloseRef(info.closeRef||'')
        r.closeCategory=cat
        r.closeRef=ref
        r.closeReason=closeReasonToGithubState(cat)
        r.reason=info.note||('Close PR ('+formatCloseReason(cat,ref)+').')
        r.reply=closureReplyFor(item,cat,ref,plan.answer)
        plan.rows[i]=r
      }else if(info?.status==='supersede'||info?.status==='partial'){
        const r=suggestion(item,'Keep',plan.answer)
        r.holdReason='await_pr'
        r.reason=info.note||'Hold for salvage in Follow-up until the replacement PR is linked.'
        plan.rows[i]=r
      }else{
        const r=suggestion(item,'Keep',plan.answer)
        if(isPrStrategy)r.holdReason='await_pr'
        plan.rows[i]=r
      }
    }else{
      const r=suggestion(item,'Keep',plan.answer)
      if(isPrStrategy)r.holdReason='track_pr'
      plan.rows[i]=r
    }
  }
}
function decision(right,g,s,storyCtl={}){
  const state=draftState(g)
  const selected=()=>state.plans[state.choice]
  const caseAdvice=!g.example&&!g.practice?(s?.groupAdvice?.[g.id]||s?.groupAdvice?.['family:'+g.family]||null):null
  const caseVerification=!g.example&&!g.practice?(s?.groupVerification?.[g.id]||s?.groupVerification?.['family:'+g.family]||null):null
  const pending=new Map()
  function stopDrafts(){
    for(const cancel of pending.values())cancel()
    pending.clear()
  }
  if(g.changedScope)el(right,'p','Membership changed. Unchanged draft rows were kept. New or refreshed threads are kept separate until you choose an action.','guard')

  // Consolidated Right Panel: OpenClaw Closure Plan sits at the TOP of the Right column
  // (promotes Discuss in OpenClaw ↗ + Verify against main ↗; zero competing PR-launch CTA in Inbox).
  if(!g.example&&!g.practice){
    const prCount=g.items.filter(i=>i.type==='PR').length
    renderUnifiedAdviceCard(right,{
      state:s,
      kind:'group',
      advice:caseAdvice,
      verification:caseVerification,
      outcomeLabel:caseAdvice?.outcome||null,
      emptyText:prCount
        ?'Ask OpenClaw to assess this '+g.items.length+'-thread case, audit its '+count(prCount,'open PR')+', check main, and pre-stage a closure plan.'
        :'Ask OpenClaw to assess this '+g.items.length+'-thread case, check main, and pre-stage a closure plan.',
      adviseInput:()=>({id:g.id}),
      onAdviseReady:adv=>{
        s.groupAdvice={...(s.groupAdvice||{}),[g.id]:adv,['family:'+g.family]:adv}
        if(adv?.verification){
          s.groupVerification={...(s.groupVerification||{}),[g.id]:adv.verification,['family:'+g.family]:adv.verification}
        }
        edits.delete(g.id)
        window.dispatchEvent(new HashChangeEvent('hashchange'))
      },
      chatTarget:{kind:'group',id:g.id}
    })
    // Auto-stage OpenClaw's advice into an unsaved starting preview when no draft/edits exist yet.
    if(caseAdvice&&!g.draft&&!state.adviceSeeded){
      state.adviceSeeded=true
      if(caseAdvice.outcome==='Close cluster'){
        const closeIdx=g.plans.findIndex(p=>p.closeAll||p.action==='Close')
        if(closeIdx>=0)state.choice=closeIdx
        const cat=caseAdvice.closeCategory||'Not planned'
        const ref=normalizeCloseRef(caseAdvice.closeRef||'')
        state.clusterCloseCategory=cat
        state.clusterCloseRef=ref
        const p=selected()
        p.answer='Close all eligible · '+formatCloseReason(cat,ref)
        p.reason=caseAdvice.reason||p.reason
        for(let i=0;i<g.items.length;i++){
          if(g.items[i].exclusion)continue
          const r=suggestion(g.items[i],'Close',p.answer)
          r.closeCategory=cat
          r.closeRef=ref
          r.closeReason=closeReasonToGithubState(cat)
          r.reply=caseAdvice.closeRationale||closureReplyFor(g.items[i],cat,ref,'')
          p.rows[i]=r
        }
      }else if(caseAdvice.outcome==='Request evidence'){
        const askIdx=g.plans.findIndex(p=>p.action==='Ask')
        if(askIdx>=0)state.choice=askIdx
      }else if(['Open superseding PR','Adopt PR','Work on new PR','Keep open'].includes(caseAdvice.outcome)){
        state.choice=0
        seedAdviceRows(g,selected(),caseAdvice)
      }
      state.adviceChoice=state.choice
      state.adviceBaseline=structuredClone(selected().rows)
    }
  }

  if(g.example||g.practice||!caseAdvice)el(right,'h2','Choose an outcome')
  const choices=el(right,'fieldset',null,'alternatives')
  const adviceSlot=el(right,'div',null,'advice-slot')
  function onPlans({plans,choice},preview){
    const currentDue=selected()?.due||nextWeek()
    const prevKey=planKey(g.plans[state.choice])
    const prevByKey=new Map(g.plans.map((p,i)=>[planKey(p),state.plans[i]]))
    g.plans.splice(0,g.plans.length,...plans)
    state.plans=g.plans.map((p,n)=>{
      const prev=prevByKey.get(planKey(p))
      return prev||makePlanState(g,p,n,currentDue)
    })
    state.keys=g.plans.map(planKey)
    if(!preview){
      const kept=g.plans.findIndex(p=>planKey(p)===prevKey)
      state.choice=kept>=0?kept:0
      renderChoices()
      notice.textContent='Your edits were kept. The new policy option is available above.'
      return
    }
    state.choice=choice
    renderChoices()
    draw()
    adviceSlot.querySelector('.policy-advice h2')?.focus()
  }
  policyEditor(right,g,state,onPlans)
  const body=el(right,'div')
  const activeClusterClose=()=>{
    const cat=state.clusterCloseCategory||(caseAdvice?.outcome==='Close cluster'&&caseAdvice?.closeCategory)||'Not planned'
    const ref=state.clusterCloseRef!==undefined?state.clusterCloseRef:(caseAdvice?.outcome==='Close cluster'?(caseAdvice?.closeRef||''):'')
    return {cat,ref:normalizeCloseRef(ref)}
  }
  function syncClusterCloseRows(plan,cat,ref){
    const ghState=closeReasonToGithubState(cat)
    plan.answer='Close all eligible · '+formatCloseReason(cat,ref)
    for(let i=0;i<g.items.length;i++){
      if(g.items[i].exclusion)continue
      const r=plan.rows[i]
      if(r?.action==='Close'){
        r.closeCategory=cat
        r.closeRef=ref
        r.closeReason=ghState
        if(!r._replyEdited)r.reply=closureReplyFor(g.items[i],cat,ref,'')
      }
    }
  }
  function renderChoices(){
    choices.replaceChildren()
    el(choices,'legend','Select a policy','sr-only')
    const primary=[], deferred=[]
    g.plans.forEach((p,n)=>{(p.defer?deferred:primary).push([p,n])})
    const drawOption=(p,n,isFirstDefer)=>{
      const label=el(choices,'label',null,isFirstDefer?'defer-option':undefined)
      const radio=el(label,'input')
      radio.type='radio';radio.name='plan';radio.value=String(n);radio.checked=state.choice===n
      let optText=p.label
      if(p.closeAll){
        const {cat,ref}=activeClusterClose()
        optText='Close all eligible · '+formatCloseReason(cat,ref)
      }
      const title=el(label,'span',optText,'opt-body')
      const role=optionRole(g,p,n)
      if(role)el(label,'small',role.text,role.cls)
      const sub=optionSubline(g,p,n)
      if(sub){
        const line=el(title,'span',null,'cost')
        if(sub.prefix)el(line,'strong',sub.prefix)
        el(line,'span',sub.text)
      }
      radio.onchange=()=>{
        notice.textContent=''
        state.choice=n
        if(p.closeAll){
          const {cat,ref}=activeClusterClose()
          const curPlan=selected()
          syncClusterCloseRows(curPlan,cat,ref)
          if(caseAdvice?.outcome==='Close cluster'&&caseAdvice?.closeRationale){
            for(let i=0;i<g.items.length;i++){
              if(!g.items[i].exclusion&&curPlan.rows[i]?.action==='Close'&&!curPlan.rows[i]._replyEdited){
                curPlan.rows[i].reply=caseAdvice.closeRationale
              }
            }
          }
        }
        draw()
      }
    }
    primary.forEach(([p,n])=>drawOption(p,n,false))
    deferred.forEach(([p,n],i)=>drawOption(p,n,i===0&&primary.length>0))
  }
  renderChoices()
  function draw(){
    const plan=selected(), defaults=g.plans[state.choice]
    stopDrafts()
    adviceSlot.replaceChildren()
    if(defaults.evaluation)policyAdvice(adviceSlot,g,defaults)
    else if(defaults.local)evaluateLocal(adviceSlot,g,state,defaults,onPlans)
    if(defaults.closeAll&&!g.example){
      const {cat,ref}=activeClusterClose()
      const bar=el(adviceSlot,'div',null,'cluster-close-bar')
      const catWrap=el(bar,'div',null,'cluster-close-field')
      const catSel=field(catWrap,'Cluster closure reason',cat,Object.fromEntries(CANONICAL_CLOSE_REASONS.map(c=>[c,c])))
      const refWrap=el(bar,'div',null,'cluster-close-field')
      const refInput=field(refWrap,'Reference (#xxx or commit)',ref)
      refInput.placeholder='#12345 or commit SHA'
      refWrap.hidden=!closeReasonNeedsRef(cat)
      const onClusterChange=()=>{
        const nextCat=catSel.value
        const nextRef=normalizeCloseRef(refInput.value)
        state.clusterCloseCategory=nextCat
        state.clusterCloseRef=nextRef
        refWrap.hidden=!closeReasonNeedsRef(nextCat)
        syncClusterCloseRows(plan,nextCat,nextRef)
        renderChoices()
        drawBody()
      }
      catSel.onchange=onClusterChange
      refInput.oninput=onClusterChange
    }
    drawBody()
  }
  function drawBody(){
    const plan=selected(), defaults=g.plans[state.choice]
    stopDrafts()
    body.replaceChildren()
    const prepared=g.brief||g.practice||defaults.evaluation
    const header=el(body,'div',null,'byline impact-title')
    el(header,'h2','Review impact')
    const headTools=el(header,'div',null,'impact-head-tools')
    const status=el(headTools,'span')
    const rowDetails=new Map()
    const rowBadges=new Map()
    let allRepliesOpen=false
    const expandAllBtn=button(headTools,'Expand all replies',()=>{
      allRepliesOpen=!allRepliesOpen
      for(const [n,det] of rowDetails){
        if(allRepliesOpen){
          const r=plan.rows[n]
          if(r&&r.action!=='Untouched'&&(needsReply(r.action)||Boolean(r.reply?.trim())))det.open=true
        }else{
          det.open=false
        }
      }
      expandAllBtn.textContent=allRepliesOpen?'Collapse all':'Expand all replies'
    },'inline-action')
    const tallyEl=el(body,'div',null,'tally-line')
    const tallyLeft=el(tallyEl,'div')
    const tallyTools=el(tallyEl,'div',null,'preset-tools')
    let quickMenu=null
    if(!g.example&&!g.practice&&g.items.length>=2){
      const eligibleCount=g.items.filter(i=>!i.exclusion).length
      const quickToggle=button(tallyTools,'Quick set ▾',()=>{
        if(!quickMenu)return
        quickMenu.hidden=!quickMenu.hidden
        quickToggle.setAttribute('aria-expanded',String(!quickMenu.hidden))
      },'inline-action')
      quickToggle.setAttribute('aria-expanded','false')
      quickMenu=el(body,'div',null,'quick-menu bulk-actions-bar')
      quickMenu.hidden=true
      const applyBulk=(action,{closeCategory=null,closeRef='',holdReason=null,customReply=null}={})=>{
        stopDrafts()
        const cleanRef=normalizeCloseRef(closeRef)
        for(let i=0;i<g.items.length;i++){
          const item=g.items[i]
          if(item.exclusion&&action!=='Untouched')continue
          const nextRow=suggestion(item,action,plan.answer)
          if(action==='Close'){
            const cat=closeCategory||'Not planned'
            nextRow.closeCategory=cat
            nextRow.closeRef=cleanRef
            nextRow.closeReason=closeReasonToGithubState(cat)
            nextRow.reply=customReply||closureReplyFor(item,cat,cleanRef,plan.answer)
          }
          if(action==='Keep'&&holdReason)nextRow.holdReason=holdReason
          if(prepared&&action!=='Untouched')nextRow.next=nextStep[action]
          plan.rows[i]=nextRow
        }
        notice.textContent='Updated '+count(eligibleCount,'eligible thread')+'.'
        draw()
      }
      button(quickMenu,'Close all · Fixed on main',()=>applyBulk('Close',{closeCategory:'Fixed on main'}),'inline-action')
      button(quickMenu,'Close all · Superseded',()=>applyBulk('Close',{closeCategory:'Superseded by'}),'inline-action')
      button(quickMenu,'Close all · Duplicate',()=>applyBulk('Close',{closeCategory:'Duplicate'}),'inline-action')
      button(quickMenu,'Close all · Not planned',()=>applyBulk('Close',{closeCategory:'Not planned',customReply:caseAdvice?.closeRationale||null}),'inline-action')
      button(quickMenu,'Hold · Await PR',()=>applyBulk('Keep',{holdReason:'await_pr'}),'inline-action')
      button(quickMenu,'Keep all',()=>applyBulk('Keep'),'inline-action')
      button(quickMenu,'Ask all',()=>applyBulk('Ask'),'inline-action')
      button(quickMenu,'Separate all',()=>applyBulk('Untouched'),'inline-action')
    }else{
      tallyEl.hidden=true
    }
    const rows=el(body,'div',null,'rows')
    if(g.items.length>pageSize)el(body,'p','Saving covers all '+g.items.length+' threads, including other pages and filtered rows.','note scope-total')
    const dueRow=el(body,'div',null,'followup-date-row')
    const dueLabel=el(dueRow,'label','Follow-up date')
    const date=el(dueRow,'input')
    date.type='date'
    date.id='field-followup-date-'+g.id.slice(0,8)
    dueLabel.htmlFor=date.id
    date.value=plan.due||''
    date.onchange=()=>{plan.due=date.value}
    const note=el(body,'p',null,'note')
    const liveConfirmHost=el(body,'div')
    const bar=el(body,'footer')
    const save=button(bar,'Save draft',()=>submit(false))
    const confirm=button(bar,'',()=>requestApply(),'primary')
    confirm.setAttribute('aria-live','polite')
    const liveWrite=Boolean(s?.sandboxWrite&&!g.example)
    const trainingMode=Boolean(s?.trainingMode&&!g.example&&!liveWrite)

    let saving=false
    function requestApply(){
      const willCloseOrSend=liveWrite&&plan.rows.some(r=>r.action!=='Untouched'&&(r.action==='Close'||r.action==='Decline'||Boolean(r.reply?.trim())))
      if(!willCloseOrSend){submit(true);return}
      const closeTargets=g.items.filter((_,i)=>['Close','Decline'].includes(plan.rows[i].action))
      const replyTargets=g.items.filter((_,i)=>!['Close','Decline','Untouched'].includes(plan.rows[i].action)&&Boolean(plan.rows[i].reply?.trim()))
      liveConfirmHost.replaceChildren()
      const box=el(liveConfirmHost,'div',null,'live-confirm-bar')
      el(box,'strong','Confirm live GitHub writes on '+g.repo)
      const parts=[]
      if(closeTargets.length)parts.push('Close '+count(closeTargets.length,'thread')+' ('+closeTargets.slice(0,6).map(i=>'#'+i.id).join(', ')+(closeTargets.length>6?'…':'')+')')
      if(replyTargets.length)parts.push('Post '+count(replyTargets.length,'comment')+' ('+replyTargets.slice(0,6).map(i=>'#'+i.id).join(', ')+(replyTargets.length>6?'…':'')+')')
      el(box,'p',parts.join(' · ')+'.')
      const acts=el(box,'div',null,'action-buttons')
      button(acts,'Confirm & execute on GitHub',()=>{liveConfirmHost.replaceChildren();submit(true)},'primary')
      button(acts,'Cancel',()=>{liveConfirmHost.replaceChildren()},'btn-neutral')
    }
    async function submit(final){
      stopDrafts()
      saving=true
      const n=turn()
      const opId=final?('op_'+Date.now().toString(36).slice(-5)):null
      const payload={maintainer:true,operationId:opId,policyId:defaults.evaluation?.id,answer:plan.answer?.trim(),id:g.id,version:state.version,choice:state.choice,rows:plan.rows,due:plan.due,reason:plan.reason}
      save.disabled=true;confirm.disabled=true
      try{
        const result=await request(final?'/case/record':'/case/draft',payload)
        if(n!==turn())return
        if(final){
          edits.delete(g.id)
          const hasWork=plan.rows.some(r=>r.action!=='Untouched')
          if((liveWrite||trainingMode)&&hasWork){
            confirm.textContent='Applying…'
            try{
              const run=await request('/decision/run',{id:result.id,operationId:opId,dryRun:false})
              if(n!==turn())return
              const ok=(run.results||[]).filter(r=>['sent','closed'].includes(r.receipt?.status)).length
              const bad=(run.results||[]).length-ok
              notice.textContent=bad
                ?'Decision D-'+result.id+' saved. '+ok+' completed, '+bad+' need attention in Follow-up.'
                :ok
                  ?'Decision D-'+result.id+' saved · '+count(ok,'action')+' applied.'
                  :'Decision D-'+result.id+' saved · open in Follow-up.'
            }catch(err){
              if(n!==turn())return
              notice.textContent='Decision D-'+result.id+' saved, but execution hit an error: '+(err?.message||'Retry below.')
            }
            location.hash=followRoute(result.id)
            return
          }
          location.hash=hasWork?followRoute(result.id):savedRoute(result.id)
        }else{
          state.version=result.version
          g.version=result.version
          g.draft=structuredClone(plan)
          document.querySelector('.set-aside')?.remove()
          notice.textContent='Case draft saved. No decision recorded.'
        }
      }finally{saving=false;save.disabled=false;refresh()}
    }
    const baseline=(state.adviceBaseline&&state.choice===state.adviceChoice)?state.adviceBaseline:startingRows(g,defaults)
    function changed(n){
      const row=plan.rows[n],base=baseline[n]
      const nextChanged=(row.next??nextStep[row.action])!==(base.next??nextStep[base.action])
      return row.action!==base.action||row.reason!==base.reason||row.reply!==base.reply||row.closeCategory!==base.closeCategory||row.closeRef!==base.closeRef||nextChanged
    }
    function refresh(){
      const countChanged=plan.rows.filter((_,n)=>changed(n)).length
      const excluded=plan.rows.filter(r=>r.action==='Untouched').length
      status.textContent=[countChanged?countChanged+' changed':'',excluded?excluded+' separate':''].filter(Boolean).join(' · ')
      const replyRowsCount=plan.rows.filter(r=>r.action!=='Untouched'&&(needsReply(r.action)||Boolean(r.reply?.trim()))).length
      expandAllBtn.hidden=replyRowsCount===0
      const closeN=plan.rows.filter(r=>r.action==='Close'||r.action==='Decline').length
      const awaitPrN=plan.rows.filter(r=>r.action==='Review'||r.holdReason==='await_pr').length
      const trackN=plan.rows.filter(r=>r.action==='Keep'&&r.holdReason!=='await_pr').length
      const askN=plan.rows.filter(r=>r.action==='Ask').length
      if(!tallyEl.hidden){
        tallyLeft.replaceChildren()
        const tParts=[]
        if(closeN)tParts.push([true,closeN+' close now'])
        if(askN)tParts.push([false,askN+' ask'])
        if(awaitPrN)tParts.push([false,awaitPrN+' await PR'])
        if(trackN)tParts.push([false,trackN+' tracked'])
        if(excluded)tParts.push([false,excluded+' separate'])
        tParts.forEach(([strong,txt],i)=>{
          if(i)tallyLeft.append(' · ')
          if(strong)el(tallyLeft,'strong',txt)
          else tallyLeft.append(txt)
        })
      }
      const effect=summary(plan.rows,g.items)
      const clash=plan.rows.find(conflicts)
      const deferredCount=plan.rows.filter(r=>r.action!=='Untouched'&&r.action!=='Close'&&r.action!=='Decline').length
      dueRow.hidden=deferredCount===0
      const sendsAny=closeN>0||askN>0||plan.rows.some(r=>r.action!=='Untouched'&&Boolean(r.reply?.trim()))
      if(!effect){
        confirm.textContent='Apply policy only'
      }else if(g.example||g.practice){
        confirm.textContent='Apply plan · '+effect
      }else if(closeN&&!askN&&!plan.rows.some(r=>r.action==='Review')){
        confirm.textContent='Apply & close '+closeN
      }else if(!sendsAny){
        confirm.textContent='Record & track · '+effect
      }else{
        confirm.textContent='Apply & send · '+effect
      }
      confirm.disabled=saving
      const included=g.items.filter((i,n)=>i.exclusion&&plan.rows[n].action!=='Untouched')
      const advice=[]
      if(clash)advice.push('Check #'+clash.key.split('#').pop()+': the wording conflicts with its action.')
      if(included.length)advice.push('Included despite separate-review advice: '+included.map(i=>'#'+i.id).join(', ')+'.')
      if(!effect)advice.push('All threads will be kept separate.')
      if(defaults.evaluation&&plan.answer.trim()!==defaults.label)advice.push('Answer edited. Evaluate it as a new policy to update the suggested actions.')
      const footerNote=!effect
        ?'Records this policy locally.'
        :(g.example||g.practice)
          ?'Records this plan locally and opens Follow-up.'
          :(deferredCount?(deferredCount===1?'1 thread moves to Follow-up.':deferredCount+' threads move to Follow-up.'):'All active threads resolve immediately.')
      note.textContent=[...advice,footerNote].join(' ')
      note.classList.toggle('guard',!!clash||!!included.length)
    }
    browse(rows,g.items,'impact',(list,item,n)=>{
      const wrap=el(list,'div',null,'impact-row')
      const name=thread(item)
      function render(auto=false){
        const row=plan.rows[n]
        wrap.replaceChildren()
        const info=el(wrap,'details')
        const caption=el(info,'summary')
        renderThreadBadge(caption,item)
        caption.append(' · '+item.title)
        info.dataset.key=item.key
        rowDetails.set(n,info)
        const closeCueText=row.action==='Close'&&!g.example&&row.closeCategory
          ?formatCloseReason(row.closeCategory,row.closeRef)
          :''
        const hasReplyBox=row.action!=='Untouched'&&(needsReply(row.action)||Boolean(row.reply?.trim()))
        const replyCue=el(caption,'span','','row-reply-cue')
        const syncCue=()=>{
          const parts=[]
          if(closeCueText)parts.push(closeCueText)
          if(row.action!=='Untouched'&&row.reply?.trim())parts.push('Reply ready')
          replyCue.textContent=parts.join(' · ')
          replyCue.hidden=!parts.length
        }
        syncCue()
        const marker=el(caption,'span',null,'changed')
        const ctx=el(info,'div',null,'row-context')
        const cue=prCueFor(item,caseAdvice)
        if(cue||item.why)el(ctx,'p',[cue,item.why].filter(Boolean).join(' — '),'note')
        if(item.source)link(ctx,'Read source ↗',item.source,'source')
        if(!ctx.children.length)ctx.remove()
        if(item.exclusion)el(info,'p','Kept separate by default. You can choose any outcome.','note')
        const selWrap=el(wrap,'span',null,'sel-wrap')
        const dot=el(selWrap,'span','','sdot')
        dot.dataset.tone=dotToneFor(row)
        const select=el(selWrap,'select')
        select.setAttribute('aria-label','Action for '+name)
        for(const action of maintainerActions(item)){
          let optLabel=actionLabel(action,item,g.example)
          if(action==='Keep'&&row.holdReason==='await_pr')optLabel='Await replacement PR'
          else if(action==='Keep'&&row.holdReason==='track_pr')optLabel='Track for PR'
          else if(action==='Close'&&item.type==='PR')optLabel='Close PR'
          el(select,'option',optLabel).value=action
        }
        select.value=row.action
        select.dataset.action=row.action
        select.dataset.kind=item.type==='PR'?'pr':'issue'
        const variant=action=>[state.choice,item.key,action].join(':')
        select.onchange=()=>{
          pending.get(n)?.()
          pending.delete(n)
          state.variants.set(variant(row.action),row)
          const value=select.value
          const previous=state.variants.get(variant(value))
          const fallback=suggestion(item,value,plan.answer)
          if(value==='Other'){
            fallback.reason=''
            fallback.reply=''
          }
          if(value==='Close'&&!g.example){
            const {cat,ref}=activeClusterClose()
            fallback.closeCategory=cat
            fallback.closeRef=ref
            fallback.closeReason=closeReasonToGithubState(cat)
            fallback.reply=(caseAdvice?.outcome==='Close cluster'&&caseAdvice?.closeRationale)||closureReplyFor(item,cat,ref,plan.answer)
          }
          if(value==='Decline')fallback.reply='Thanks for the suggestion. We’re taking a different direction: '+plan.answer.replace(/\.+$/,'')+'.'
          if(prepared&&value!=='Untouched')fallback.next=nextStep[value]
          plan.rows[n]=previous||fallback
          const auto=!previous&&(g.brief||defaults.evaluation)&&!item.exclusion&&item.actions.includes(value)
            &&value!=='Untouched'&&plan.answer===defaults.label
          const open=info.open||!!item.exclusion||value==='Other'||value==='Close'
          notice.textContent=''
          render(auto)
          wrap.querySelector('details').open=open
          wrap.querySelector('select').focus()
          refresh()
        }
        let replyArea=null
        let statusHost=null
        if(row.action==='Close'&&!g.example){
          const curCat=row.closeCategory||(row.closeReason==='completed'?'Fixed on main':'Not planned')
          row.closeCategory=curCat
          row.closeReason=closeReasonToGithubState(curCat)
          const closeGrid=el(info,'div',null,'row-close-fields')
          const catBox=el(closeGrid,'div')
          const crSel=field(catBox,'Closure reason for '+name,curCat,Object.fromEntries(CANONICAL_CLOSE_REASONS.map(c=>[c,c])))
          const refBox=el(closeGrid,'div')
          const refIn=field(refBox,'Reference (#xxx or commit)',row.closeRef||'')
          refIn.placeholder='#12345 or commit SHA'
          refBox.hidden=!closeReasonNeedsRef(curCat)
          const syncCloseFields=()=>{
            const nextCat=crSel.value
            const nextRef=normalizeCloseRef(refIn.value)
            row.closeCategory=nextCat
            row.closeRef=nextRef
            row.closeReason=closeReasonToGithubState(nextCat)
            refBox.hidden=!closeReasonNeedsRef(nextCat)
            dot.dataset.tone=dotToneFor(row)
            if(!row._replyEdited){
              row.reply=closureReplyFor(item,nextCat,nextRef,plan.answer)
              if(replyArea)replyArea.value=row.reply
            }
            replyCue.textContent=[formatCloseReason(nextCat,nextRef),row.reply?.trim()?'Reply ready':''].filter(Boolean).join(' · ')
            replyCue.hidden=!replyCue.textContent
            edited(true)
          }
          crSel.onchange=syncCloseFields
          refIn.oninput=()=>{
            row.closeRef=normalizeCloseRef(refIn.value)
            if(!row._replyEdited){
              row.reply=closureReplyFor(item,row.closeCategory||'Not planned',row.closeRef,plan.answer)
              if(replyArea)replyArea.value=row.reply
            }
            replyCue.textContent=[formatCloseReason(row.closeCategory||'Not planned',row.closeRef),row.reply?.trim()?'Reply ready':''].filter(Boolean).join(' · ')
            replyCue.hidden=!replyCue.textContent
            edited(true)
          }
        }
        if(hasReplyBox){
          const ask=row.action==='Ask'
          const prAsk=ask&&item.type==='PR'
          const replyWrap=el(info,'div',null,'row-reply-box')
          const replyTitle=prAsk?'Requested change (unsent reply)':ask?'Question for author (unsent reply)':'Proposed reply (unsent)'
          const lbl=el(replyWrap,'label',replyTitle)
          replyArea=el(replyWrap,'textarea')
          replyArea.id='reply-'+item.key.replace(/[^a-z0-9]+/gi,'-')
          lbl.htmlFor=replyArea.id
          replyArea.dataset.key=item.key
          replyArea.value=row.reply||''
          replyArea.rows=3
          const aria=prAsk?'Requested change · unsent reply for '+name:ask?'Question · unsent reply for '+name:'Unsent reply for '+name
          replyArea.setAttribute('aria-label',aria)
          replyArea.placeholder=prAsk?'Write the change request for this PR…':ask?'Write the question for the author…':'Write the reply for this thread…'
          replyArea.oninput=()=>{
            row.reply=replyArea.value
            row._replyEdited=true
            syncCue()
            edited(true)
          }
          statusHost=el(replyWrap,'div',null,'redraft-host')
        }
        if(row.action==='Untouched')el(info,'p','Stays in the inbox for separate review.','note')
        const reset=button(info,'Reset '+name,()=>{
          for(const action of maintainerActions(item))state.variants.delete(variant(action))
          pending.get(n)?.()
          pending.delete(n)
          plan.rows[n]=structuredClone(baseline[n])
          render();refresh()
          wrap.querySelector('select').focus()
        })
        function edited(event){
          marker.textContent=changed(n)?'Changed':''
          reset.hidden=!changed(n)
          if(event){pending.get(n)?.();pending.delete(n);refresh()}
        }
        rowBadges.set(n,()=>edited(false))
        const fields={}
        if(row.action!=='Untouched'&&row.action!=='Ask'){
          const reason=fields.reason=field(info,'Reason for '+name,row.reason,null,'textarea')
          reason.rows=2
          reason.oninput=()=>{row.reason=reason.value;edited(true)}
          if(prepared){
            const next=fields.next=field(info,'Next check for '+name,row.next,null,'textarea')
            next.rows=2
            next.oninput=()=>{row.next=next.value;edited(true)}
          }
        }
        if(row.action==='Keep'&&!row.reply?.trim()&&!g.example){
          button(info,'+ Add optional reply',()=>{
            row.reply='Thanks for the context — tracking this thread for follow-up.'
            render()
            wrap.querySelector('details').open=true
            wrap.querySelector('textarea')?.focus()
            refresh()
          },'inline-action')
        }
        if(auto&&replyArea&&statusHost){
          const choice=state.choice
          const input={id:g.id,version:g.version,key:item.key,choice,action:row.action}
          const current=()=>!saving&&plan.rows[n]===row&&g.version===input.version&&choice===state.choice
          pending.set(n,redraft(statusHost,input,current,result=>{
            pending.delete(n)
            Object.assign(row,result)
            replyArea.value=row.reply||''
            for(const [key,fNode] of Object.entries(fields))fNode.value=row[key]
            syncCue()
            edited(false)
            refresh()
          }))
        }
        info.append(reset)
        edited()
      }
      render()
    },{Changed:changed,Separate:n=>plan.rows[n].action==='Untouched','Needs review':n=>plan.rows[n].action==='Review','Wording conflicts':n=>conflicts(plan.rows[n])})
    refresh()
  }
  draw()
  return {}
}
export function dashboard(s,g){
  picker(s,groupRoute(g))
  const grid=el(main,'div',null,'grid shared')
  const left=el(grid,'section',null,'panel story')
  const right=el(grid,'section',null,'panel decision')
  const storyCtl=story(left,g,s)
  decision(right,g,s,storyCtl)
}
export function savedCard(parent,e){
  const a=link(parent,'',savedRoute(e.id),'card')
  el(a,'small','D-'+e.id+' · '+stamp(e.at))
  el(a,'h2',e.group.question)
  el(a,'p',e.plan.answer||e.group.plans[e.plan.choice].label,'actionline')
  el(a,'p',summary(e.plan.rows,e.group.items),'note')
  el(a,'span',executionBadge(e),'tag')
}
export function savedCase(e,render,s){
  savedPicker(s,savedRoute(e.id))
  const {group:g,plan}=e
  const b=e.buckets||{actionNeeded:[],waiting:[],separate:[],completed:[]}
  const receipts=e.receipts||{}
  const openCount=b.actionNeeded.length+b.waiting.length
  link(main,'← Decisions','#history','back')
  el(main,'small','D-'+e.id+' · '+stamp(e.at))
  heading(g.question)
  const navRow=el(main,'div',null,'story-links')
  reviewChatButton(navRow,s,{kind:'decision',id:e.id})
  if(openCount||b.separate.length){
    link(navRow,'Open Follow-up workspace'+(openCount?' ('+openCount+' open)':'')+' →',followRoute(e.id),'plain')
  }
  if(g.practice){
    const live=s.groups.find(item=>item.family===g.family)
    if(live)link(navRow,'Edit the current practice plan →',groupRoute(live),'plain')
  }
  if(!navRow.children.length)navRow.remove()
  const grid=el(main,'div',null,'grid shared')
  const left=el(grid,'section',null,'panel')
  const option=g.plans[plan.choice]
  const recorded=plan.answer||option.label
  el(left,'span','Recorded policy','section-label')
  el(left,'h2',recorded,'recorded-answer')
  if(plan.warnings?.length)el(left,'p',plan.warnings.join('\n'),'guard')
  if(plan.reason&&(!option.evaluation||plan.reason!==option.reason))el(left,'p',plan.reason)
  el(left,'p',executionBadge(e),'note')
  if(option.evaluation)policyAdvice(left,g,option,recorded)
  const leftOut=g.items.filter((_,n)=>plan.rows[n].action==='Untouched')
  if(leftOut.length===1){
    const item=leftOut[0]
    const sep=el(left,'div',null,'separate-box')
    const p=el(sep,'p',null,'exception')
    el(p,'strong','Separate · '+thread(item)+' ')
    el(p,'span',(item.exclusion?item.why:'Left for separate review.')+' Stays in the inbox.')
    prSession(sep,s,g.repo,item)
  }
  if(leftOut.length>1){
    const sep=el(left,'div',null,'separate-box')
    el(sep,'p',count(leftOut.length,'thread')+' kept separate in the inbox.','exception')
  }
  if(g.practice){
    const alt=details(left,'Compare the original options')
    for(const option of g.plans.slice(0,2)){el(alt,'h3',option.label);el(alt,'p',option.reason);el(alt,'p','Trade-off: '+option.cost,'cost')}
    el(alt,'p',g.practice.revisit,'test')
  }
  if(g.brief)briefView(details(left,'Original options & evidence'),g,true)
  evidence(left,g)
  const splitHost=el(left,'div',null,'group-split-host')
  const links=el(left,'div',null,'story-links')
  let splitToggle=null
  if(!g.example&&!g.practice){
    splitToggle=button(links,'Split scope',()=>{},'inline-action')
  }
  link(links,'Open Follow-up →',followRoute(e.id),'plain')
  link(links,g.practice?'Back to practice cases':'Back to inbox','#home','plain')
  if(!g.example&&!g.practice){
    renderGroupSplits(splitHost,s,{kind:'decision',id:e.id,group:g,decisionId:e.id,toggleBtn:splitToggle,onDone:()=>render?.(true)})
  }
  const right=el(grid,'section',null,'panel')
  el(right,'h2',summary(plan.rows,g.items)||'Policy only')
  el(right,'p',openCount?count(openCount,'open thread')+(plan.due&&b.waiting.length?' · Check '+plan.due:''):'All approved actions completed on this revision.','note')
  const outstanding=new Map(e.pending.map(i=>[i.key,i]))
  browse(right,g.items,'saved threads',(list,item,n)=>{
    const r=plan.rows[n]
    const rec=receipts[item.key]
    const commentSent=['done','already_done','manual','dry_run'].includes(rec?.steps?.comment?.status)
    const closed=rec?.status==='closed'
    const stopped=rec?.status==='resolved'&&rec?.mode==='stopped'
    const resolved=rec?.status==='resolved'
    const label=closed?'Closed':stopped?'Stopped tracking':resolved?'Done':commentSent?'Sent · '+actionLabel(r.action,item,g.example):actionLabel(r.action,item,g.example)
    const box=el(list,'details',null,'saved-row')
    const sum=el(box,'summary')
    const titleSpan=el(sum,'span',null,'saved-title')
    renderThreadBadge(titleSpan,item)
    titleSpan.append(' · '+item.title)
    const badge=el(sum,'span',label,'saved-outcome')
    badge.dataset.action=closed||resolved?'Review':r.action
    badge.dataset.kind=item.type==='PR'?'pr':'issue'
    if(r.action==='Untouched')el(box,'p','Separate · stays in the inbox for its own review.','note')
    const metaParts=[]
    if(item.type==='PR'&&Number.isFinite(item.changedFiles))metaParts.push(count(item.changedFiles,'file')+' (+'+item.additions+' −'+item.deletions+')')
    for(const lbl of (item.labels||[]).slice(0,4))metaParts.push(lbl)
    if(metaParts.length)el(box,'div',metaParts.join(' · '),'meta-inline')
    if(rec){
      const row=el(box,'div',null,'receipt-row')
      const desc=closed?'Closed':stopped?'Stopped tracking locally (open on GitHub)':resolved?'Resolved':commentSent?'Sent':rec.note||rec.status
      el(row,'span',desc+(rec.at?' · '+stamp(rec.at):''),rec.status==='failed'||rec.status==='blocked'?'guard':'receipt-ok')
      if(rec.steps?.comment?.url)link(row,'View comment ↗',rec.steps.comment.url,'source')
    }
    if(r.action!=='Ask'&&r.action!=='Untouched')el(box,'p',r.reason)
    if(item.url)link(box,'Open '+thread(item)+' ↗',item.url)
    if(leftOut.length>1&&r.action==='Untouched')prSession(box,s,g.repo,item)
    if(r.reply){
      const compliance=r.action==='Ask'&&item.type==='PR'&&/\b(?:align\w*|compl(?:y|ian\w*)|conform\w*)\b/i.test(r.reply)
      if(compliance&&!commentSent){
        const rewrite=patchRequest(recorded)
        el(box,'h3','Suggested request · unsent')
        el(box,'p',rewrite)
        draftCopy(box,rewrite)
      }
      const original=compliance&&!commentSent?details(box,'Original saved question'):box
      if(!compliance||commentSent){
        const title=commentSent?'Sent reply':r.action==='Ask'&&item.type==='PR'?'Requested change · unsent':'Unsent reply'
        el(original,'h3',title)
      }
      el(original,'p',r.reply)
      if(!commentSent){
        draftCopy(original,r.reply)
        link(original,'Send or mark sent in Follow-up →',followRoute(e.id),'plain')
      }
    }
    const pending=outstanding.get(item.key)
    if(pending){
      if(r.action!=='Ask')el(box,'p',r.next,'note')
      if(!g.example)button(box,'Check GitHub status',async()=>{
        const n=turn()
        await request('/reconcile',pending)
        if(n===turn())await render()
      })
    }else if(r.action!=='Untouched')el(box,'p','Completed on this revision.','note')
  },{Separate:n=>plan.rows[n].action==='Untouched',Pending:n=>outstanding.has(plan.rows[n].key)})
}
