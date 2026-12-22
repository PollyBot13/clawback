// Quiet-UI OpenClaw advice inset rendered at the TOP of the Right panel on BOTH
// single-thread (#case) and multi-thread (#group) screens (promotes Discuss in OpenClaw ↗
// and Verify against main ↗ + re-evaluation with live test findings; zero PR-launch CTA in Inbox).
import {adviseCaseControl,adviseSingle,expandSeedControl} from './brief.js'
import {hasRunningJobFor,startBackgroundJob} from './jobs-ui.js'
import {renderInlineModelSwitcher} from './model-picker.js'
import {button,details,el,reviewChatButton,stamp,verifyChatButton} from './view.js'
import {formatCloseReason} from './workflow.js'

const OUTCOME_TEXT={
  'Open superseding PR':'Superseding PR in Follow-up',
  'Adopt PR':'Build on candidate PR in Follow-up',
  'Work on new PR':'New PR in Follow-up',
  'Close cluster':'Close cluster',
  'Request evidence':'Ask authors',
  'Split scope':'Split leftover scope',
  'Keep open':'Track in Follow-up'
}

function recTone(kind,advice,outcomeLabel){
  const txt=String(kind==='group'?(advice?.outcome||outcomeLabel||''):(outcomeLabel||advice?.action||'')).toLowerCase()
  if(/superseding pr|adopt pr|new pr|review|work on pr/.test(txt))return 'pr'
  if(/close|fixed|duplicate|not planned/.test(txt))return 'close'
  if(/ask|request|split/.test(txt))return 'wait'
  return 'info'
}

export function prCueFor(item,advice){
  if(!item||item.type!=='PR'||!advice?.prStrategy?.prs?.length)return ''
  const row=advice.prStrategy.prs.find(r=>r.id===item.id)
  if(!row)return ''
  if(row.status==='candidate')return 'Candidate PR'
  if(row.status==='supersede')return row.closeRef?'Supersede ('+row.closeRef+')':'Reusable fix · salvage'
  if(row.status==='partial')return 'Partial coverage'
  if(row.status==='close')return row.closeCategory?formatCloseReason(row.closeCategory,row.closeRef):'Off-topic · close PR'
  return ''
}

function renderMainCheckLine(box,mc){
  if(!mc)return
  const parts=[]
  if(mc.mainSha)parts.push('Checked against '+(mc.defaultBranch||'main')+' ('+mc.mainSha+')')
  const dirty=(mc.prChecks||[]).filter(p=>p.mergeable===false||p.mergeableState==='dirty')
  const dirtyIds=new Set(dirty.map(p=>p.id))
  const behindOnly=(mc.prChecks||[]).filter(p=>!dirtyIds.has(p.id)&&Number.isFinite(p.behindBy)&&p.behindBy>0)
  if(dirty.length){
    const txt=dirty.map(p=>'#'+p.id+(Number.isFinite(p.behindBy)&&p.behindBy>0?' ('+p.behindBy+' behind)':'')).join(', ')
    parts.push(txt+(dirty.length===1?' has merge conflicts':' have merge conflicts'))
  }
  if(behindOnly.length)parts.push(behindOnly.map(p=>'#'+p.id+' ('+p.behindBy+' behind)').join(', '))
  if(mc.recentMerged?.length){
    parts.push('Recent merged on main: '+mc.recentMerged.slice(0,3).map(m=>'#'+m.id).join(', '))
  }
  if(parts.length)el(box,'p',parts.join(' · '),'main-check-line')
}

export function appendInlineMarkdown(parent,text){
  const re=/(\*\*[^*\n]+\*\*|`[^`\n]+`|\*(?!\s)[^*\n]+(?<!\s)\*)/g
  let last=0, m
  while((m=re.exec(text))!==null){
    if(m.index>last)parent.append(text.slice(last,m.index))
    const tok=m[0]
    if(tok.startsWith('**'))el(parent,'strong',tok.slice(2,-2))
    else if(tok.startsWith('`'))el(parent,'code',tok.slice(1,-1))
    else el(parent,'em',tok.slice(1,-1))
    last=m.index+tok.length
  }
  if(last<text.length)parent.append(text.slice(last))
}

function renderFormattedSummary(parent,md){
  const box=el(parent,'div',null,'verify-preview')
  const lines=String(md||'').replace(/\r\n/g,'\n').split('\n')
  let inCode=false, codeLines=[], ul=null
  const flushUl=()=>{ul=null}
  for(const raw of lines){
    const trimmed=raw.trim()
    if(trimmed.startsWith('```')){
      flushUl()
      if(inCode){
        el(box,'pre',codeLines.join('\n'))
        codeLines=[]
        inCode=false
      }else{
        inCode=true
      }
      continue
    }
    if(inCode){codeLines.push(raw);continue}
    if(!trimmed){flushUl();continue}
    const headingMatch=trimmed.match(/^#{1,4}\s+(.+)$/)
    if(headingMatch){
      flushUl()
      const h=el(box,'h4',null,'verify-heading')
      appendInlineMarkdown(h,headingMatch[1].trim())
      continue
    }
    if(/^[-*•]\s+/.test(trimmed)){
      if(!ul)ul=el(box,'ul')
      const li=el(ul,'li')
      appendInlineMarkdown(li,trimmed.replace(/^[-*•]\s+/,''))
      continue
    }
    flushUl()
    const p=el(box,'p')
    appendInlineMarkdown(p,trimmed)
  }
  if(inCode&&codeLines.length)el(box,'pre',codeLines.join('\n'))
  return box
}

function renderOpenShellBanner(parent,sandbox){
  if(!sandbox||sandbox.backend!=='openshell')return null
  const state=sandbox.state||(sandbox.verified?'verified_enforcement':'evidence_unavailable')
  const verified=state==='verified_enforcement'&&sandbox.verified!==false
  const blocked=Number(sandbox.blockedCount||0)
  const toneClass=verified
    ?(blocked>0?' has-blocks':'')
    :state==='evidence_unavailable'
      ?' is-unavailable'
      :' has-blocks'
  const banner=el(parent,'div',null,'openshell-banner'+toneClass)
  const head=el(banner,'div',null,'openshell-banner-head')
  el(head,'span','NVIDIA OpenShell','openshell-tag')
  const headline=verified
    ?(blocked>0
      ?('Verified enforcement · blocked '+blocked+' out-of-policy action'+(blocked===1?'':'s'))
      :'Verified enforcement · 0 violations')
    :state==='uncorrelated_telemetry'
      ?'Telemetry uncorrelated (isolation unverified)'
      :state==='collection_failed'
        ?'Telemetry collection failed (isolation unverified)'
        :'Sandbox evidence unavailable'
  el(head,'strong',headline)
  const metaParts=[]
  if(sandbox.sandboxName)metaParts.push(sandbox.sandboxName)
  if(sandbox.policyHash)metaParts.push('policy '+String(sandbox.policyHash).slice(0,10))
  if(sandbox.executionId)metaParts.push(String(sandbox.executionId).slice(0,14))
  if(verified&&Number.isFinite(sandbox.allowedCount)&&(sandbox.allowedCount>0||blocked>0))metaParts.push(sandbox.allowedCount+' allowed')
  else if(sandbox.phase)metaParts.push('sandbox '+String(sandbox.phase).toLowerCase())
  if(metaParts.length)el(head,'span',metaParts.join(' · '),'openshell-meta')
  if(!verified&&sandbox.reason){
    el(banner,'p',sandbox.reason,'openshell-reason')
  }
  if(Array.isArray(sandbox.blockedEvents)&&sandbox.blockedEvents.length){
    const ul=el(banner,'ul',null,'openshell-events')
    for(const ev of sandbox.blockedEvents.slice(0,5)){
      const li=el(ul,'li')
      el(li,'code',(ev.kind||'DENIED')+' ['+(ev.layer||'policy')+']')
      li.append(' '+(ev.target||ev.detail||''))
    }
  }
  return banner
}

function renderVerificationDrawer(box,{state,kind,adviseInput,onAdviseReady,verification,chatTarget,hasVerifySession}){
  const hasSaved=Boolean(verification?.summary)
  const isManual=verification?.source==='manual'
  const sb=isManual?null:verification?.sandbox
  const sbState=sb?.state||(sb?.verified?'verified_enforcement':null)
  const sbSuffix=isManual
    ?' · manual findings'
    :sb?.backend!=='openshell'
      ?''
      :sbState==='verified_enforcement'
        ?(sb.blockedCount?(' · OpenShell verified · blocked '+sb.blockedCount):' · OpenShell verified')
        :sbState==='uncorrelated_telemetry'
          ?' · OpenShell uncorrelated'
          :sbState==='collection_failed'
            ?' · OpenShell collection failed'
            :' · OpenShell unverified'
  const det=details(box,hasSaved?'Live verification findings ('+stamp(verification.at)+sbSuffix+')':'Verification findings & manual re-evaluate')
  det.classList.add('verify-attach')
  if(!isManual&&sb?.backend==='openshell')renderOpenShellBanner(det,sb)
  const preview=hasSaved?renderFormattedSummary(det,verification.summary):null
  const area=el(det,'textarea')
  area.rows=5
  area.setAttribute('aria-label','Verification findings from OpenClaw')
  area.placeholder='Paste or edit verification findings (e.g. checked commit, repro yes/no, key evidence)…'
  area.value=verification?.summary||''
  area.hidden=hasSaved
  const bar=el(det,'div',null,'verify-attach-actions')
  if(hasSaved){
    const editBtn=button(bar,'Edit findings',()=>{
      const editing=area.hidden
      area.hidden=!editing
      if(preview)preview.hidden=editing
      editBtn.textContent=editing?'Preview findings':'Edit findings'
      if(editing)area.focus()
    },'inline-action')
    void editBtn
  }
  const makeInput=()=>{
    const base=typeof adviseInput==='function'?adviseInput():adviseInput
    const summary=area.value.trim()
    if(!summary)throw Error('Paste verification findings from your OpenClaw session first.')
    return {...base,verification:summary}
  }
  if(kind==='group'){
    adviseCaseControl(bar,makeInput,onAdviseReady,{label:'Re-evaluate with test results',cls:'btn-neutral'})
  }else{
    adviseSingle(bar,makeInput,onAdviseReady,{label:'Re-evaluate with test results',cls:'btn-neutral'})
  }
  if(chatTarget){
    verifyChatButton(bar,state,{...chatTarget,label:hasVerifySession?'Open verify chat ↗':'Verify interactively in chat ↗',cls:'inline-action'})
  }
  return det
}

function backgroundVerifyButton(parent,state,kind,chatTarget){
  if(!state||state.example||!chatTarget)return null
  return button(parent,'Verify against main',async()=>{
    await startBackgroundJob({
      kind:'verify',
      targetKind:kind,
      id:chatTarget.id,
      key:chatTarget.key
    })
  },'inline-action')
}

export function renderUnifiedAdviceCard(parent,{
  state,
  kind,
  advice,
  outcomeLabel,
  stale=false,
  emptyText,
  adviseInput,
  onAdviseReady,
  chatTarget,
  expandConfig=null,
  verification=null
}){
  if(state?.example)return null
  const box=el(parent,'section',null,'quiet-inset advice-card')
  const vKey=chatTarget?('verify:'+chatTarget.kind+':'+(chatTarget.kind==='thread'?chatTarget.key:chatTarget.id)):''
  const hasVerifySession=Boolean(vKey&&state.verifySessions?.[vKey])
  let verifyDrawer=null

  if(advice){
    const head=el(box,'div',null,'quiet-inset-head')
    el(head,'h2',kind==='group'?'OpenClaw closure plan':'OpenClaw advice')
    let recValue=kind==='group'?(OUTCOME_TEXT[advice.outcome]||outcomeLabel||''):(outcomeLabel||'')
    if(kind==='group'&&advice.outcome==='Close cluster'&&advice.closeCategory){
      recValue='Close · '+formatCloseReason(advice.closeCategory,advice.closeRef)
    }
    if(recValue){
      const rec=el(box,'div',null,'advice-rec-banner')
      rec.dataset.tone=recTone(kind,advice,recValue)
      el(rec,'span','Recommended','advice-rec-tag')
      el(rec,'strong',recValue,'advice-rec-text')
    }
    if(stale)el(box,'p','Thread updated since this assessment — refresh advice to recheck.','guard')
    if(advice.summary)el(box,'p',advice.summary)
    if(advice.reason&&advice.reason!==advice.summary)el(box,'p',advice.reason,'note')
    if(advice.prStrategy?.summary&&advice.prStrategy.summary!==advice.reason){
      el(box,'p',advice.prStrategy.summary,'note')
    }
    renderMainCheckLine(box,advice.mainCheck)
    if(advice.unknowns?.length){
      const ul=el(box,'ul',null,'advice-unknowns')
      for(const u of advice.unknowns.slice(0,2))el(ul,'li',u)
    }
    if(advice.splitHint?.title){
      el(box,'p','Suggested split issue: '+advice.splitHint.title,'note')
    }
    const act=el(box,'div',null,'advice-card-actions')
    if(kind==='group'){
      adviseCaseControl(act,adviseInput,onAdviseReady,{label:'Refresh advice',cls:'inline-action'})
    }else{
      adviseSingle(act,adviseInput,onAdviseReady,{label:'Refresh advice',cls:'inline-action'})
    }
    if(expandConfig){
      expandSeedControl(act,expandConfig.inputFn,expandConfig.onReady,{label:expandConfig.label||'Expand related threads',cls:'inline-action'})
    }
    if(chatTarget){
      reviewChatButton(act,state,{...chatTarget,label:'Discuss in OpenClaw ↗'})
      backgroundVerifyButton(act,state,kind,chatTarget)
    }
    verifyDrawer=renderVerificationDrawer(box,{state,kind,adviseInput,onAdviseReady,verification,chatTarget,hasVerifySession})
    const foot=el(box,'div',null,'advice-card-foot')
    el(foot,'span','Generated by '+(advice.model||'OpenClaw default')+' · '+stamp(advice.at),'note')
    renderInlineModelSwitcher(foot,state,{prefix:'Next run: '})
    return box
  }

  const targetHref=chatTarget
    ?(chatTarget.kind==='thread'?'#case/'+encodeURIComponent(chatTarget.key):'#group/'+chatTarget.id)
    :''
  const advisingNow=hasRunningJobFor({href:targetHref,kinds:['advise','intake','load-next','add-thread','expand']})
  const head=el(box,'div',null,'quiet-inset-head')
  el(head,'h2',kind==='group'?'OpenClaw closure plan':'OpenClaw advice')
  el(box,'p',advisingNow?'OpenClaw is preparing advice in the background — this panel updates automatically when ready.':emptyText,'note')
  const act=el(box,'div',null,'advice-card-actions')
  if(kind==='group'){
    adviseCaseControl(act,adviseInput,onAdviseReady,{label:advisingNow?'Refresh advice':'Get OpenClaw advice',cls:'btn-neutral'})
  }else{
    adviseSingle(act,adviseInput,onAdviseReady,{label:advisingNow?'Refresh advice':'Get OpenClaw advice',cls:'btn-neutral'})
  }
  if(expandConfig){
    expandSeedControl(act,expandConfig.inputFn,expandConfig.onReady,{label:expandConfig.label||'Expand related threads',cls:'inline-action'})
  }
  if(chatTarget){
    reviewChatButton(act,state,{...chatTarget,label:'Discuss in OpenClaw ↗'})
    backgroundVerifyButton(act,state,kind,chatTarget)
  }
  verifyDrawer=renderVerificationDrawer(box,{state,kind,adviseInput,onAdviseReady,verification,chatTarget,hasVerifySession})
  const foot=el(box,'div',null,'advice-card-foot')
  el(foot,'span',advisingNow?'Generating advice in background…':'Not assessed yet','note')
  renderInlineModelSwitcher(foot,state,{prefix:'Model: '})
  return box
}
