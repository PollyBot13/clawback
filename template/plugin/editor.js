import {draftSingle,draftSplitSingle} from './brief.js'
import {closeReasons,closeReasonToGithubState,closureReplyFor,effect,formatCloseReason,prompts,protections,slot,verdicts} from './workflow.js'
import {button,caseRoute,decisionRoute,el,field,identity,link,notice,prSessionInfo,renderPrComposer,request,turn} from './view.js'

// Unsaved edits are isolated by evidence, action, closure reason and patch head.
const edits=new Map()
const threadFollowRoute=key=>'#thread-followup/'+encodeURIComponent(key)
function week(){
  const d=new Date()
  d.setDate(d.getDate()+7)
  return [d.getFullYear(),String(d.getMonth()+1).padStart(2,'0'),String(d.getDate()).padStart(2,'0')].join('-')
}
function suggestedNext(v){
  if(v==='Covers the need')return 'Check merge status and verify the reported behavior on the default branch.'
  if(v==='Needs changes')return 'Check the next patch revision against the requested changes.'
  if(v==='Different scope')return 'Look for another fix for the original report.'
  if(v==='Request evidence')return 'Check the author’s reply and decide the next step.'
  return 'Revisit after checking related updates or incoming PRs.'
}
function predictCategory(row){
  const {packet:p,recalled}=row
  const text=((p.title||'')+' '+(p.body||'')).toLowerCase()
  const ruling=recalled?.find(h=>h.matchType==='decision')
  if(ruling)return 'Not planned'
  if(/\bduplicate\b/.test(text))return 'Duplicate'
  if(/\bsuperseded\b|\bsupersedes\b/.test(text))return 'Superseded by'
  if(/\bfixed on main\b|\balready fixed\b/.test(text))return 'Fixed on main'
  if(/\bsolved differently\b|\balternative\b/.test(text))return 'Solved differently'
  if(/\bno longer applicable\b|\bobsolete\b|\bdeprecated\b/.test(text))return 'No longer applicable'
  return 'Not planned'
}
// Universal draft reply voice: always thank the author, state the outcome, give a short explanation.
function starterDraft(row,action,category,verdict){
  const {packet:p,proposal,recalled}=row
  const title=p.title
  const ruling=recalled?.find(h=>h.matchType==='decision')?.decision?.answer
  const ref=row.advice?.closeRef||''
  const due=week()
  if(action==='Propose closure'){
    if(category==='Fixed on main'){
      return {
        reason:'Behavior is already resolved on the default branch'+(ref?' ('+ref+')':'')+'.',
        reply:closureReplyFor(p,category,ref,'')
      }
    }
    if(category==='Superseded by'){
      return {
        reason:'Superseded by newer work'+(ref?' ('+ref+')':'')+' while preserving relevant context and credit.',
        reply:closureReplyFor(p,category,ref,'')
      }
    }
    if(category==='Solved differently'){
      return {
        reason:'The underlying need is being addressed through a different approach'+(ref?' ('+ref+')':'')+'.',
        reply:closureReplyFor(p,category,ref,'')
      }
    }
    if(category==='No longer applicable'){
      return {
        reason:'The reported scenario no longer applies to the current codebase.',
        reply:closureReplyFor(p,category,'','')
      }
    }
    if(category==='Duplicate'){
      return {
        reason:'Covered by an existing canonical tracker'+(ref?' ('+ref+')':'')+'.',
        reply:closureReplyFor(p,category,ref,'')
      }
    }
    if(category==='Other'){
      return {
        reason:'Closing based on maintainer review.',
        reply:'Thanks for contributing “'+title+'”. We are closing this thread after reviewing the current scope.'
      }
    }
    return {
      reason:ruling?'Outside recorded direction: '+ruling:'Outside the current project direction.',
      reply:ruling
        ?'Thanks for contributing “'+title+'”. We are closing this as not planned to stay aligned with our direction: '+ruling.replace(/\.+$/,'')+'.'
        :closureReplyFor(p,'Not planned','','')
    }
  }
  if(action==='Request evidence'){
    if(p.type==='PR'){
      return {
        reason:proposal?.reason||'Request targeted updates before deciding on this PR.',
        reply:'Thanks for opening this PR for “'+title+'”. We are keeping it open for follow-up — could you update the patch and share a quick verification check for the main edge case?',
        next:'Review the updated PR commits and verification output.',
        due
      }
    }
    return {
      reason:proposal?.reason||'Need one concrete detail from the reporter before deciding.',
      reply:'Thanks for reporting “'+title+'”. We are keeping this open while we gather context — could you share a minimal repro or the exact workflow affected?',
      next:'Check the author’s reply and decide the next step.',
      due
    }
  }
  if(action==='Review patch'){
    if(verdict==='Needs changes'){
      return {
        reason:'Patch needs targeted changes before it resolves “'+title+'”.',
        reply:'Thanks for working on this patch for “'+title+'”. We reviewed the diff and need a few targeted adjustments before moving forward — could you check the remaining edge case?',
        next:suggestedNext(verdict),
        due
      }
    }
    return {
      reason:verdict==='Covers the need'?'Patch addresses “'+title+'” based on diff review.':'Patch changes a different scope than “'+title+'”.',
      reply:'',
      next:suggestedNext(verdict),
      due
    }
  }
  return {
    reason:proposal?.reason||'Keeping “'+title+'” open to track and address this need.',
    reply:'',
    next:suggestedNext(action),
    due
  }
}

export function editor(parent,row,patch,state,linkedPr=null,{adviceRenderer=null,onReady=null}={}){
  const {packet:p,decision,proposal,draft}=row
  const liveWrite=Boolean(state?.sandboxWrite&&!state?.example)
  const trainingMode=Boolean(state?.trainingMode&&!state?.example&&!liveWrite)
  const wasClosedOnGithub=Boolean(row.receipt?.mode==='github'||(row.execution?.status==='closed'&&row.execution?.mode==='github'))
  const wasClosedDryRun=Boolean(row.receipt?.mode==='dry_run'||(row.execution?.status==='closed'&&row.execution?.mode==='dry_run'))
  let prInfo=null, altPrInfo=null
  if(patch){
    prInfo=prSessionInfo(state,p.repo,{id:patch.id,type:'PR',url:'https://github.com/'+p.repo+'/pull/'+patch.id},{issueId:p.id})
  }else if(p.type!=='PR'&&linkedPr){
    prInfo=prSessionInfo(state,p.repo,{id:linkedPr.id,type:'PR',url:linkedPr.url},{issueId:p.id})
    altPrInfo=prSessionInfo(state,p.repo,p)
  }else{
    prInfo=prSessionInfo(state,p.repo,p)
  }
  const prChoiceLabel=prInfo?.isPR?(linkedPr&&!patch?'Review PR #'+linkedPr.id+' in OpenClaw':'Review PR in OpenClaw'):'Work on PR'
  const canSplit=p.type!=='PR'&&!state?.example
  const baseActions=['Keep open','Request evidence','Propose closure',...(canSplit?['Split scope']:[])]
  if(decision?.action==='Other outcome'||draft?.action==='Other outcome')baseActions.push('Other outcome')
  const actionCaption=name=>{
    if(name==='Request evidence')return p.type==='PR'?'Request changes':'Ask author'
    if(name==='Propose closure')return 'Close'
    return name
  }
  const saved=draft||decision||proposal
  let action=patch?'Review patch':baseActions.includes(saved?.action)?saved.action:''
  let verdict=patch&&draft?.head===patch.head&&draft?.base===patch.base&&draft?.pr===patch.id?draft.verdict:''
  let category=action==='Propose closure'?(saved?.category||row.advice?.category||predictCategory(row)):''
  let userPickedCategory=Boolean(saved?.category)
  let stopAiDraft=null

  const wrap=el(parent,'section',null,'panel editor')
  // Consolidated Option A Right Panel: OpenClaw advice renders at the TOP of the Right column.
  if(adviceRenderer&&!patch)adviceRenderer(wrap)
  const isSelfPrPatch=Boolean(patch&&p.type==='PR'&&p.id===patch.id)
  el(wrap,'h2',patch?(isSelfPrPatch?'Record PR review verdict':'Does this patch address the issue?'):decision?'Update decision':'Choose an outcome')
  const choices=el(wrap,'div',null,'choices')
  const form=el(wrap,'div')
  const options=patch
    ?[...Object.keys(verdicts),...(canSplit?['Split scope']:[]),...(prInfo?['Work on PR']:[])]
    :[...baseActions,...(prInfo?['Work on PR']:[])]
  const advisedAction=row.advice?.action
  for(const name of options){
    const caption=name==='Work on PR'?prChoiceLabel:patch?name:actionCaption(name)
    const b=button(choices,caption,()=>{
      if(patch){
        if(name==='Work on PR'||name==='Split scope'){verdict=name}
        else{action='Review patch';verdict=name}
      }else{
        action=name
        if(action==='Propose closure'&&!category){
          category=row.advice?.category||predictCategory(row)
          userPickedCategory=false
        }
      }
      draw()
      b.focus()
    },!patch&&advisedAction===name?'choice-recommended':undefined)
    b.dataset.name=name
  }
  if(patch)link(wrap,'Return to other outcomes',caseRoute(row),'plain')
  function draw(){
    stopAiDraft?.()
    stopAiDraft=null
    for(const b of choices.children)b.setAttribute('aria-pressed',String(b.dataset.name===(patch?verdict:action)))
    notice.textContent=''
    form.replaceChildren()
    if((!patch&&!action)||(patch&&!verdict))return
    if((action==='Work on PR'||verdict==='Work on PR')&&prInfo){
      el(form,'p',prInfo.isPR
        ?'Start a focused OpenClaw session from existing PR #'+prInfo.id+' — inspect the diff, salvage tests, or propose a superseding PR if warranted. Nothing is pushed or posted without your approval.'
        :'Start a focused OpenClaw session to work on a local PR for issue #'+p.id+'. Nothing is pushed or posted without your approval.','note')
      renderPrComposer(form,prInfo,{altInfo:altPrInfo})
      return
    }
    if(action==='Split scope'||verdict==='Split scope'){
      const splitHint=row.advice?.splitHint
      const defaultTitle=splitHint?.title||('Follow-up: remaining scope from #'+p.id+' ('+p.title.slice(0,80)+')')
      const defaultBody=[
        '## Remaining scope',
        splitHint?.remainingScope||('Tracks the remaining unresolved part of #'+p.id+(patch?' not covered by PR #'+patch.id:'')+'.'),
        '',
        '## Context',
        '- Parent issue: #'+p.id+(p.author?' (originally reported by @'+p.author+')':''),
        ...(patch?['- Partial coverage: PR #'+patch.id]:[]),
        '',
        '## Acceptance check',
        '- Verify the narrowed behavior independently with a focused test.'
      ].join('\n')
      const defaultParentReply='Thanks for raising “'+p.title+'”'+(patch?' and for the partial progress in PR #'+patch.id:'')+'. To keep each change focused and testable, we are splitting the remaining scope into a dedicated follow-up issue.'
      const aiHost=el(form,'div')
      let touched=false
      const titleInput=field(form,'New narrow issue title',defaultTitle)
      const bodyInput=field(form,'New issue body (remaining scope & acceptance check)',defaultBody,null,'textarea')
      bodyInput.rows=7
      const replyInput=field(form,'Parent issue comment',defaultParentReply,null,'textarea')
      replyInput.rows=3
      for(const n of [titleInput,bodyInput,replyInput]){
        n.oninput=()=>{touched=true;stopAiDraft?.();stopAiDraft=null}
      }
      const checkLabel=el(form,'label',null,'split-check')
      const closeBox=el(checkLabel,'input')
      closeBox.type='checkbox'
      closeBox.checked=false
      el(checkLabel,'span','Close broad parent #'+p.id+' as superseded after the new issue and backlink are verified')
      const helper=el(form,'p','Creates a focused narrow issue in '+p.repo+', verifies it, and links it from #'+p.id+'. Parent stays open unless you check the box above.','note')
      const splitConfirmHost=el(form,'div')
      const bar=el(form,'footer')
      const runSplit=async()=>{
        splitConfirmHost.replaceChildren()
        stopAiDraft?.();stopAiDraft=null
        const n=turn()
        submitBtn.disabled=true
        submitBtn.textContent='Creating narrow issue…'
        try{
          const updated=await request('/thread/split',{
            ...identity(row),
            title:titleInput.value,
            body:bodyInput.value,
            parentReply:replyInput.value,
            closeParent:closeBox.checked,
            prId:patch?.id||null
          })
          if(n!==turn())return
          notice.textContent=updated.execution?.note||'Scope split recorded.'
          const closedNow=Boolean(updated.receipt||updated.execution?.status==='closed')
          location.hash=closedNow?decisionRoute(updated):threadFollowRoute(updated.packet.key)
        }catch(err){
          if(n!==turn())return
          notice.textContent=err.message
          submitBtn.disabled=false
          syncSplitBtn()
        }
      }
      const submitBtn=button(bar,'',()=>{
        if(liveWrite){
          splitConfirmHost.replaceChildren()
          const box=el(splitConfirmHost,'div',null,'live-confirm-bar')
          el(box,'strong','Confirm live GitHub action on '+p.repo+' #'+p.id)
          el(box,'p','Create narrow issue “'+(titleInput.value.trim()||'Follow-up').slice(0,80)+'”, post backlink comment on #'+p.id+(closeBox.checked?', and close #'+p.id+' as superseded':'')+'.')
          const acts=el(box,'div',null,'action-buttons')
          button(acts,'Confirm & execute on GitHub',runSplit,'primary')
          button(acts,'Cancel',()=>{splitConfirmHost.replaceChildren()},'btn-neutral')
          return
        }
        runSplit()
      },'primary')
      const syncSplitBtn=()=>{
        submitBtn.textContent=closeBox.checked?'Create narrow issue & close parent':'Create narrow issue & link'
      }
      closeBox.onchange=syncSplitBtn
      syncSplitBtn()
      stopAiDraft=draftSplitSingle(aiHost,{...identity(row),pr:patch?.id||null},()=>!touched&&(action==='Split scope'||verdict==='Split scope'),res=>{
        if(touched)return
        if(res.title)titleInput.value=res.title
        if(res.body)bodyInput.value=res.body
        if(res.parentReply)replyInput.value=res.parentReply
      })
      void helper
      return
    }
    if(action==='Propose closure'&&!category){
      category=predictCategory(row)
      userPickedCategory=false
    }
    let categorySelect=null
    if(action==='Propose closure'){
      categorySelect=field(form,'Closure reason',category,Object.fromEntries(Object.keys(closeReasons).map(c=>[c,c])))
      categorySelect.onchange=()=>{
        category=categorySelect.value
        userPickedCategory=true
        draw()
        form.querySelector('select')?.focus()
      }
    }
    const plan={action}
    if(action==='Propose closure')plan.category=category
    if(patch)Object.assign(plan,{pr:patch.id,head:patch.head,base:patch.base,verdict})
    const id=slot(plan)
    const key=[p.key,row.version,id].join('/')
    const stored=row.drafts?.[id]||(draft&&slot(draft)===id?draft:null)
    const existingForSlot=decision&&slot(decision)===id?decision:null
    const ask=action==='Request evidence'
    const closing=action==='Propose closure'
    const defaults=starterDraft(row,action,category,verdict)
    const data=edits.get(key)||stored||existingForSlot||defaults
    const hasHumanEdit=Boolean(edits.has(key)||stored||existingForSlot)
    const inputs={}
    let userTouched=hasHumanEdit
    function add(k,title,tag='textarea'){
      const fallbackEv=k==='evidence'&&!hasHumanEdit&&row.advice?.closeRef?row.advice.closeRef:''
      const n=field(form,title,k==='evidence'?(data.evidence||data.referenceNote||fallbackEv):data[k],null,tag)
      inputs[k]=n
      return n
    }
    const evidenceLabel=cat=>cat==='Duplicate'?'Canonical issue URL or #number':cat==='Superseded by'?'Superseding PR/issue URL or #number':cat==='Fixed on main'?'Default-branch commit/PR URL or #number':cat==='Solved differently'?'Alternative PR/issue URL or #number (optional)':'Supporting GitHub URL (optional)'
    if(closing&&liveWrite){
      const reply=add('reply','Reply to author')
      reply.setAttribute('aria-label','Comment draft')
      reply.placeholder='Thank the author, state the outcome, and give a short explanation.'
      add('evidence',evidenceLabel(category),'input').placeholder='#12345 or https://github.com/'+p.repo+'/…'
      const extra=el(form,'details')
      el(extra,'summary','Internal rationale (optional)')
      const rat=field(extra,'Rationale',data.reason&&data.reason!==data.reply?data.reason:'',null,'textarea')
      rat.rows=2
      inputs.reason=rat
    }else{
      const prompt=patch?verdicts[verdict]:closeReasons[plan.category]||prompts[action]
      if(!ask)el(form,'p',prompt,'hint')
      if(!ask)add('reason',patch?'Finding':action==='Other outcome'?'Your decision & reasoning':'Rationale')
      if(plan.category){
        add('evidence',evidenceLabel(category),'input').placeholder='#12345 or https://github.com/'+p.repo+'/…'
      }
      if(plan.category||ask||action==='Other outcome'||verdict==='Needs changes'){
        const replyTitle=ask?(p.type==='PR'?'Requested change for the author':'Question for the author'):'Comment draft'
        add('reply',replyTitle).placeholder=ask?'Thank the author and ask one specific thing.':'Thank the author, state the outcome, and explain briefly.'
      }
      if(!plan.category&&!ask){
        add('next','Your next check').rows=2
        add('due','Follow up on','input').type='date'
      }
    }
    const aiHost=el(form,'div')
    const values=()=>{
      const raw=Object.fromEntries(Object.entries(inputs).map(([k,n])=>[k,n.value]))
      if(ask){
        raw.reason=raw.reason||data.reason||defaults.reason
        raw.next=raw.next||data.next||defaults.next
        raw.due=raw.due||data.due||defaults.due
      }
      if(closing&&liveWrite&&!raw.reason?.trim()&&raw.reply?.trim()){
        raw.reason=raw.reply.trim()
      }
      return raw
    }
    const remember=()=>{
      userTouched=true
      stopAiDraft?.()
      stopAiDraft=null
      edits.set(key,values())
    }
    for(const n of Object.values(inputs))n.oninput=remember

    // Run background OpenClaw prefill on fresh outcomes (never overwrites user edits!).
    if(!state?.example&&!patch&&!hasHumanEdit&&['Propose closure','Request evidence','Keep open'].includes(action)){
      const reqAction=action
      const reqCategory=closing&&userPickedCategory?category:undefined
      stopAiDraft=draftSingle(aiHost,{...identity(row),action:reqAction,category:reqCategory},()=>!userTouched&&action===reqAction,result=>{
        if(userTouched)return
        if(closing&&!userPickedCategory&&result.category&&closeReasons[result.category]&&categorySelect){
          category=result.category
          categorySelect.value=result.category
          plan.category=result.category
        }
        if(result.reply&&inputs.reply)inputs.reply.value=result.reply
        if(result.reason&&inputs.reason&&(!closing||!liveWrite||result.reason!==result.reply))inputs.reason.value=result.reason
        if(result.next&&inputs.next)inputs.next.value=result.next
      })
    }

    const willReopen=(liveWrite&&wasClosedOnGithub&&!closing)||(trainingMode&&wasClosedDryRun&&!closing)
    const canExec=liveWrite||trainingMode
    const caption=willReopen
      ?(ask?'Reopen & send':'Reopen & keep open')
      :canExec
        ?(closing?'Apply & close':ask||verdict==='Needs changes'?'Apply & send':patch?'Apply review of #'+patch.id:'Apply & keep open')
        :(action==='Other outcome'?'Apply decision':patch?'Apply review of #'+patch.id:closing?'Apply closure plan':ask?'Apply question & follow-up':'Apply keep open')
    const helperText=willReopen
      ?'Reopens #'+p.id+' on '+p.repo+(ask?' and posts your message.':'.')
      :canExec
        ?(closing?'Records this decision, posts your reply, and closes #'+p.id+'.':ask||verdict==='Needs changes'?'Records this decision and sends your message.':'Moves #'+p.id+' to Follow-up.')
        :(decision?'Updates the local record; earlier version stays in Decisions. ':'')+'Saved locally.'
    el(form,'p',helperText,'note')
    const liveConfirmHost=el(form,'div')
    const bar=el(form,'footer')
    function requestSave(path){
      if(path==='/decision'&&liveWrite&&(closing||ask||verdict==='Needs changes'||willReopen)){
        liveConfirmHost.replaceChildren()
        const box=el(liveConfirmHost,'div',null,'live-confirm-bar')
        el(box,'strong','Confirm live GitHub action on '+p.repo+' #'+p.id)
        el(box,'p',(willReopen?'Reopen #'+p.id+' and ':'')+(closing?'Post reply and close #'+p.id+' ('+formatCloseReason(category||'Not planned',values().evidence)+').':'Post comment on #'+p.id+'.'))
        const acts=el(box,'div',null,'action-buttons')
        button(acts,'Confirm & execute on GitHub',()=>{liveConfirmHost.replaceChildren();save(path)},'primary')
        button(acts,'Cancel',()=>{liveConfirmHost.replaceChildren()},'btn-neutral')
        return
      }
      save(path)
    }
    async function save(path){
      stopAiDraft?.()
      stopAiDraft=null
      const n=turn()
      const payload={...identity(row),...plan,...values(),revise:!!decision,maintainer:true}
      for(const b of bar.children)b.disabled=true
      try{
        let result=await request(path,payload)
        if(n!==turn())return
        edits.delete(key)
        if(path==='/decision'){
          const primary=bar.querySelector('.primary')
          if(willReopen){
            if(primary)primary.textContent='Reopening…'
            try{
              result=await request('/thread/reopen',{key:result.packet.key,version:result.version})
              if(n!==turn())return
              notice.textContent='Reopened #'+p.id+'.'
            }catch(err){
              if(n!==turn())return
              notice.textContent='Decision saved, but reopening failed: '+(err?.message||'Retry below.')
            }
          }
          const shouldRun=(liveWrite||trainingMode)&&(closing||Boolean(result.decision?.reply?.trim()))
          if(shouldRun){
            if(primary)primary.textContent=closing?'Closing…':'Sending…'
            try{
              result=await request('/thread/execute',{key:result.packet.key,version:result.version,close:closing,closeReason:closeReasonToGithubState(category)})
              if(n!==turn())return
              notice.textContent=(willReopen?'Reopened and ':'')+(result.execution?.note||(closing?'Closed.':'Reply sent.'))
            }catch(err){
              if(n!==turn())return
              notice.textContent='Decision saved, but execution failed: '+(err?.message||'Retry below.')
            }
          }
          const closedNow=Boolean(result.receipt||result.execution?.status==='closed')
          location.hash=closedNow?decisionRoute(result):threadFollowRoute(result.packet.key)
        }else{
          const prefix=p.key+'/'+row.version+'/'
          for(const [k,v] of [...edits]){
            if(k.startsWith(prefix)){
              edits.set(p.key+'/'+result.version+'/'+k.slice(prefix.length),v)
              edits.delete(k)
            }
          }
          Object.assign(row,result)
          draw()
          notice.textContent=['Draft saved. No decision recorded.',...(result.draft.warnings||[])].join(' ')
        }
      }finally{for(const b of bar.children)b.disabled=false}
    }
    button(bar,'Save draft',()=>save('/draft'))
    button(bar,caption,()=>requestSave('/decision'),'primary')
  }
  draw()
  onReady?.({
    prefillClosureFromRecall(hit){
      if(!hit?.decision)return
      action='Propose closure'
      category='Not planned'
      userPickedCategory=true
      const plan={action,category}
      const key=[p.key,row.version,slot(plan)].join('/')
      const ruling=hit.decision.answer||hit.decision.question
      edits.set(key,{
        reason:'Covered by recorded decision '+hit.decision.id+': '+ruling,
        reply:'Thanks for raising “'+p.title+'”. We are closing this under recorded decision '+hit.decision.id+': '+ruling.replace(/\.+$/,'')+'.',
        evidence:''
      })
      draw()
      notice.textContent='Pre-filled closure draft from '+hit.decision.id+'. Review and apply below.'
    }
  })
}
