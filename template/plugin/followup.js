// Unified two-column Follow-up Workspace (#followup/:id) — reuses the exact Inbox Case Desk grammar:
// Left: Multicolor closure bar, recorded policy, collapsed Closed/Stopped/Separate/Evidence, links.
// Right: Milestone inset (PR handoff + Link PR + Sync) -> Contextual preset -> Hairline rows with
//        ONE unified intent dropdown -> Proposed messages (individual PR credit + shared issue template) -> Single CTA.
import {button,caseRoute,count,details,el,link,main,notice,prChatButton,prSession,renderThreadBadge,request,reviewChatButton,stamp,threadLabel,turn} from './view.js'
import {actionLabel,patchRequest,summary} from './impact.js'
import {draftCopy} from './brief.js'
import {closeReasonNeedsRef,closureReplyFor,formatCloseReason,normalizeCloseRef} from './workflow.js'

const thread=i=>threadLabel(i)
export const followRoute=id=>'#followup/'+id
const savedRoute=id=>'#saved/'+id

export function executionBadge(e){
  const b=e.buckets
  if(!b)return e.pending.length?'Pending follow-up':'Earlier record'
  const parts=[]
  if(b.actionNeeded.length)parts.push(b.actionNeeded.length+' ready to send')
  if(b.waiting.length)parts.push(b.waiting.length+' awaiting follow-up')
  if(!parts.length&&b.completed.length)parts.push(b.completed.length+' complete')
  if(b.separate.length)parts.push(b.separate.length+' separate')
  return parts.join(' · ')||'Policy only'
}

export function followUpCard(parent,e){
  const a=link(parent,'',followRoute(e.id),'card')
  const prog=e.progress
  const meta=prog&&prog.total?' · '+prog.closed+' of '+prog.total+' closed':''
  el(a,'small','D-'+e.id+' · '+stamp(e.at)+meta)
  el(a,'h2',e.group.question)
  el(a,'p',e.plan.answer||e.group.plans[e.plan.choice].label,'actionline')
  el(a,'p',summary(e.plan.rows,e.group.items)||'Policy only','note')
  const replies=Object.values(e.receipts||{}).filter(r=>r?.latestReply)
  if(replies.length){
    const who=replies.length===1?'@'+replies[0].latestReply.author:replies.length+' threads'
    el(a,'span','Author replied · '+who,'tag tag-reply')
  }
  el(a,'span',executionBadge(e),'tag')
  if(e.buckets?.waiting?.length&&e.plan.due)el(a,'span','Check '+e.plan.due,'tag')
}

function effectiveReply(row,item,recorded){
  if(!row.reply)return {text:'',rewritten:false}
  const compliance=row.action==='Ask'&&item.type==='PR'&&/\b(?:align\w*|compl(?:y|ian\w*)|conform\w*)\b/i.test(row.reply)
  if(compliance)return {text:patchRequest(recorded),rewritten:true,original:row.reply}
  return {text:row.reply,rewritten:false}
}

function receiptLine(rec){
  if(!rec)return ''
  if(rec.status==='closed')return (rec.external?'Closed on GitHub (via PR/external)':'Closed')+(rec.at?' · '+stamp(rec.at):'')
  if(rec.status==='resolved')return (rec.mode==='stopped'?'Stopped tracking locally (open on GitHub)':'Resolved')+(rec.at?' · '+stamp(rec.at):'')
  if(rec.status==='sent')return 'Sent'+(rec.at?' · '+stamp(rec.at):'')
  if(rec.status==='blocked')return 'Blocked · '+(rec.note||'Recheck GitHub state.')
  if(rec.status==='failed')return 'Failed · '+(rec.note||'Retry this action.')
  return ''
}

const INTENT_CATEGORY={
  close_fixed:'Fixed on main',
  close_completed:'Fixed on main',
  close_solved:'Solved differently',
  close_superseded:'Superseded by',
  close_duplicate:'Duplicate',
  close_not_planned:'Not planned',
  close_na:'No longer applicable',
  close_pr:'Superseded by'
}
const CATEGORY_INTENT={
  'Fixed on main':'close_fixed',
  'Solved differently':'close_solved',
  'Superseded by':'close_superseded',
  'Duplicate':'close_duplicate',
  'Not planned':'close_not_planned',
  'No longer applicable':'close_na'
}
const CLOSE_INTENTS=new Set(['close_fixed','close_completed','close_solved','close_superseded','close_duplicate','close_not_planned','close_na','close_pr','reply_close','mark_done'])

function intentTone(intent){
  if(['close_fixed','close_completed','close_solved','mark_done'].includes(intent))return 'done'
  if(['close_superseded','close_duplicate','close_not_planned','close_na','close_pr','reply_close','retry'].includes(intent))return 'close'
  if(['reply','mark_sent','hold_pr'].includes(intent))return 'pr'
  return 'sep'
}

function defaultReplyForIntent(intent,item,row,rec,recorded,linkedPr,closeRef=''){
  const existing=effectiveReply(row,item,recorded).text
  const ref=normalizeCloseRef(closeRef||row.closeRef||(linkedPr?.number?'#'+linkedPr.number:''))
  if(intent==='retry'){
    if(rec?.lastAttempt?.reply)return rec.lastAttempt.reply
    if(existing)return existing
    if(rec?.lastAttempt?.close===false)return 'Thanks '+(item.author?'@'+item.author+', ':'')+'for the update! '
    const fallbackCat=item.type==='PR'?'Superseded by':(rec?.lastAttempt?.closeReason==='completed'?'Fixed on main':'Not planned')
    return closureReplyFor(item,fallbackCat,ref,recorded)
  }
  if(intent==='mark_sent'||intent==='mark_done')return existing
  if(intent==='reply_close'){
    const who=rec?.latestReply?.author?'@'+rec.latestReply.author:'the author'
    if(item.type==='PR'){
      return 'Thanks '+who+'! Closing PR #'+item.id+(ref?' as superseded by '+ref:'')+' while carrying forward useful work and preserving credit.'
    }
    return 'Thanks '+who+' for the update! Closing #'+item.id+(ref?' as resolved in '+ref:'')+'.'
  }
  if(intent==='reply'){
    const who=rec?.latestReply?.author?'@'+rec.latestReply.author+', ':''
    return 'Thanks '+who+'for the update! '
  }
  const cat=INTENT_CATEGORY[intent]
  if(cat){
    if(intent==='close_not_planned'&&existing&&row.closeCategory==='Not planned')return existing
    return closureReplyFor(item,cat,ref,recorded)
  }
  return ''
}

export function renderMulticolorProgress(parent,{closed=0,closedExternal=0,awaitingPr=0,waiting=0,stoppedTracking=0,separate=0,total=0,linkedPr=null}){
  const box=el(parent,'div',null,'multi-progress')
  const denom=Math.max(1,total)
  const open=Math.max(0,total-closed-stoppedTracking)
  const head=el(box,'div',null,'story-meta')
  el(head,'strong','Closure progress · '+closed+' of '+total+' closed')
  const rightMeta=[open?open+' open':'',stoppedTracking?stoppedTracking+' stopped locally':'',separate?separate+' separate':''].filter(Boolean).join(' · ')
  el(head,'span',rightMeta||'All done')
  const bar=el(box,'div',null,'multi-bar')
  const addSeg=(n,cls)=>{
    if(!n)return
    const s=el(bar,'div','',cls)
    s.style.width=(n/denom*100).toFixed(2)+'%'
  }
  addSeg(closed,'seg-closed')
  addSeg(awaitingPr,'seg-pr')
  addSeg(waiting,'seg-wait')
  addSeg(stoppedTracking,'seg-stopped')
  const leg=el(box,'div',null,'legend-row')
  const addLeg=(cls,txt)=>{
    const item=el(leg,'span',null,'leg '+cls)
    el(item,'i','')
    item.append(txt)
  }
  const closedNote=closedExternal&&linkedPr?.number
    ?closed+' closed ('+(closed-closedExternal)+' Clawback · '+closedExternal+' via #'+linkedPr.number+')'
    :closed+' closed'
  if(closed||!total)addLeg('leg-closed',closedNote)
  if(awaitingPr)addLeg('leg-pr',awaitingPr+' await PR')
  if(waiting)addLeg('leg-wait',waiting+' waiting')
  if(stoppedTracking)addLeg('leg-stopped',stoppedTracking+' stopped locally (open on GitHub)')
  return box
}

export function followUpCase(e,render,s,{followPicker,nextFollowUpHref,evidence}){
  const selfHref=followRoute(e.id)
  followPicker?.(s,selfHref)
  const {group:g,plan}=e
  const option=g.plans[plan.choice]
  const recorded=plan.answer||option.label
  const b=e.buckets||{actionNeeded:[],waiting:[],separate:[],completed:[]}
  const receipts=e.receipts||{}
  const prog=e.progress||{closed:b.completed.length,closedExternal:0,stoppedTracking:0,awaitingPr:0,waiting:b.actionNeeded.length+b.waiting.length,separate:b.separate.length,total:g.items.length-b.separate.length}
  const canWrite=Boolean(s.sandboxWrite&&!g.example)
  const trainingMode=Boolean(s.trainingMode&&!g.example&&!canWrite)
  const canRun=canWrite||trainingMode
  const meta=s.followupMeta?.['D-'+e.id]||{}
  const linkedPr=meta.linkedPr||null
  const hasPrWork=g.items.some(i=>i.type==='PR')||Boolean(linkedPr)

  const grid=el(main,'div',null,'grid shared')
  const left=el(grid,'section',null,'panel story')
  const right=el(grid,'section',null,'panel decision')

  // -------------------- LEFT COLUMN (Context, Multicolor Bar, Policy, Closed/Separate/Evidence) --------------------
  const leftMeta=el(left,'div',null,'story-meta')
  el(leftMeta,'span','D-'+e.id+' · '+stamp(e.at)+' · '+g.repo,'eyebrow')
  const h=el(left,'h1',g.question)
  document.title='Clawback · Follow-up · '+h.textContent

  renderMulticolorProgress(left,{...prog,linkedPr})

  const policyBox=el(left,'div',null,'quiet-inset')
  el(policyBox,'span','Recorded policy','section-label')
  el(policyBox,'p',recorded,'actionline')
  if(plan.reason)el(policyBox,'p',plan.reason,'note')
  const visibleWarnings=(plan.warnings||[]).filter(w=>{
    if(!/Local closure proposal only/i.test(w))return true
    if(canWrite)return false
    const m=w.match(/^#(\d+)\b/)
    if(!m)return true
    const closedItem=g.items.find(i=>String(i.id)===m[1])
    return !(closedItem&&receipts[closedItem.key]?.status==='closed')
  })
  if(visibleWarnings.length)el(policyBox,'p',visibleWarnings.join('\n'),'guard')

  // Collapsed Closed & Stopped-tracking disclosures
  const closedRows=b.completed.filter(entry=>{
    const rec=receipts[entry.key]
    return !(rec?.status==='resolved'&&rec?.mode==='stopped')
  })
  const stoppedRows=b.completed.filter(entry=>{
    const rec=receipts[entry.key]
    return rec?.status==='resolved'&&rec?.mode==='stopped'
  })

  if(closedRows.length){
    const det=details(left,'Closed · '+closedRows.length+' ('+closedRows.slice(0,4).map(x=>'#'+x.id).join(', ')+(closedRows.length>4?'…':'')+')')
    for(const entry of closedRows){
      const item=g.items[entry.index]
      const rec=receipts[item.key]
      const rowEl=el(det,'div',null,'completed-row')
      const top=el(rowEl,'div',null,'receipt-row')
      if(item.url){
        const a=link(top,'',item.url,'quiet-link')
        renderThreadBadge(a,item)
        a.append(' · '+item.title+' ↗')
      }else{
        const strong=el(top,'strong')
        renderThreadBadge(strong,item)
        strong.append(' · '+item.title)
      }
      el(top,'span',receiptLine(rec)||'Closed','note')
      if(rec?.steps?.comment?.url)link(rowEl,'View comment ↗',rec.steps.comment.url,'plain')
      if(canRun&&rec?.status==='closed'){
        button(rowEl,'Reopen',async()=>{
          const res=await request('/decision/reopen',{id:e.id,key:item.key})
          notice.textContent=receiptLine(res.receipt)||'Reopened.'
          await render(true)
        },'inline-action')
      }else if(rec?.mode==='manual'){
        button(rowEl,'Reopen follow-up',async()=>{
          await request('/decision/mark',{id:e.id,key:item.key,state:'pending'})
          await render(true)
        },'inline-action')
      }
    }
  }
  if(stoppedRows.length){
    const det=details(left,'Stopped tracking locally · '+stoppedRows.length+' (open on GitHub)')
    for(const entry of stoppedRows){
      const item=g.items[entry.index]
      const rowEl=el(det,'div',null,'completed-row')
      const strong=el(rowEl,'strong')
      renderThreadBadge(strong,item)
      strong.append(' · '+item.title)
      button(rowEl,'Resume tracking',async()=>{
        await request('/decision/mark',{id:e.id,key:item.key,state:'pending'})
        await render(true)
      },'inline-action')
    }
  }
  if(b.separate.length){
    const det=details(left,'Separate · '+b.separate.length+' (stays in Inbox)')
    for(const entry of b.separate){
      const item=g.items[entry.index]
      const rowEl=el(det,'div',null,'completed-row')
      if(item.url){
        const a=link(rowEl,'',item.url,'quiet-link')
        renderThreadBadge(a,item)
        a.append(' · '+item.title+' ↗')
      }else{
        const strong=el(rowEl,'strong')
        renderThreadBadge(strong,item)
        strong.append(' · '+item.title)
      }
      el(rowEl,'p',item.exclusion?item.why:'Left for separate review.','note')
      const inboxRow=s.inbox.find(r=>r.packet.key===item.key)
      if(inboxRow)link(rowEl,'Open '+thread(item)+' in Inbox →',caseRoute(inboxRow),'plain')
      prSession(rowEl,s,g.repo,item,{label:item.type==='PR'?'Review PR in OpenClaw':'Work on PR'})
    }
  }
  if(evidence)evidence(left,g)

  const leftLinks=el(left,'div',null,'story-links')
  link(leftLinks,'Decision record →',savedRoute(e.id),'plain')
  reviewChatButton(leftLinks,s,{kind:'decision',id:e.id})
  if(g.practice){
    const live=s.groups.find(item=>item.family===g.family)
    if(live)link(leftLinks,'Edit the current practice plan →','#group/'+live.id,'plain')
  }

  // -------------------- RIGHT COLUMN (Milestone Inset -> Contextual Preset -> Unified Intent Rows -> Proposed Messages -> Single CTA) --------------------
  const openEntries=[...b.actionNeeded,...b.waiting]
  // Order: failed/blocked -> author replied -> ready to send -> awaiting/held
  openEntries.sort((a,c)=>{
    const ra=receipts[a.key], rc=receipts[c.key]
    const rank=(entry,rec)=>{
      if(rec?.status==='failed'||rec?.status==='blocked')return 0
      if(rec?.latestReply)return 1
      if(b.actionNeeded.some(x=>x.key===entry.key))return 2
      return 3
    }
    return rank(a,ra)-rank(c,rc)||a.id-c.id
  })

  // Milestone Inset at top of Right column
  const milestone=el(right,'section',null,'quiet-inset')
  const mHead=el(milestone,'div',null,'quiet-inset-head')
  const mTitle=el(mHead,'h2')
  const syncMeta=el(mHead,'span',null,'sync-meta')

  let showLinkForm=false
  const linkFormHost=el(milestone,'div')

  function renderMilestone(){
    mTitle.replaceChildren()
    syncMeta.replaceChildren()
    linkFormHost.replaceChildren()
    const syncLabel=s.settings?.lastReplySyncAt?'Synced '+stamp(s.settings.lastReplySyncAt):'Live check'
    if(linkedPr){
      const prLabel=linkedPr.repo&&linkedPr.repo.toLowerCase()!==g.repo.toLowerCase()
        ?linkedPr.repo+'#'+linkedPr.number
        :'PR #'+linkedPr.number
      link(mTitle,prLabel+' ↗',linkedPr.url,'quiet-link')
      const pillText=linkedPr.mergedToDefault
        ?'Merged to '+(linkedPr.defaultBranch||'main')
        :linkedPr.merged
          ?'Merged to '+linkedPr.baseRef
          :linkedPr.draft?'Draft':linkedPr.state==='closed'?'Closed unmerged':'Open'
      const pillCls=linkedPr.mergedToDefault?'pill-earned-ok':linkedPr.state==='closed'?'pill-earned-warn':'pill-earned-info'
      el(mTitle,'span',pillText,'pill-earned '+pillCls)
      button(syncMeta,'Change',()=>{showLinkForm=!showLinkForm;renderMilestone()},'inline-action')
      button(syncMeta,'Unlink',async()=>{
        await request('/decision/link-pr',{id:e.id,unlink:true})
        notice.textContent='Unlinked '+prLabel+'.'
        await render(true)
      },'inline-action')
    }else if(hasPrWork&&!g.example){
      mTitle.append('Superseding / target PR')
      el(mTitle,'span','Not linked','pill-earned pill-earned-muted')
    }else if(prog.failed){
      mTitle.append('Needs retry')
      el(mTitle,'span',count(prog.failed,'failed write'),'pill-earned pill-earned-warn')
    }else if(prog.replied){
      mTitle.append('Author replies awaiting action')
      el(mTitle,'span',count(prog.replied,'reply'),'pill-earned pill-earned-info')
    }else if(b.actionNeeded.length){
      mTitle.append('Ready to execute')
      el(mTitle,'span',count(b.actionNeeded.length,'action'),'pill-earned pill-earned-info')
    }else{
      mTitle.append('Tracking follow-up')
      if(plan.due)el(mTitle,'span','Check '+plan.due,'pill-earned pill-earned-muted')
    }
    if(!g.example){
      el(syncMeta,'span',syncLabel)
      const checkBtn=button(syncMeta,'Check GitHub',async()=>{
        checkBtn.textContent='Checking GitHub…'
        const res=await request('/followup/sync',{decisionId:e.id})
        notice.textContent='Checked '+count(res.checked,'thread')+(res.replied?' · '+count(res.replied,'reply')+' found':'')+(res.closed?' · '+count(res.closed,'closed on GitHub'):'')+'.'
        await render(true)
      },'inline-action')
      checkBtn.title='Check GitHub for new author replies, linked PR merge status, and external closures'
    }

    if(linkedPr){
      const prLabel=linkedPr.repo&&linkedPr.repo.toLowerCase()!==g.repo.toLowerCase()
        ?linkedPr.repo+'#'+linkedPr.number
        :'PR #'+linkedPr.number
      const desc=linkedPr.mergedToDefault
        ?(prog.closedExternal?'GitHub already closed '+count(prog.closedExternal,'thread')+' via '+prLabel+'. Review remaining '+count(openEntries.length,'open thread')+' below.':prLabel+' merged to '+(linkedPr.defaultBranch||'main')+'. Review remaining '+count(openEntries.length,'open thread')+' below before closing.')
        :linkedPr.state==='closed'&&!linkedPr.merged
          ?prLabel+' closed without merge. Link a replacement PR or pivot the closure plan below.'
          :'Tracking '+prLabel+' ('+linkedPr.title+'). Status auto-checks live on GitHub.'
      el(linkFormHost,'p',desc)
      if(!g.example&&!showLinkForm&&!linkedPr.mergedToDefault&&linkedPr.state!=='closed'){
        const chatRow=el(linkFormHost,'div',null,'milestone-actions')
        prChatButton(chatRow,s,{kind:'decision',id:e.id,label:'Open PR handoff chat ↗'})
      }
    }else if(hasPrWork&&!g.example){
      el(linkFormHost,'p','Start the PR session in OpenClaw when ready, or attach an existing PR number or URL to track merge status automatically.')
    }else if(!g.example&&openEntries.length){
      el(linkFormHost,'p','Ready to implement or link a fix? Open a PR handoff chat in OpenClaw with full case context, or attach an existing PR.')
    }else if(!openEntries.length){
      el(linkFormHost,'p','All active threads in D-'+e.id+' are complete.')
    }

    if(!g.example&&(showLinkForm||(!linkedPr&&openEntries.length>0))){
      const row=el(linkFormHost,'div',null,'milestone-actions')
      prChatButton(row,s,{kind:'decision',id:e.id,label:'Open PR handoff chat ↗'})
      const prInput=el(row,'input')
      prInput.placeholder='Attach PR # or URL (e.g. #231400)'
      prInput.setAttribute('aria-label','Attach replacement PR number or URL')
      button(row,'Link PR',async()=>{
        const res=await request('/decision/link-pr',{id:e.id,prRef:prInput.value})
        const lp=res.meta?.linkedPr
        const lbl=lp?(lp.repo&&lp.repo.toLowerCase()!==g.repo.toLowerCase()?lp.repo+'#'+lp.number:'PR #'+lp.number):''
        notice.textContent=lp?'Linked '+lbl+(res.reconciledClosed?' · '+count(res.reconciledClosed,'issue')+' already closed on GitHub':'')+'.':'Updated.'
        await render(true)
      },'btn-neutral')
    }
  }
  renderMilestone()

  // Live auto-refresh of linked PR status (open -> merged/closed) while viewing #followup/:id
  if(!g.example&&linkedPr&&!linkedPr.mergedToDefault){
    const viewTurn=turn()
    let prPoll=null
    const stopPoll=()=>{if(prPoll){clearInterval(prPoll);prPoll=null}}
    const checkLinkedPr=async()=>{
      if(viewTurn!==turn()){stopPoll();return}
      try{
        const res=await request('/decision/refresh-pr',{id:e.id})
        if(viewTurn!==turn()){stopPoll();return}
        if(res?.changed){
          stopPoll()
          const lp=res.meta?.linkedPr
          if(lp?.mergedToDefault)notice.textContent='PR #'+lp.number+' merged to '+(lp.defaultBranch||'main')+'!'
          await render(true)
        }
      }catch{}
    }
    const checkedMs=linkedPr.checkedAt?Date.parse(linkedPr.checkedAt):0
    if(!checkedMs||Date.now()-checkedMs>15_000)checkLinkedPr()
    prPoll=setInterval(checkLinkedPr,30_000)
    window.addEventListener('hashchange',stopPoll,{once:true})
  }

  if(!openEntries.length){
    const doneFoot=el(right,'div',null,'action-buttons')
    const nextHref=nextFollowUpHref?.(s,selfHref)||'#follow'
    link(doneFoot,nextHref==='#follow'?'Back to Follow-up →':'Next follow-up →',nextHref,'primary')
    link(doneFoot,'View decision record →',savedRoute(e.id),'plain')
    return
  }

  // Per-row staged Follow-up intents (unified Inbox two-step grammar: set intent -> review Proposed messages -> click one bottom CTA!)
  const staged=new Map()
  for(const entry of openEntries){
    const item=g.items[entry.index]
    const row=plan.rows[entry.index]
    const rec=receipts[item.key]
    const isActionNeeded=b.actionNeeded.some(x=>x.key===item.key)
    const closes=row.action==='Close'||row.action==='Decline'
    let intent=hasPrWork&&canRun?'hold_pr':'hold'
    if(rec?.status==='failed'||rec?.status==='blocked')intent='retry'
    else if(rec?.latestReply)intent=item.type==='PR'?'reply_close':'reply'
    else if(isActionNeeded){
      if(!canRun)intent=closes?'mark_done':'mark_sent'
      else if(closes){
        intent=row.closeCategory&&CATEGORY_INTENT[row.closeCategory]
          ?CATEGORY_INTENT[row.closeCategory]
          :(item.type==='PR'?'close_superseded':(row.closeReason==='completed'?'close_fixed':'close_not_planned'))
      }else intent='reply'
    }else if(row.holdReason==='await_pr'||row.holdReason==='track_pr'||row.action==='Review'){
      intent='hold_pr'
    }
    const initRef=normalizeCloseRef(row.closeRef||(linkedPr?.number?'#'+linkedPr.number:''))
    staged.set(item.key,{
      intent,
      closeRef:initRef,
      reply:defaultReplyForIntent(intent,item,row,rec,recorded,linkedPr,initRef),
      customized:false
    })
  }

  // Contextual suggestion strip + Quick set ▾
  const strip=el(right,'div',null,'preset-bar')
  const stripLeft=el(strip,'div',null,'preset-tools')
  const tallyRight=el(strip,'div',null,'note')
  tallyRight.style.margin='0'
  const quickHost=el(right,'div',null,'quick-menu')
  quickHost.hidden=true

  const stageEligible=mode=>{
    for(const entry of openEntries){
      const item=g.items[entry.index]
      const row=plan.rows[entry.index]
      const rec=receipts[item.key]
      const st=staged.get(item.key)
      if(mode==='replies'&&!rec?.latestReply)continue
      if(mode==='merged'){
        if(st.customized)continue
        st.intent=item.type==='PR'?'close_superseded':'close_fixed'
        if(linkedPr?.number&&!st.closeRef)st.closeRef='#'+linkedPr.number
        st.reply=defaultReplyForIntent(st.intent,item,row,rec,recorded,linkedPr,st.closeRef)
      }else if(['close_fixed','close_superseded','close_duplicate','close_not_planned'].includes(mode)){
        st.intent=item.type==='PR'&&mode==='close_fixed'?'close_superseded':mode
        st.reply=defaultReplyForIntent(st.intent,item,row,rec,recorded,linkedPr,st.closeRef)
        st.customized=false
      }else if(mode==='hold'){
        st.intent=hasPrWork?'hold_pr':'hold'
        st.reply=''
        st.customized=false
      }else if(mode==='stop_tracking'){
        st.intent='stop_tracking'
        st.reply=''
        st.customized=false
      }else if(mode==='replies'){
        st.intent=item.type==='PR'?'reply_close':'reply'
        st.reply=defaultReplyForIntent(st.intent,item,row,rec,recorded,linkedPr,st.closeRef)
      }
    }
    drawRows()
  }

  if(linkedPr?.mergedToDefault){
    button(stripLeft,'Stage '+openEntries.length+' closures (via #'+linkedPr.number+')',()=>stageEligible('merged'),'ctx-pill')
  }else if(prog.replied){
    button(stripLeft,'Stage '+count(prog.replied,'reply'),()=>stageEligible('replies'),'ctx-pill')
  }else if(b.actionNeeded.length&&canRun){
    el(stripLeft,'span',count(b.actionNeeded.length,'ready action')+' staged','note')
  }
  const qToggle=button(stripLeft,'Quick set ▾',()=>{
    quickHost.hidden=!quickHost.hidden
    qToggle.setAttribute('aria-expanded',String(!quickHost.hidden))
  },'inline-action')
  qToggle.setAttribute('aria-expanded','false')
  if(canRun){
    button(quickHost,'Close all · Fixed on main',()=>stageEligible('close_fixed'),'inline-action')
    button(quickHost,'Close all · Superseded',()=>stageEligible('close_superseded'),'inline-action')
    button(quickHost,'Close all · Duplicate',()=>stageEligible('close_duplicate'),'inline-action')
    button(quickHost,'Close all · Not planned',()=>stageEligible('close_not_planned'),'inline-action')
  }
  button(quickHost,'Hold all',()=>stageEligible('hold'),'inline-action')
  button(quickHost,'Stop tracking locally (leaves open on GitHub)',()=>stageEligible('stop_tracking'),'inline-action')

  const rowsHost=el(right,'div')
  const msgHost=el(right,'section',null,'proposed-messages')
  const liveConfirmHost=el(right,'div')
  const footer=el(right,'footer')
  const commitBtn=button(footer,'',()=>requestCommit(),'primary')
  const footHint=el(footer,'span','','note')
  footHint.style.marginLeft='auto'

  let individualizeShared=false

  function intentOptions(item,row,rec,isActionNeeded){
    const opts=[]
    if(rec?.status==='failed'||rec?.status==='blocked')opts.push(['retry','Retry write'])
    if(!canRun){
      if(isActionNeeded)opts.push([row.action==='Close'||row.action==='Decline'?'mark_done':'mark_sent',row.action==='Close'||row.action==='Decline'?'Mark done':'Mark sent'])
      opts.push(['mark_resolved','Mark resolved'])
      opts.push(['stop_tracking','Stop tracking locally'])
      opts.push(['hold','Hold · Keep waiting'])
      return opts
    }
    if(item.type==='PR'){
      opts.push(['reply_close','Reply & close PR'])
      opts.push(['close_superseded','Close PR · Superseded'])
      opts.push(['close_not_planned','Close PR · Not planned'])
      opts.push(['close_duplicate','Close PR · Duplicate'])
      opts.push(['close_na','Close PR · No longer applicable'])
      opts.push(['reply','Reply & keep open'])
      opts.push(['hold_pr','Hold · Await PR'])
      opts.push(['stop_tracking','Stop tracking locally'])
    }else{
      opts.push(['close_fixed','Close · Fixed on main'])
      opts.push(['close_solved','Close · Solved differently'])
      opts.push(['close_superseded','Close · Superseded by…'])
      opts.push(['close_duplicate','Close · Duplicate of…'])
      opts.push(['close_not_planned','Close · Not planned'])
      opts.push(['close_na','Close · No longer applicable'])
      opts.push(['reply','Reply & keep open'])
      opts.push([hasPrWork?'hold_pr':'hold',hasPrWork?'Hold · Track for PR':'Hold · Keep waiting'])
      opts.push(['stop_tracking','Stop tracking locally'])
    }
    return opts
  }

  function activeActions(){
    return openEntries
      .map(entry=>({entry,item:g.items[entry.index],row:plan.rows[entry.index],rec:receipts[entry.key],st:staged.get(entry.key)}))
      .filter(x=>x.st&&x.st.intent!=='hold'&&x.st.intent!=='hold_pr')
  }

  function drawMessages(){
    msgHost.replaceChildren()
    const active=activeActions()
    const withMsg=active.filter(x=>!['stop_tracking','mark_resolved'].includes(x.st.intent))
    if(!withMsg.length){
      msgHost.hidden=true
      return
    }
    msgHost.hidden=false
    const head=el(msgHost,'div',null,'proposed-head')
    el(head,'h3','Proposed messages · '+withMsg.length)
    const heldCount=openEntries.length-active.length
    if(heldCount)el(head,'p',heldCount===1?'1 held row stays quiet.':heldCount+' held rows stay quiet.','note')

    // PRs ALWAYS get individual contributor-credit cards; identical issue closures share one template unless expanded.
    const prCards=withMsg.filter(x=>x.item.type==='PR')
    const issueCards=withMsg.filter(x=>x.item.type!=='PR')
    const canShareIssues=!individualizeShared&&issueCards.length>=2&&
      issueCards.every(x=>x.st.intent===issueCards[0].st.intent&&!x.st.customized&&x.st.reply===issueCards[0].st.reply)

    const renderSingleCard=x=>{
      const card=el(msgHost,'article',null,'proposed-card')
      const cHead=el(card,'div',null,'proposed-card-head')
      const who=x.item.author?' (@'+x.item.author+')':''
      const intentLbl=intentOptions(x.item,x.row,x.rec,true).find(o=>o[0]===x.st.intent)?.[1]||x.st.intent
      const strong=el(cHead,'strong')
      renderThreadBadge(strong,x.item)
      strong.append(' · '+intentLbl+who)
      if(x.item.url)link(cHead,'Read source ↗',x.item.url,'source')
      const area=el(card,'textarea')
      area.rows=2
      area.value=x.st.reply||''
      area.setAttribute('aria-label','Reply for '+thread(x.item))
      area.oninput=()=>{x.st.reply=area.value;x.st.customized=true}
      if(!canRun&&x.st.reply)draftCopy(card,x.st.reply,'Copy reply')
    }

    for(const x of prCards)renderSingleCard(x)
    if(canShareIssues){
      const first=issueCards[0]
      const card=el(msgHost,'article',null,'proposed-card')
      const cHead=el(card,'div',null,'proposed-card-head')
      const cat=INTENT_CATEGORY[first.st.intent]
      const intentLbl=cat?'Close · '+formatCloseReason(cat,first.st.closeRef):'Reply'
      el(cHead,'strong',count(issueCards.length,'issue')+' · '+intentLbl+' ('+issueCards.slice(0,4).map(x=>'#'+x.item.id).join(', ')+(issueCards.length>4?'…':'')+')')
      button(cHead,'Customize individual ▸',()=>{individualizeShared=true;drawMessages()},'inline-action')
      const area=el(card,'textarea')
      area.rows=2
      area.value=first.st.reply||''
      area.setAttribute('aria-label','Shared message for '+issueCards.length+' issues')
      area.oninput=()=>{for(const x of issueCards)x.st.reply=area.value}
    }else{
      for(const x of issueCards)renderSingleCard(x)
    }
  }

  function updateFooter(){
    const active=activeActions()
    const closes=active.filter(x=>CLOSE_INTENTS.has(x.st.intent)).length
    const replies=active.filter(x=>['reply','mark_sent'].includes(x.st.intent)).length
    const stops=active.filter(x=>['stop_tracking','mark_resolved'].includes(x.st.intent)).length
    const retries=active.filter(x=>x.st.intent==='retry').length
    const held=openEntries.length-active.length
    const willFinish=active.length>0&&held===0&&replies===0&&retries===0

    tallyRight.textContent=[
      closes?closes+' close now':'',
      replies?replies+' reply':'',
      retries?retries+' retry':'',
      stops?stops+' stop tracking':'',
      held?held+' held':''
    ].filter(Boolean).join(' · ')

    if(!active.length){
      commitBtn.disabled=true
      commitBtn.textContent='No actions staged'
      footHint.textContent=''
      return
    }
    commitBtn.disabled=false
    if(!canRun){
      commitBtn.textContent=willFinish?'Mark '+active.length+' done & finish':'Apply '+count(active.length,'update')
    }else if(willFinish&&closes&&!stops){
      commitBtn.textContent='Close '+closes+' & finish'
    }else if(closes&&replies&&stops){
      commitBtn.textContent='Close '+closes+' · Reply '+replies+' · Stop '+stops
    }else if(closes&&replies){
      commitBtn.textContent='Reply to '+replies+' · Close '+closes
    }else if(closes&&stops){
      commitBtn.textContent='Close '+closes+' · Stop tracking '+stops
    }else if(closes){
      commitBtn.textContent=(active.some(x=>x.st.intent==='reply_close')?'Reply & close ':'Close ')+closes
    }else if(retries){
      commitBtn.textContent='Retry '+count(retries,'action')
    }else if(stops&&!replies){
      commitBtn.textContent=willFinish?'Stop tracking '+stops+' & finish':'Stop tracking '+stops
    }else{
      commitBtn.textContent='Send '+count(replies,'reply')
    }

    if(stops){
      footHint.textContent='Leaves '+count(stops,'thread')+' open on GitHub.'
    }else if(willFinish){
      footHint.textContent='Completes D-'+e.id+' · advances to next follow-up'
    }else{
      const remain=openEntries.length-closes-stops
      footHint.textContent=count(Math.max(0,remain),'thread')+' remain in Follow-up'
    }
  }

  function drawRows(){
    rowsHost.replaceChildren()
    const needsAttn=openEntries.filter(entry=>{
      const rec=receipts[entry.key]
      return rec?.status==='failed'||rec?.status==='blocked'||Boolean(rec?.latestReply)||b.actionNeeded.some(x=>x.key===entry.key)
    })
    const heldList=openEntries.filter(entry=>!needsAttn.includes(entry))
    const drawGroup=(title,sub,entries)=>{
      if(!entries.length)return
      const bh=el(rowsHost,'div',null,'q-bucket')
      el(bh,'span',title+' · '+entries.length)
      if(sub)el(bh,'span',sub)
      for(const entry of entries){
        const item=g.items[entry.index]
        const row=plan.rows[entry.index]
        const rec=receipts[item.key]
        const st=staged.get(item.key)
        const isActionNeeded=b.actionNeeded.some(x=>x.key===entry.key)
        const rEl=el(rowsHost,'div',null,'fu-row')
        const mainCol=el(rEl,'div',null,'fu-row-main')
        const titleEl=el(mainCol,'div',null,'fu-row-title')
        if(item.url){
          const a=link(titleEl,'',item.url)
          renderThreadBadge(a,item)
          a.append(' · '+item.title+' ↗')
        }else{
          renderThreadBadge(titleEl,item)
          titleEl.append(' · '+item.title)
        }
        if(rec?.latestReply)el(titleEl,'span','Author replied','pill-earned pill-earned-info')
        else if(rec?.status==='failed'||rec?.status==='blocked')el(titleEl,'span',rec.status==='blocked'?'Blocked':'Failed','pill-earned pill-earned-warn')
        const metaParts=[]
        if(item.type==='PR'&&Number.isFinite(item.changedFiles))metaParts.push(count(item.changedFiles,'file')+' (+'+item.additions+' −'+item.deletions+')')
        if(item.author)metaParts.push('@'+item.author)
        if(rec&&(rec.status==='failed'||rec.status==='blocked'))metaParts.push(receiptLine(rec))
        else if(rec?.status==='sent')metaParts.push(receiptLine(rec))
        else if(row.next&&!rec?.latestReply&&!/^Revisit the evidence before changing the thread\.?$/i.test(row.next.trim()))metaParts.push(row.next)
        if(metaParts.length)el(mainCol,'div',metaParts.join(' · '),'fu-row-sub')
        const isHeadDrift=Boolean(item.type==='PR'&&rec?.status==='blocked'&&(rec?.drift?.live||/PR head changed/i.test(rec?.note||'')))
        if(!g.example&&(item.type==='PR'||isHeadDrift)){
          const rowActs=el(mainCol,'div',null,'fu-row-actions')
          if(item.type==='PR'){
            prChatButton(rowActs,s,{kind:'thread',key:item.key,decisionId:e.id,label:'Open PR chat ↗',cls:'inline-action'})
            if(item.url)link(rowActs,'Diff on GitHub ↗',item.url+'/files','plain')
          }
          if(isHeadDrift){
            button(rowActs,'Refresh PR head',async()=>{
              const res=await request('/decision/refresh-head',{id:e.id,key:item.key})
              notice.textContent='Refreshed PR #'+item.id+' head to '+(res.head?res.head.slice(0,10):'latest')+'. Review changes, then retry when ready.'
              await render(true)
            },'inline-action')
          }
        }
        if(rec?.latestReply){
          const q=el(mainCol,'div',null,'inline-quote')
          el(q,'div','@'+rec.latestReply.author+(rec.latestReply.at?' · '+stamp(rec.latestReply.at):''),'who')
          q.append(rec.latestReply.body)
        }
        const catForRef=INTENT_CATEGORY[st.intent]
        const refRow=el(mainCol,'div',null,'fu-ref-row')
        const refIn=el(refRow,'input')
        refIn.placeholder='Reference #xxx or commit (optional)'
        refIn.setAttribute('aria-label','Closure reference for '+thread(item))
        refIn.value=st.closeRef||''
        refRow.hidden=!catForRef||!closeReasonNeedsRef(catForRef)
        refIn.oninput=()=>{
          st.closeRef=normalizeCloseRef(refIn.value)
          if(!st.customized){
            st.reply=defaultReplyForIntent(st.intent,item,row,rec,recorded,linkedPr,st.closeRef)
          }
          drawMessages()
        }
        const selWrap=el(rEl,'span',null,'sel-wrap')
        const dot=el(selWrap,'span','','sdot')
        dot.dataset.tone=intentTone(st.intent)
        const sel=el(selWrap,'select')
        sel.setAttribute('aria-label','Follow-up action for '+thread(item))
        const opts=intentOptions(item,row,rec,isActionNeeded)
        for(const [val,lbl] of opts)el(sel,'option',lbl).value=val
        if(!opts.some(o=>o[0]===st.intent)){
          st.intent=opts.find(o=>o[0]==='hold_pr'||o[0]==='hold')?.[0]||opts[0][0]
        }
        dot.dataset.tone=intentTone(st.intent)
        sel.value=st.intent
        sel.onchange=()=>{
          st.intent=sel.value
          dot.dataset.tone=intentTone(st.intent)
          const nextCat=INTENT_CATEGORY[st.intent]
          refRow.hidden=!nextCat||!closeReasonNeedsRef(nextCat)
          if(!st.customized){
            st.reply=defaultReplyForIntent(st.intent,item,row,rec,recorded,linkedPr,st.closeRef)
          }
          drawMessages()
          updateFooter()
        }
      }
    }
    drawGroup('Needs attention',prog.failed?'Retry failed writes':prog.replied?'Author replied':'Ready to send',needsAttn)
    drawGroup(hasPrWork?'Held for PR':'Open follow-up',linkedPr?.mergedToDefault?'Verify coverage before closing':'Quiet until ready',heldList)
    drawMessages()
    updateFooter()
  }

  function requestCommit(){
    const active=activeActions()
    if(!active.length)return
    const hasGithubWrite=canWrite&&active.some(x=>!['stop_tracking','mark_resolved','mark_sent','mark_done'].includes(x.st.intent))
    if(!hasGithubWrite){executeCommit(active);return}
    liveConfirmHost.replaceChildren()
    const box=el(liveConfirmHost,'div',null,'live-confirm-bar')
    el(box,'strong','Confirm live GitHub writes on '+g.repo)
    const closes=active.filter(x=>CLOSE_INTENTS.has(x.st.intent)||(x.st.intent==='retry'&&x.rec?.lastAttempt?.close!==false&&x.rec?.lastAttempt?.close===true))
    const replies=active.filter(x=>x.st.intent==='reply'||(x.st.intent==='retry'&&x.rec?.lastAttempt?.close!==true))
    const parts=[]
    if(closes.length)parts.push('Close '+count(closes.length,'thread')+' ('+closes.slice(0,6).map(x=>'#'+x.item.id).join(', ')+(closes.length>6?'…':'')+')')
    if(replies.length)parts.push('Post '+count(replies.length,'reply')+' ('+replies.slice(0,6).map(x=>'#'+x.item.id).join(', ')+(replies.length>6?'…':'')+')')
    el(box,'p',parts.join(' · ')+'.')
    const acts=el(box,'div',null,'action-buttons')
    button(acts,'Confirm & execute on GitHub',()=>{liveConfirmHost.replaceChildren();executeCommit(active)},'primary')
    button(acts,'Cancel',()=>{liveConfirmHost.replaceChildren()},'btn-neutral')
  }

  async function executeCommit(active){
    const n=turn()
    commitBtn.disabled=true
    commitBtn.textContent='Applying…'
    try{
      const payload={
        id:e.id,
        actions:active.map(x=>({
          key:x.item.key,
          intent:x.st.intent==='mark_done'?'mark_resolved':x.st.intent,
          closeRef:x.st.closeRef||'',
          reply:x.st.reply
        }))
      }
      const res=await request('/decision/apply-followup',payload)
      if(n!==turn())return
      notice.textContent=res.failed
        ?res.succeeded+' applied, '+res.failed+' need attention.'
        :'Applied '+count(res.succeeded,'follow-up action')+'.'
      // Advance cleanly to next Follow-up only if D-N has no remaining open threads!
      const nextState=await request('/queue')
      if(n!==turn())return
      const updatedEntry=nextState.groupHistory?.find(x=>x.id===e.id)
      if(!res.failed&&(!updatedEntry||!updatedEntry.pending.length)){
        const nextHref=nextFollowUpHref?.(nextState,selfHref)||'#follow'
        if(nextHref!==selfHref){location.hash=nextHref;return}
      }
      await render(true)
    }catch(err){
      if(n!==turn())return
      notice.textContent=err.message
      updateFooter()
    }
  }

  drawRows()
}
