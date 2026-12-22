import {appendInlineMarkdown,renderUnifiedAdviceCard} from './advice-ui.js'
import {draftCopy} from './brief.js'
import {editor} from './editor.js'
import {clearGroupEdit,counters,dashboard,evidence,followPicker,followQueue,joinControl,nextFollowUpHref,picker,renderAddThreadDrawer,savedCard,savedCase,savedPicker,selectGroupChoice,threadFollowRoute} from './dashboard.js'
import {followUpCard,followUpCase,renderMulticolorProgress} from './followup.js'
import {renderHelpPage} from './help.js'
import {hasRunningJobs,initJobsBar,refreshJobs,startBackgroundJob} from './jobs-ui.js'
import {renderLogPage} from './log.js'
import {renderModelPicker} from './model-picker.js'
import {recallDecisions} from './recall.js'
import {getThemeSelection,initTheme,reloadCustomThemeCss,setThemeSelection,syncThemeFromServer} from './theme.js'
import {renderWelcome} from './welcome.js'
import {closeReasonNeedsRef,closeReasonToGithubState,closureReplyFor,formatCloseReason,leads,normalizeCloseRef,pending,protections,recommendedLead} from './workflow.js'
import {advance,authenticateWithToken,button,caseRoute,checkAuthStatus,count,decisionRoute,details,el,field,getCsrfToken,heading,identity,link,main,notice,patchRoute,prChatButton,prSession,renderThreadBadge,request,reviewChatButton,stamp,threadLabel,turn} from './view.js'

initTheme()

let state
let themeSynced=false

function syncIntervalLabel(hours){
  if(!hours)return 'Manual reply checks'
  if(hours===1)return 'Auto-checks every hour'
  if(hours===12)return 'Auto-checks twice daily (every 12h)'
  if(hours===24)return 'Auto-checks daily (every 24h)'
  return 'Auto-checks every '+hours+'h'
}
function appearancePanel(){
  const card=el(main,'section',null,'panel narrow')
  el(card,'h2','Appearance')
  el(card,'p','Use any built-in OpenClaw theme or import a custom tweakcn.com theme URL.','note')
  const serverSettings=state?.settings
  const custom=serverSettings?.customTheme||null
  const cur=getThemeSelection()
  const themeChoices={claw:'Claw (default)',knot:'OpenKnot',dash:'Dash',...(custom?{custom:'Custom · '+custom.label}:{})}
  const selectedTheme=cur.theme==='custom'&&!custom?'claw':cur.theme
  const grid=el(card,'div',null,'theme-grid')
  const themeCol=el(grid,'div')
  const modeCol=el(grid,'div')
  const themeSel=field(themeCol,'OpenClaw theme',selectedTheme,themeChoices)
  const modeSel=field(modeCol,'Color mode',cur.mode,{dark:'Dark',light:'Light',system:'System'})
  const apply=async()=>{
    setThemeSelection({theme:themeSel.value,mode:modeSel.value})
    if(themeSel.value==='custom')reloadCustomThemeCss()
    try{
      const updated=await request('/settings',{theme:themeSel.value,themeMode:modeSel.value})
      if(state)state.settings=updated
      notice.textContent='Theme updated.'
    }catch{
      notice.textContent='Theme updated locally.'
    }
  }
  themeSel.onchange=modeSel.onchange=apply

  const importBox=el(card,'div',null,'theme-import-box')
  const importLabel=el(importBox,'label','Custom OpenClaw theme (tweakcn.com URL)')
  const importRow=el(importBox,'div',null,'theme-import-row')
  const urlInput=el(importRow,'input')
  urlInput.id='field-tweakcn-url'
  importLabel.htmlFor=urlInput.id
  urlInput.placeholder='https://tweakcn.com/themes/amethyst-haze'
  urlInput.value=custom?.sourceUrl||''
  const importStatus=el(importBox,'p',custom?'Active custom theme: '+custom.label:'','note')
  button(importRow,'Import theme',async()=>{
    importStatus.className='note'
    importStatus.textContent='Importing theme…'
    try{
      const res=await request('/theme/import',{url:urlInput.value.trim()})
      if(state)state.settings=res.settings
      reloadCustomThemeCss()
      setThemeSelection({theme:'custom',mode:modeSel.value})
      notice.textContent='Imported custom theme: '+res.customTheme.label
      await render(true)
    }catch(err){
      importStatus.className='guard'
      importStatus.textContent=err.message
    }
  })
  if(custom){
    button(importBox,'Remove custom theme',async()=>{
      const updated=await request('/settings',{clearCustomTheme:true})
      if(state)state.settings=updated
      setThemeSelection({theme:'claw',mode:modeSel.value})
      reloadCustomThemeCss()
      notice.textContent='Custom theme removed.'
      await render(true)
    },'inline-action')
  }
}
function settings(){
  heading('Settings')
  const b=state.batch
  const sCfg=state.settings||{}
  const panel=el(main,'section',null,'panel narrow')
  if(state.example){
    el(panel,'p','Decisions stay in this practice workspace. Return to the main desk to configure a repository.')
    link(panel,'Repository settings','/#settings','primary')
    appearancePanel()
    return
  }
  const pinned=state.privateRepo
  const connected=sCfg.connectedRepo
  const repoList=Array.isArray(state.repos)?state.repos:[]
  el(panel,'h2','Repository & sync')
  if(!pinned&&repoList.length){
    const rListWrap=el(panel,'div',null,'settings-repo-list')
    el(rListWrap,'span','Connected repositories ('+repoList.length+')','section-label')
    for(const r of repoList){
      const rRow=el(rListWrap,'div',null,'settings-repo-row'+(r.active?' is-active':''))
      const rInfo=el(rRow,'div',null,'settings-repo-info')
      el(rInfo,'span','','dot '+(r.liveWrite?'dot-live':'dot-sim'))
      el(rInfo,'strong',r.repo)
      const meta=[r.liveWrite?'LIVE':'Dry run',r.inboxCount+' inbox',r.followUpCount+' follow-up',r.decisionsCount+' decisions'].join(' · ')
      el(rInfo,'span',meta,'note')
      const rActs=el(rRow,'div',null,'settings-repo-actions')
      if(r.active){
        el(rActs,'span','Active','pill-earned pill-earned-ok')
      }else{
        button(rActs,'Switch',async()=>{
          await request('/repos/switch',{repo:r.repo})
          notice.textContent='Switched to '+r.repo+'.'
          await render(true)
        },'btn-neutral')
      }
      if(repoList.length>1){
        button(rActs,'Remove',async()=>{
          await request('/repos/remove',{repo:r.repo})
          notice.textContent='Removed '+r.repo+' from switcher (local database kept).'
          await render(true)
        },'inline-action')
      }
    }
  }
  const repoLabelWrap=el(panel,'div',null,'repo-label-row')
  const repoLabel=el(repoLabelWrap,'label',!pinned&&repoList.length?'Add or connect GitHub repository':'GitHub repository')
  if(pinned)el(repoLabelWrap,'span','Pinned','pill-earned pill-earned-warn')
  const repoRow=el(panel,'div',null,'repo-connect-row')
  const repo=el(repoRow,'input')
  repo.id='field-github-repo'
  repoLabel.htmlFor=repo.id
  repo.value=pinned||connected?.repo||b?.repo||''
  repo.placeholder='owner/repository or https://github.com/owner/repo'
  if(pinned){
    repo.readOnly=true
    repo.setAttribute('aria-readonly','true')
    repo.classList.add('is-pinned')
    repo.title='Pinned to '+pinned
  }
  const connectStatus=el(panel,'p',null,'connect-status')
  const showConnected=info=>{
    if(info.permissions?.push){
      connectStatus.className='connect-status receipt-ok'
      connectStatus.textContent='Connected to '+info.repo+' · Write access verified'+(info.defaultBranch?' ('+info.defaultBranch+')':'')+'.'
    }else{
      connectStatus.className='connect-status connect-readonly'
      connectStatus.textContent='Connected to '+info.repo+' · Read-only access (Dry run mode — no GitHub writes).'
    }
  }
  if(connected?.repo){
    showConnected(connected)
  }else if(pinned){
    connectStatus.className='connect-status note'
    connectStatus.textContent='Pinned to '+pinned+'. Click Connect to verify access.'
  }else{
    connectStatus.className='connect-status note'
    connectStatus.textContent='Connect any GitHub repo via gh. Read-only repos (such as openclaw/openclaw) automatically run in Dry run mode with zero GitHub writes.'
  }
  if(pinned){
    el(panel,'p','Single-repo pinned portal (CLAWBACK_PRIVATE_REPO). Start an unpinned portal to connect and switch between multiple repositories.','note pinned-hint')
  }
  const execSel=field(panel,'Execution mode',state.trainingMode?'dry-run':'live',{
    live:'Live GitHub writes (post replies & close)',
    'dry-run':'Dry run (read-only GitHub — no writes)'
  })
  const execNote=el(panel,'p','','note')
  const syncExecUi=()=>{
    const hasRepo=Boolean(state.settings?.connectedRepo?.repo||pinned)
    const readOnly=Boolean(state.settings?.connectedRepo&&!state.settings.connectedRepo.permissions?.push)
    execSel.value=state.trainingMode?'dry-run':'live'
    execSel.disabled=readOnly
    execNote.textContent=readOnly
      ?'Read-only GitHub permissions on '+state.settings.connectedRepo.repo+' — Dry run mode is enforced so nothing can be posted or closed on GitHub.'
      :!hasRepo
        ?'Read-only repos automatically run in Dry run mode. Write-capable repos can switch between Dry run and Live once connected.'
        :state.trainingMode
          ?'Dry run mode is active: full workflow runs locally with live GitHub preflight checks and zero GitHub writes.'
          :'Live writes enabled for '+((state.settings?.connectedRepo?.repo)||pinned||'this repository')+'.'
  }
  syncExecUi()
  execSel.onchange=async()=>{
    try{
      const updated=await request('/settings',{dryRun:execSel.value==='dry-run'})
      state.settings=updated
      state.trainingMode=Boolean(updated.dryRun)
      state.sandboxWrite=Boolean(!updated.dryRun&&updated.connectedRepo?.permissions?.push)
      syncExecUi()
      counters(state)
      notice.textContent=state.trainingMode?'Dry run mode enabled (no GitHub writes).':'Live GitHub writes enabled.'
    }catch(err){
      execSel.value=state.trainingMode?'dry-run':'live'
      notice.textContent=err.message
    }
  }
  button(repoRow,'Connect',async()=>{
    const prevRepo=state.settings?.connectedRepo?.repo||state.activeRepo||''
    connectStatus.className='connect-status note'
    connectStatus.textContent='Checking GitHub repository access…'
    try{
      const res=await request('/repo/connect',{repo:repo.value.trim()})
      repo.value=res.connected.repo
      state.settings=res.settings
      state.sandboxWrite=res.sandboxWrite
      state.trainingMode=Boolean(res.trainingMode)
      if(Array.isArray(res.repos))state.repos=res.repos
      if(res.active)state.activeRepo=res.active
      showConnected(res.connected)
      syncExecUi()
      counters(state)
      notice.textContent=res.connected.permissions?.push
        ?'Connected to '+res.connected.repo+' with write access.'
        :'Connected to '+res.connected.repo+' in Dry run mode (read-only).'
      if(res.created||(prevRepo&&prevRepo.toLowerCase()!==res.connected.repo.toLowerCase())){
        await render(true)
      }
    }catch(err){
      connectStatus.className='connect-status guard'
      connectStatus.textContent=err.message
    }
  })
  const syncSel=field(panel,'Automatic reply checks',String(sCfg.replySyncIntervalHours??12),{
    '12':'Twice a day (every 12 hours)',
    '6':'Every 6 hours',
    '1':'Every hour',
    '24':'Once a day (every 24 hours)',
    '0':'Manual only'
  })
  const syncMeta=el(panel,'p',sCfg.lastReplySyncAt?'Last checked '+stamp(sCfg.lastReplySyncAt)+(sCfg.lastReplySyncSummary?' · '+count(sCfg.lastReplySyncSummary.checked,'thread'):''):'Checks open Follow-up threads for new author replies on this schedule.','note')
  syncSel.onchange=async()=>{
    const updated=await request('/settings',{replySyncIntervalHours:Number(syncSel.value)})
    state.settings=updated
    notice.textContent=syncIntervalLabel(updated.replySyncIntervalHours)+'.'
    syncMeta.textContent=updated.lastReplySyncAt?'Last checked '+stamp(updated.lastReplySyncAt):syncIntervalLabel(updated.replySyncIntervalHours)+'.'
  }
  const scanGrid=el(panel,'div',null,'settings-scan-grid')
  const orderCol=el(scanGrid,'div')
  const sizeCol=el(scanGrid,'div')
  const scopeCol=el(scanGrid,'div')
  const order=field(orderCol,'Sort order',b?.order||'oldest',{oldest:'Oldest first',newest:'Newest first',quiet:'Least recently updated',active:'Recently updated'})
  const size=field(sizeCol,'Threads per scan',b?.limit||(pinned?10:5))
  size.type='number';size.min=1;size.max=10
  const include=field(scopeCol,'Scan scope',(b?.includePRs??true)?'mixed':'issues',{issues:'Issues only',mixed:'Issues and PRs'})
  const bar=el(panel,'div',null,'settings-actions')
  const scanBtn=button(bar,'Scan threads',async()=>{
    const n=turn()
    await request('/scan',{repo:repo.value.trim(),order:order.value,limit:Number(size.value),includePRs:include.value==='mixed',startPage:1})
    refreshJobs()
    if(n!==turn())return
    if(location.hash==='#home')await render()
    else location.hash='home'
  },'primary')
  include.onchange=()=>{
    const mixed=include.value==='mixed'
    const sizeLbl=document.querySelector('label[for="'+size.id+'"]')
    if(sizeLbl)sizeLbl.textContent=mixed?'Threads per scan':'Issues per scan'
    scanBtn.textContent=mixed?'Scan issues & PRs':'Scan issues'
  }
  include.onchange()
  const modelCard=el(main,'section',null,'panel narrow')
  modelCard.id='model-settings'
  el(modelCard,'h2','AI model')
  el(modelCard,'p','Choose which OpenClaw model generates case summaries, grouping, closure plans, and reply drafts. Automatic uses your OpenClaw utility or default model so Clawback works out of the box on any setup.','note')
  renderModelPicker(modelCard,state)

  const verifyCard=el(main,'section',null,'panel narrow verify-prompt-box')
  verifyCard.id='verification-settings'
  el(verifyCard,'h2','OpenClaw agents & verification sandbox')
  el(verifyCard,'p','Choose which OpenClaw agent owns review/PR handoff chats (defaults to clawback when installed from the Agent Template, otherwise main) and optionally route Verify against main to an NVIDIA OpenShell-sandboxed agent (e.g. clawback-verify).','note')
  const rAgent=field(verifyCard,'Review & PR chat agent (optional)',sCfg.reviewAgent||'',null)
  rAgent.placeholder='e.g. clawback (leave blank for '+String(sCfg.defaultReviewAgent||'main')+')'
  const vAgent=field(verifyCard,'Verification agent (optional)',sCfg.verificationAgent||'',null)
  vAgent.placeholder='e.g. clawback-verify (leave blank for '+String(sCfg.defaultVerifyAgent||'main')+')'
  const sbName=field(verifyCard,'OpenShell sandbox name (optional)',sCfg.openshellSandbox||'',null)
  sbName.placeholder='Leave blank to auto-bind the agent’s OpenClaw OpenShell sandbox'
  const reqWrap=el(verifyCard,'label',null,'checkbox-row')
  const reqCheck=el(reqWrap,'input')
  reqCheck.type='checkbox'
  reqCheck.checked=sCfg.requireOpenShell!==false
  el(reqWrap,'span','Require verified NVIDIA OpenShell isolation before background verification (recommended; fails closed)')
  const vPrompt=field(verifyCard,'Prompt for Verify against main',sCfg.verificationPrompt||sCfg.defaultVerificationPrompt||'',null,'textarea')
  vPrompt.rows=4
  const describeVerifyState=cfg=>{
    const reviewPart=cfg.reviewAgent?('Review: '+cfg.reviewAgent):('Review: '+(cfg.defaultReviewAgent||'main')+' (auto)')
    const agentPart=cfg.verificationAgent?('Verify: '+cfg.verificationAgent):('Verify: '+(cfg.defaultVerifyAgent||'main')+' (default)')
    const sbPart=cfg.requireOpenShell!==false?'OpenShell required (fail-closed)':'OpenShell optional'
    const promptPart=cfg.verificationPrompt?'Custom prompt':'Default prompt'
    return reviewPart+' · '+agentPart+' · '+sbPart+' · '+promptPart
  }
  const vStatus=el(verifyCard,'p',describeVerifyState(sCfg),'note')
  const vActs=el(verifyCard,'div',null,'verify-prompt-actions')
  button(vActs,'Save verification settings',async()=>{
    try{
      const updated=await request('/settings',{
        reviewAgent:rAgent.value.trim(),
        verificationAgent:vAgent.value.trim(),
        openshellSandbox:sbName.value.trim(),
        requireOpenShell:reqCheck.checked,
        verificationPrompt:vPrompt.value.trim()
      })
      state.settings=updated
      vStatus.textContent=describeVerifyState(updated)
      notice.textContent='Verification settings saved.'
    }catch(err){
      notice.textContent=err.message
    }
  },'btn-neutral')
  if(sCfg.openshellVerifyPreset){
    button(vActs,'Use OpenShell preset',()=>{
      if(!vAgent.value.trim())vAgent.value='clawback-verify'
      reqCheck.checked=true
      vPrompt.value=sCfg.openshellVerifyPreset
      notice.textContent='Loaded OpenShell verification preset — click Save verification settings to apply.'
    },'inline-action')
  }
  button(vActs,'Reset to default',async()=>{
    try{
      const updated=await request('/settings',{reviewAgent:'',verificationAgent:'',openshellSandbox:'',requireOpenShell:true,verificationPrompt:''})
      state.settings=updated
      rAgent.value=''
      vAgent.value=''
      sbName.value=''
      reqCheck.checked=true
      vPrompt.value=updated.defaultVerificationPrompt||''
      vStatus.textContent=describeVerifyState(updated)
      notice.textContent='Verification settings reset to default.'
    }catch(err){
      notice.textContent=err.message
    }
  },'inline-action')

  appearancePanel()
}
function safety(parent,p){
  const reasons=protections(p)
  if(!reasons.length)return
  const box=el(parent,'aside',null,'guard')
  el(box,'strong',reasons.join(' · ')+' · Separate review')
  el(box,'p','Check for an unresolved need before closing.')
}
function renderMetaChips(parent,p){
  const parts=[]
  if(p.author)parts.push('@'+p.author)
  if(p.type==='PR'&&Number.isFinite(p.changedFiles)){
    parts.push(count(p.changedFiles,'file')+' (+'+p.additions+' −'+p.deletions+')'+(p.branch?' · base '+p.branch:'')+(p.draft?' · Draft':''))
  }
  for(const lbl of (p.labels||[]).slice(0,5))parts.push(lbl)
  if(!parts.length)return
  el(parent,'div',parts.join(' · '),'meta-inline')
}
function renderBodyPreview(parent,body,max=900){
  const raw=(body||'')
    .replace(/\r\n/g,'\n')
    .replace(/<!--[\s\S]*?-->/g,'')
    .replace(/<img\b[^>]*>/gi,'[image]')
    .replace(/<\/?[a-z][^>]*>/gi,'')
    .replace(/\n{3,}/g,'\n\n')
    .trim()
  if(!raw)return
  const clipped=raw.length>max?raw.slice(0,max).replace(/[\s.]+$/,'')+'…':raw
  const box=el(parent,'div',null,'body-preview')
  for(const block of clipped.split(/\n{2,}/)){
    const lines=block.split('\n').map(l=>l.trimEnd()).filter(Boolean)
    if(!lines.length)continue
    const headingMatch=lines[0].match(/^#{1,4}\s+(.+)$/)
    if(headingMatch){
      const h3=el(box,'h3')
      appendInlineMarkdown(h3,headingMatch[1].trim())
      const rest=lines.slice(1).join('\n').trim()
      if(rest){
        const pEl=el(box,'p')
        appendInlineMarkdown(pEl,rest)
      }
    }else{
      const pEl=el(box,'p')
      appendInlineMarkdown(pEl,lines.join('\n'))
    }
  }
}
function sources(parent,p){
  const hasBody=!!p.body?.trim()
  const hasComments=p.comments?.length>0
  if(!hasBody&&!hasComments)return
  const label=hasComments
    ?(p.type==='PR'?'PR':'Issue')+' & '+count(p.comments.length,'comment')
    :(p.type==='PR'?'Original PR description':'Original issue description')
  const d=details(parent,label)
  if(!p.url){el(d,'p',p.body);return}
  el(d,'p','Opened '+p.created.slice(0,10)+' · Updated '+stamp(p.updated)+'.','note')
  link(d,'Open '+(p.type==='PR'?'PR':'issue')+' #'+p.id+' on GitHub ↗',p.url,'plain')
  if(p.head)el(d,'p','Head '+p.head.slice(0,10)+' against '+p.base.slice(0,10)+'.','note')
  if(hasBody)el(d,'p',p.body)
  for(const [i,c] of p.comments.entries()){
    link(d,'Comment '+(i+1)+' · '+(c.author||'unknown author')+(c.created?' · '+stamp(c.created):'')+' ↗',c.url)
    el(d,'p',c.text)
  }
}
function adviceActionLabel(a,p){
  if(a.action==='Propose closure')return 'Close'+(a.category?' · '+formatCloseReason(a.category,a.closeRef):'')
  if(a.action==='Request evidence')return p.type==='PR'?'Request changes':'Ask author'
  return a.action
}
function renderSingleAdvice(parent,row){
  if(state?.example)return
  const p=row.packet
  const a=row.advice
  renderUnifiedAdviceCard(parent,{
    state,
    kind:'thread',
    advice:a,
    verification:row.verification||null,
    outcomeLabel:a?adviceActionLabel(a,p):null,
    stale:Boolean(a?.packetUpdated&&a.packetUpdated!==p.updated),
    emptyText:'Ask OpenClaw to assess this '+(p.type==='PR'?'PR':'issue')+', check main, highlight unknowns, or expand linked issues & PRs into a complete case.',
    adviseInput:identity(row),
    onAdviseReady:()=>{render(true)},
    chatTarget:{kind:'thread',key:p.key},
    expandConfig:!row.decision?{
      label:'Expand related threads',
      inputFn:()=>({key:p.key,includeSearch:true,createGroup:true}),
      onReady:res=>{
        if(res.groupId){
          notice.textContent='Expanded #'+p.id+' into '+count(res.totalThreads,'thread')+' ('+res.added+' pulled from GitHub).'
          location.hash='group/'+res.groupId
        }else{
          notice.textContent=res.message||'No other open related issues or PRs found.'
        }
      }
    }:null
  })
}
function brief(parent,row){
  const {packet:p,proposal}=row
  renderMetaChips(parent,p)
  renderBodyPreview(parent,p.body,900)
  if(p.url)link(parent,'Open '+(p.type==='PR'?'PR':'issue')+' #'+p.id+' on GitHub ↗',p.url,'plain')
  safety(parent,p)
  if(proposal){
    const block=el(parent,'div',null,'quiet-inset')
    el(block,'small',row.decision?'Original recommendation':'Recommendation')
    el(block,'h2',proposal.action)
    el(block,'p',proposal.reason)
    link(block,'View source ↗',proposal.source,'plain')
    if(proposal.gap)el(block,'p','Unknown: '+proposal.gap,'note')
    if(proposal.test)el(block,'p','Test: '+proposal.test,'note')
  }
  if(p.comments?.length||(p.body?.length||0)>900)sources(parent,p)
}
function describe(d,row){
  const closed=Boolean(row?.receipt||row?.execution?.status==='closed')
  if(d.action==='Split scope')return d.split?.createdNumber?'Split scope → #'+d.split.createdNumber:'Split scope'
  if(d.category){
    const verb=closed?'Closed':state?.sandboxWrite&&!state?.example?'Close':'Propose closure'
    return verb+' · '+d.category
  }
  if(d.action==='Request evidence')return row?.packet?.type==='PR'?'Request changes':'Ask author'
  return d.verdict?'PR #'+d.pr+' · '+d.verdict:d.action
}
function threadStatus(row){
  const ex=row.execution
  if(row.superseded)return {label:'Earlier version',cls:'status-muted'}
  if(row.receipt?.mode==='stopped'||ex?.mode==='stopped')return {label:'Stopped tracking locally',cls:'status-muted'}
  if(row.receipt?.mode==='github'||row.receipt?.mode==='dry_run'||ex?.status==='closed')return {label:'Closed',cls:'status-ok'}
  if(row.receipt||ex?.status==='resolved')return {label:'Done',cls:'status-ok'}
  if(ex?.latestReply)return {label:'Author replied',cls:'status-info'}
  if(ex?.status==='failed')return {label:'Send failed',cls:'status-warn'}
  if(ex?.status==='blocked')return {label:'Blocked',cls:'status-warn'}
  if(ex?.status==='sent')return {label:'Sent · Awaiting reply',cls:'status-info'}
  if(row.decision?.reply||row.decision?.action==='Propose closure'){
    return {label:'Ready to send',cls:'status-warn'}
  }
  return {label:'In follow-up',cls:'status-muted'}
}
function taskRoute(r){
  return threadFollowRoute(r.packet.key)
}
function card(parent,row,kind){
  const {packet:p,decision:d,draft,proposal}=row
  const history=kind==='history', follow=kind==='follow'
  const url=history?decisionRoute(row):follow?taskRoute(row):caseRoute(row)
  const a=link(parent,'',url,'card')
  const meta=el(a,'small',null,'meta')
  const metaLeft=el(meta,'span')
  renderThreadBadge(metaLeft,p)
  metaLeft.append(' · '+p.repo+(p.author?' · @'+p.author:''))
  if(history||p.created)el(meta,'time',history?'Saved '+stamp(d.at):'Opened '+p.created.slice(0,10)).dateTime=history?d.at:p.created
  el(a,'h2',p.title)
  const missing=d&&pending(row)
  const saved=missing?.type==='repair'?'Incomplete · no closure reason':missing?.type==='review'?'Patch review pending · no verdict':d?describe(d,row):''
  const st=d?threadStatus(row):null
  const label=history?saved:follow?describe(d,row):draft?'Draft · '+describe(draft,row):proposal?'Suggested · '+proposal.action:'Needs review'
  el(a,'p',label,'actionline')
  const metaParts=[]
  if(p.type==='PR'&&Number.isFinite(p.changedFiles))metaParts.push(count(p.changedFiles,'file')+' (+'+p.additions+' −'+p.deletions+')')
  for(const lbl of (p.labels||[]).slice(0,3))metaParts.push(lbl)
  if(metaParts.length)el(a,'div',metaParts.join(' · '),'meta-inline')
  if(follow&&row.execution?.latestReply){
    el(a,'span','Author replied · @'+row.execution.latestReply.author,'tag tag-reply')
  }else if(st&&(history||follow)){
    el(a,'span',st.label,'tag')
  }
  if(follow&&row.task?.due&&d?.action!=='Propose closure')el(a,'span','Check '+row.task.due,'tag')
  if(!history&&!follow&&!state.example&&p.type!=='PR'){
    const linkedPrs=leads(p)
    if(linkedPrs.length){
      const prBar=el(a,'div',null,'card-pr-bar')
      el(prBar,'span',count(linkedPrs.length,'linked PR'),'pill-earned pill-earned-info')
      const expBtn=el(prBar,'button','Expand into case','card-expand-btn')
      expBtn.type='button'
      expBtn.onclick=async ev=>{
        ev.preventDefault()
        ev.stopPropagation()
        expBtn.disabled=true
        expBtn.textContent='Expanding…'
        try{
          await startBackgroundJob({kind:'expand',key:p.key,includeSearch:true,createGroup:true})
        }catch(err){
          notice.textContent=err.message||'Could not start expansion.'
          expBtn.disabled=false
          expBtn.textContent='Expand into case'
        }
      }
    }
  }
  if(!history&&protections(p).length)el(a,'span',protections(p).join(' · ')+' · Separate review','tag')
}
function inbox(index=false){
  const {inbox:rows,batch,followUp,groups,groupHistory}=state
  if(!index&&groups.length)return dashboard(state,groups[0])
  el(main,'small',batch.repo)
  el(main,'time','Scanned '+stamp(batch.at),'scanned').dateTime=batch.at
  const total=rows.length+groups.length
  heading(total?count(total,groups.length?'case':batch.includePRs?'thread':'issue')+' to review':'Inbox clear')
  for(const g of groups){
    const a=link(main,'','#group/'+g.id,'card')
    const issues=g.items.filter(i=>i.type!=='PR').length
    const prs=g.items.length-issues
    el(a,'small',g.repo+' · '+count(g.items.length,'thread')+' ('+count(issues,'issue')+(prs?' · '+count(prs,'PR'):'')+')')
    el(a,'h2',g.question)
    if(g.answer)el(a,'p',g.answer,'actionline')
  }
  const openPlans=groupHistory.filter(e=>e.pending.length)
  if(openPlans.length)link(main,count(openPlans.length,'saved case')+' in Follow-up →','#follow','plain')
  joinControl(state)
  if(state.earlier.length){
    const earlier=details(main,'Earlier scans · '+state.earlier.length)
    for(const r of state.earlier)card(earlier,r,'home')
  }
  if(rows.length){
    const list=el(main,'div',null,'list')
    for(const r of rows)card(list,r,'home')
    if(followUp.length)link(main,count(followUp.length,'item')+' in Follow-up →','#follow','plain')
  }else if(followUp.length){
    const r=followUp.find(r=>r.execution?.latestReply)||followUp.find(r=>r.task.type==='review')||followUp[0]
    const panel=el(main,'section',null,'panel resume')
    el(panel,'small','Continue in Follow-up · '+followUp.length+' pending')
    el(panel,'h2',threadLabel(r.packet)+' · '+r.packet.title)
    el(panel,'p',r.execution?.latestReply?'@'+r.execution.latestReply.author+' replied on GitHub.':r.task.type==='review'?'You chose to review a patch. There is no verdict yet.':describe(r.decision,r))
    link(panel,r.task.pr?r.task.label:'Continue #'+r.packet.id,taskRoute(r),'primary')
    link(panel,'All follow-ups →','#follow','plain')
  }else if(!groups.length&&!groupHistory.length)el(main,'p','No open threads in this scan. Use Load next cases or + Add issue or PR above.')
  if(!state.example&&total&&batch?.repo){
    const moreSize=Math.max(1,Math.min(10,Number(batch.limit)||5))
    const foot=el(main,'div',null,'inbox-load-more')
    button(foot,'Load next '+count(moreSize,'case'),async()=>{
      await startBackgroundJob({
        kind:'load-next',
        repo:batch.repo,
        order:batch.order||'oldest',
        limit:moreSize,
        includePRs:batch.includePRs!==false
      })
    },'btn-neutral')
  }
  if(!state.example&&!total)link(main,'Scan more threads →','#settings','plain')
}
function follow(){
  const headBar=el(main,'div',null,'followup-bar')
  const headText=el(headBar,'div')
  heading('Follow-up')
  headText.append(main.querySelector('h1'))
  const sCfg=state.settings||{}
  const scheduleNote=!state.example
    ?' · '+syncIntervalLabel(sCfg.replySyncIntervalHours??12)+(sCfg.lastReplySyncAt?' · Last checked '+stamp(sCfg.lastReplySyncAt):'')
    :''
  el(headText,'p','Track author replies, send remaining actions, or pick up separate threads.'+scheduleNote,'note')
  const pendingGroups=state.groupHistory.filter(e=>e.pending.length)
  if(!state.example&&(pendingGroups.length||state.followUp.length)){
    button(headBar,'Check for replies',async()=>{
      const n=turn()
      const res=await request('/followup/sync',{})
      if(n!==turn())return
      notice.textContent='Checked '+count(res.checked,'thread')+(res.replied?' · '+count(res.replied,'author reply')+' found.':' · No new replies yet.')+(res.closed?' · '+count(res.closed,'closed on GitHub')+'.':'')
      await render(true)
    })
  }
  const list=el(main,'div',null,'list')
  const items=followQueue(state)
  for(const item of items){
    if(item.kind==='group')followUpCard(list,item.data)
    else card(list,item.data,'follow')
  }
  if(!items.length)el(main,'p','No outstanding decisions.')
  if(state.parked.length){
    el(main,'h2','Drafts outside this scan')
    for(const r of state.parked)card(main,r,'home')
  }
}
function recallCard(parent,hit){
  const {decision:d,matchType,guidance,matched}=hit
  const href=hit.kind==='shared'?'#saved/'+d.numericId:'#decision/'+encodeURIComponent(d.id)+'/'+d.at
  const a=link(parent,'',href,'card recall-card'+(matchType==='exception'?' recall-exception':''))
  el(a,'small',d.id+' · '+stamp(d.at)+' · '+d.executionStatus)
  el(a,'h2',d.question)
  el(a,'p',d.answer,'actionline')
  el(a,'p',guidance,'note')
  if(matchType==='exception'&&d.exceptions.length){
    el(a,'p','Outside scope: '+d.exceptions.map(e=>e.type+' #'+e.id+' ('+e.title+')').join(', '),'note')
  }
  el(a,'span',matchType==='exception'?'Exception — outside scope':'Matches ruling','tag '+(matchType==='exception'?'tag-warn':'tag-teal'))
  if(matched?.length)el(a,'span','Matched: '+matched.join(', '),'tag')
}
function history(){
  heading('Decisions')
  if(!state.history.length&&!state.groupHistory.length){el(main,'p','No decisions saved yet.');return}
  const search=field(main,'Find by issue, symptom, component, or decision','')
  search.type='search'
  search.placeholder='e.g. "lose my place on Tab", "duplicate retry", #6, D-1'
  const list=el(main,'div',null,'list')
  function results(){
    list.replaceChildren()
    const q=search.value.trim()
    if(!q){
      for(const entry of state.groupHistory)savedCard(list,entry)
      for(const r of state.history)card(list,r,'history')
      return
    }
    const recalled=recallDecisions(state,q,{limit:12})
    const seenShared=new Set(), seenSingle=new Set()
    for(const hit of recalled){
      recallCard(list,hit)
      if(hit.kind==='shared')seenShared.add(hit.decision.numericId)
      else seenSingle.add(hit.decision.id+'|'+hit.decision.at)
    }
    const low=q.toLowerCase()
    for(const entry of state.groupHistory){
      if(seenShared.has(entry.id))continue
      const {id,group:g,plan}=entry
      const fields=['D-'+id,g.question,plan.answer,g.plans[plan.choice].label,plan.reason,...g.items.flatMap(i=>[i.key,i.title,i.why]),...plan.rows.flatMap(r=>[r.action,r.reason,r.reply,r.next])]
      if(fields.join(' ').toLowerCase().includes(low))savedCard(list,entry)
    }
    for(const r of state.history){
      if(seenSingle.has(r.packet.key+'|'+r.decision.at))continue
      const {decision:d,packet:p}=r
      if([p.key,p.title,d.reason,d.next,describe(d,r)].join(' ').toLowerCase().includes(low))card(list,r,'history')
    }
    if(!list.children.length)el(list,'p','No matching decisions.')
  }
  search.oninput=results
  results()
}
function legacyWarning(parent,r){
  const task=pending(r)
  if(task?.type==='repair'){
    const box=el(parent,'aside',null,'guard')
    el(box,'strong','This proposal needs a fresh rationale')
    el(box,'p','No closure reason was selected.'+(r.decision.reason===r.proposal?.reason&&r.proposal.action!=='Propose closure'?' The saved text belongs to “'+r.proposal.action+'”.':'')+' Nothing was closed.')
  }
}
function issue(row){
  const {packet:p,decision:d,proposal,prior}=row
  if(!d)picker(state,caseRoute(row))
  if(state.example){
    heading(p.title)
    const box=el(main,'section',null,'panel narrow')
    el(box,'h2',p.protected?'Separate review recommended':'Left for separate review')
    el(box,'p',proposal.reason)
    editor(box,row,null,state)
    link(box,'Return to the inbox','#home','plain')
    return
  }
  link(main,d?'← Follow-up':'← Inbox',d?'#follow':'#home','back')
  const eyebrow=el(main,'small')
  renderThreadBadge(eyebrow,p)
  eyebrow.append(' · '+p.repo)
  heading(p.title)
  const grid=el(main,'div',null,'grid')
  const left=el(grid,'section',null,'panel'),right=el(grid,'section')
  if(row.task?.type==='repair')legacyWarning(left,row)
  if(d)link(left,'Current decision · '+describe(d,row),decisionRoute(row),'plain')
  const last=prior?.findLast(s=>s.decision)
  if(row.related)link(left,'Compare earlier decision D-'+row.related+' · verify its scope','#saved/'+row.related,'plain')
  if(row.recalled?.length){
    for(const hit of row.recalled){
      const box=el(left,'aside',null,'recall-strip'+(hit.matchType==='exception'?' recall-exception':''))
      const head=el(box,'div',null,'recall-strip-head')
      el(head,'strong',(hit.matchType==='exception'?'Outside ':'Decision recall · ')+hit.decision.id+(hit.matchType==='exception'?' · Exception':' · Prior ruling'))
      if(hit.matched?.length)el(head,'span','Matched: '+hit.matched.join(', '),'note')
      el(box,'p',hit.decision.answer,'note')
      const acts=el(box,'div',null,'recall-strip-actions')
      if(hit.matchType!=='exception'&&!d){
        button(acts,'Use '+hit.decision.id+' closure plan',()=>editorCtl?.prefillClosureFromRecall?.(hit),'inline-action')
      }
      link(acts,'View '+hit.decision.id+' →','#saved/'+hit.decision.numericId,'plain')
    }
  }
  if(last?.decision.groupId&&last.decision.groupId!==row.related){
    link(left,'Compare the earlier shared decision','#saved/'+last.decision.groupId,'plain')
  }else if(last&&!last.decision.groupId){
    el(left,'p','Evidence changed. Check the earlier decision before choosing again.','guard')
    link(left,describe(last.decision,last)+' ↗',decisionRoute(last))
  }
  brief(left,row)
  if(!d&&!state.example){
    const addHost=el(left,'div',null,'case-add-thread-host')
    const linkBar=el(left,'div',null,'story-links')
    const addBtn=button(linkBar,'+ Add thread to case',()=>{},'inline-action')
    renderAddThreadDrawer(addHost,state,{sourceRow:row,toggleBtn:addBtn})
  }
  const candidates=p.type==='PR'?[]:leads(p)
  const lead=recommendedLead(row)
  if(p.type==='PR'){
    const panel=el(right,'section',null,'panel')
    link(panel,'Inspect PR #'+p.id+' diff →',patchRoute(row,p.id),'btn-neutral')
  }else if(candidates.length){
    const panel=el(right,'section',null,'panel')
    if(lead)link(panel,'Review PR #'+lead.id+' diff →',patchRoute(row,lead.id),'primary')
    const others=candidates.filter(c=>c!==lead&&c.id!==lead?.id)
    const target=lead&&others.length?details(panel,'Other PRs mentioned ('+others.length+')'):panel
    if(others.length){
      const linkRow=el(target,'div',null,'action-buttons')
      linkRow.style.marginTop=lead?'8px':'0'
      for(const ref of others)link(linkRow,'Inspect PR #'+ref.id+' →',patchRoute(row,ref.id),'plain')
    }
  }
  let editorCtl=null
  editor(right,row,null,state,lead||candidates[0]||null,{
    adviceRenderer:host=>renderSingleAdvice(host,row),
    onReady:ctl=>{editorCtl=ctl}
  })
}
function diff(parent,patch){
  const {files}=patch
  if(patch.checks?.length){
    const guide=el(parent,'section',null,'panel guide')
    el(guide,'h2','What to check')
    el(guide,'p','Review notes for '+patch.head.slice(0,10)+'. These checks are not test results.','note')
    for(const c of patch.checks){
      const section=el(guide,'div',null,'check')
      el(section,'h3',c.need)
      el(section,'p',c.observation)
      el(section,'p',c.test,'note')
      button(section,'Show '+c.file.split('/').pop(),()=>{
        search.value=c.file
        draw()
        const d=[...list.children].find(el=>el.dataset.path===c.file)
        d.open=true
        d.querySelector('summary').focus()
        search.scrollIntoView({block:'start'})
      })
    }
  }
  const box=el(parent,'section',null,'panel files')
  el(box,'h2','Changed files')
  const tests=files.filter(f=>/(^|[./_-])(tests?|spec|__tests__)([./_-]|$)/i.test(f.name))
  el(box,'p',files.length+' of '+patch.count+' files · '+tests.length+' test files by name. Diff excerpts only. Tests have not been run by Clawback.','note')
  const search=field(box,'Filter paths','')
  search.type='search'
  const list=el(box,'div',null,'filelist')
  function draw(){
    list.replaceChildren()
    for(const f of files.filter(f=>f.name.toLowerCase().includes(search.value.toLowerCase()))){
      const d=details(list,f.name)
      d.dataset.path=f.name
      const s=d.querySelector('summary')
      el(s,'span','+'+f.added+' −'+f.removed)
      d.ontoggle=()=>{
        if(!d.open||d.children.length>1)return
        if(f.partial)el(d,'p','Incomplete excerpt. Open the full diff on GitHub.')
        if(f.patch){
          const pre=el(d,'pre')
          pre.tabIndex=0
          for(const line of f.patch.split('\n'))el(pre,'div',line||' ',line.startsWith('+')?'add':line.startsWith('-')?'del':'')
        }
      }
    }
    if(!list.children.length)el(list,'p','No matching files in the loaded excerpt.')
  }
  search.oninput=draw
  draw()
}
async function review(row,pr,refresh=false){
  const {packet:p}=row
  const isSelfPr=p.type==='PR'&&p.id===pr
  const ref=isSelfPr?{id:p.id,url:p.url,source:p.url}:leads(p).find(c=>c.id===pr)
  if(!ref)throw Error('Patch not referenced in this issue. Return to the case.')
  const n=turn()
  link(main,isSelfPr?'← PR #'+p.id:'← Issue #'+p.id,caseRoute(row),'back')
  el(main,'small',isSelfPr?p.repo+' · PR #'+pr:p.repo+' · #'+p.id+' → PR #'+pr)
  heading('Review PR #'+pr)
  const bar=el(main,'div',null,'tools')
  link(bar,'Full diff on GitHub ↗',ref.url+'/files')
  if(!isSelfPr)link(bar,'Why this PR? ↗',ref.source)
  const prSessionHost=el(main,'div')
  const toolBtns=el(bar,'div',null,'tools-actions')
  prSession(prSessionHost,state,p.repo,{id:pr,type:'PR',url:ref.url},{buttonParent:toolBtns,label:'Review PR #'+pr+' in OpenClaw',issueId:p.id})
  button(toolBtns,'Refresh patch',()=>render(true))
  const loading=el(main,'p','Reading the patch and checking its revision…','note')
  let result
  try{result=await request('/review',{...identity(row),pr,refresh})}
  catch(e){
    if(n!==turn())return
    loading.remove()
    el(main,'p',e.message+' No verdict saved. Try Refresh patch or return to the issue.','guard')
    brief(main,row)
    return
  }
  if(n!==turn())return
  loading.remove()
  const {patch,warning}=result
  if(warning)el(main,'p','Saved snapshot only. '+warning+' You can record your finding; recheck the revision before relying on it.','guard')
  const grid=el(main,'div',null,'grid')
  const left=el(grid,'section'),right=el(grid,'section')
  const panel=el(left,'div',null,'panel')
  el(panel,'small',patch.state+' · @'+(patch.author||'unknown'))
  el(panel,'h2',patch.title)
  el(panel,'p',count(patch.count,'file')+'  ·  +'+patch.added+'  −'+patch.removed,'stats')
  if(patch.labels?.length){
    const chips=el(panel,'div',null,'card-chips')
    for(const lbl of patch.labels.slice(0,6))el(chips,'span',lbl,'label-chip')
  }
  link(panel,patch.head.slice(0,10)+' ↗','https://github.com/'+p.repo+'/commit/'+patch.head)
  el(panel,'span','  against '+patch.branch+' · '+patch.base.slice(0,10))
  el(panel,'p','Snapshot '+stamp(patch.at),'note')
  el(details(panel,'Author’s description · excerpt'),'p',patch.body)
  if(!isSelfPr){
    el(left,'h2','Check against Issue #'+p.id)
    el(left,'p',p.title,'brief')
    if(row.proposal?.action==='Review patch'&&recommendedLead(row)?.id===pr)el(left,'p',row.proposal.test||row.proposal.reason)
  }
  safety(left,p)
  if(!isSelfPr||p.comments?.length)sources(left,p)
  diff(right,patch)
  editor(right,row,patch,state)
}

// Single-thread Follow-up Fast Path (#thread-followup/:key) — same two-column Case Desk shell
// as multi-thread Follow-up & Inbox, with zero group clutter and everything above the fold.
function threadFollowUp(row){
  const {packet:p,decision:d,receipt,execution:ex}=row
  const selfHref=threadFollowRoute(p.key)
  followPicker(state,selfHref)
  const canWrite=Boolean(state.sandboxWrite&&!state.example)
  const trainingMode=Boolean(state.trainingMode&&!state.example&&!canWrite)
  const canRun=canWrite||trainingMode
  const closes=d.action==='Propose closure'
  const closed=Boolean(receipt?.mode==='github'||receipt?.mode==='dry_run'||ex?.status==='closed')
  const stopped=Boolean(receipt?.mode==='stopped'||ex?.mode==='stopped')
  const done=Boolean(receipt||ex?.status==='resolved'||closed)
  const failed=ex?.status==='failed'||ex?.status==='blocked'
  const task=pending(row)

  const grid=el(main,'div',null,'grid shared')
  const left=el(grid,'section',null,'panel story')
  const right=el(grid,'section',null,'panel decision')

  // Left: Metadata, Multicolor Progress Bar, Recorded Decision, Sources, Links
  const tfMeta=el(left,'div',null,'story-meta')
  renderThreadBadge(tfMeta,p)
  tfMeta.append(' · '+p.repo+' · '+stamp(d.at))
  const h=el(left,'h1',p.title)
  document.title='Clawback · Follow-up · '+h.textContent
  renderMetaChips(left,p)
  renderMulticolorProgress(left,{
    closed:closed?1:0,
    stoppedTracking:stopped?1:0,
    awaitingPr:!done&&(p.type==='PR'||Boolean(task?.pr))?1:0,
    waiting:!done&&p.type!=='PR'&&!task?.pr?1:0,
    total:1
  })
  const recBox=el(left,'div',null,'quiet-inset')
  el(recBox,'span','Recorded decision','section-label')
  el(recBox,'h2',describe(d,row),'decision-outcome-title')
  if(d.reason)el(recBox,'p',d.reason,'note')
  if(d.warnings?.length)el(recBox,'p',d.warnings.join('\n'),'guard')
  legacyWarning(left,row)
  sources(left,p)
  const leftLinks=el(left,'div',null,'story-links')
  link(leftLinks,'Decision record →',decisionRoute(row),'plain')
  reviewChatButton(leftLinks,state,{kind:'thread',key:p.key})
  link(leftLinks,'Edit decision',caseRoute(row),'plain')
  if(task?.pr)link(leftLinks,'Review PR #'+task.pr+' diff →',patchRoute(row,task.pr),'plain')
  else if(d.pr)link(leftLinks,'Recheck PR #'+d.pr,patchRoute(row,d.pr),'plain')

  // Right: Milestone Inset + Single Thread Row (Author Quote + Intent Dropdown) + Reply + Single CTA
  const milestone=el(right,'section',null,'quiet-inset')
  const mHead=el(milestone,'div',null,'quiet-inset-head')
  const mTitle=el(mHead,'h2')
  const syncMeta=el(mHead,'span',null,'sync-meta')
  if(done){
    mTitle.append(closed?'Closed':stopped?'Stopped tracking locally':'Completed')
    el(mTitle,'span',closed?'Closed':'Done','pill-earned pill-earned-ok')
  }else if(failed){
    mTitle.append(ex.status==='blocked'?'Blocked':'Failed write')
    el(mTitle,'span','Retry','pill-earned pill-earned-warn')
  }else if(ex?.latestReply){
    mTitle.append('Author replied')
    el(mTitle,'span',ex.latestReply.at?stamp(ex.latestReply.at):'New','pill-earned pill-earned-info')
  }else if(task?.pr){
    mTitle.append('Patch review pending · PR #'+task.pr)
    el(mTitle,'span','Awaiting review','pill-earned pill-earned-info')
  }else{
    mTitle.append(closes?'Ready to close':'Awaiting follow-up')
    if(d.due&&!closes)el(mTitle,'span','Check '+d.due,'pill-earned pill-earned-muted')
  }
  if(!state.example&&!done){
    const checkBtn=button(syncMeta,'Check GitHub',async()=>{
      const n=turn()
      checkBtn.textContent='Checking GitHub…'
      const res=await request('/followup/sync',{key:p.key})
      if(n!==turn())return
      notice.textContent=res.replied?'New author reply found.':res.closed?'Thread closed on GitHub.':'No new replies yet.'
      await render(true)
    },'inline-action')
    checkBtn.title='Check GitHub for new author replies and closure status'
  }
  if(failed)el(milestone,'p',ex.note||'Retry this action.','guard')
  else if(!done&&d.next&&d.next!=='Review the unsent closure proposal')el(milestone,'p','Next check: '+d.next,'note')
  if(!done&&!state.example){
    const mActs=el(milestone,'div',null,'milestone-actions')
    prChatButton(mActs,state,{kind:'thread',key:p.key,label:p.type==='PR'?'Open PR review chat ↗':'Open PR handoff chat ↗'})
    if(task?.pr)link(mActs,'Inspect PR #'+task.pr+' diff →',patchRoute(row,task.pr),'plain')
  }

  if(done){
    const doneRow=el(right,'div',null,'action-buttons')
    if(canRun&&closed){
      button(doneRow,'Reopen',async()=>{
        await request('/thread/reopen',identity(row))
        notice.textContent='Reopened #'+p.id+'.'
        await render(true)
      },'btn-neutral')
    }else if(stopped||ex?.mode==='manual'){
      button(doneRow,'Resume tracking',async()=>{
        await request('/thread/mark',{...identity(row),state:'pending'})
        await render(true)
      },'btn-neutral')
    }
    const nextHref=nextFollowUpHref(state,selfHref)
    link(doneRow,nextHref==='#follow'?'Back to Follow-up →':'Next follow-up →',nextHref,'primary')
    return
  }

  const SINGLE_INTENT_CAT={
    close_fixed:'Fixed on main',
    close_solved:'Solved differently',
    close_superseded:'Superseded by',
    close_duplicate:'Duplicate',
    close_not_planned:'Not planned',
    close_na:'No longer applicable'
  }
  const SINGLE_CAT_INTENT={
    'Fixed on main':'close_fixed',
    'Solved differently':'close_solved',
    'Superseded by':'close_superseded',
    'Duplicate':'close_duplicate',
    'Not planned':'close_not_planned',
    'No longer applicable':'close_na'
  }
  const opts=canRun
    ?(p.type==='PR'
        ?[['hold','Hold · Keep waiting'],['close_superseded','Close PR · Superseded'],['close_not_planned','Close PR · Not planned'],['close_duplicate','Close PR · Duplicate'],['close_na','Close PR · No longer applicable'],['reply','Reply & keep open'],['stop_tracking','Stop tracking locally']]
        :[['hold','Hold · Keep waiting'],['close_fixed','Close · Fixed on main'],['close_solved','Close · Solved differently'],['close_superseded','Close · Superseded by…'],['close_duplicate','Close · Duplicate of…'],['close_not_planned','Close · Not planned'],['close_na','Close · No longer applicable'],['reply','Reply & keep open'],['stop_tracking','Stop tracking locally']])
    :[['mark_done','Mark done'],['mark_sent','Mark sent'],['stop_tracking','Stop tracking locally']]
  let intent=canRun
    ?(closes?(SINGLE_CAT_INTENT[d.category]||(p.type==='PR'?'close_superseded':'close_not_planned')):(ex?.latestReply?'reply':'hold'))
    :(closes?'mark_done':'mark_sent')
  let closeRef=normalizeCloseRef(d.evidence||d.referenceNote||row.advice?.closeRef||'')
  const defaultReply=(mode,refVal=closeRef)=>{
    if(mode==='reply'&&ex?.latestReply)return 'Thanks @'+ex.latestReply.author+' for the update! '
    if(d.reply&&!['done','already_done','dry_run'].includes(ex?.steps?.comment?.status)&&mode===(SINGLE_CAT_INTENT[d.category]||''))return d.reply
    const cat=SINGLE_INTENT_CAT[mode]
    if(cat)return closureReplyFor(p,cat,refVal,d.reason||'')
    return ''
  }
  let replyText=defaultReply(intent)
  let customEdited=false

  const rEl=el(right,'div',null,'fu-row')
  rEl.style.borderTop='0'
  const mainCol=el(rEl,'div',null,'fu-row-main')
  const titleEl=el(mainCol,'div',null,'fu-row-title')
  const idStr=threadLabel(p)
  if(p.url){
    const a=link(titleEl,'',p.url)
    renderThreadBadge(a,p)
    a.append(' · '+p.title+' ↗')
  }else{
    renderThreadBadge(titleEl,p)
    titleEl.append(' · '+p.title)
  }
  if(ex?.latestReply){
    const q=el(mainCol,'div',null,'inline-quote author-reply-box')
    el(q,'div','@'+ex.latestReply.author+(ex.latestReply.at?' · '+stamp(ex.latestReply.at):''),'who')
    q.append(ex.latestReply.body)
  }
  const refRow=el(mainCol,'div',null,'fu-ref-row')
  const refInput=el(refRow,'input')
  refInput.placeholder='Reference #xxx or commit (optional)'
  refInput.setAttribute('aria-label','Closure reference for '+idStr)
  refInput.value=closeRef
  const selWrap=el(rEl,'span',null,'sel-wrap')
  const dot=el(selWrap,'span','','sdot')
  const toneOf=v=>['close_fixed','close_solved','mark_done'].includes(v)?'done':['close_superseded','close_duplicate','close_not_planned','close_na'].includes(v)?'close':v==='reply'||v==='mark_sent'?'pr':'sep'
  dot.dataset.tone=toneOf(intent)
  const sel=el(selWrap,'select')
  sel.setAttribute('aria-label','Follow-up action for '+idStr)
  for(const [v,l] of opts)el(sel,'option',l).value=v
  sel.value=intent

  const msgWrap=el(right,'div',null,'proposed-messages')
  const msgLabel=el(msgWrap,'label','Follow-up reply')
  const area=el(msgWrap,'textarea')
  area.id='single-fu-reply'
  msgLabel.htmlFor=area.id
  area.rows=3
  area.value=replyText
  area.placeholder='Thank the author, state the outcome, and explain briefly.'
  area.oninput=()=>{replyText=area.value;customEdited=true}

  const liveConfirmHost=el(right,'div')
  const foot=el(right,'footer')
  const commitBtn=button(foot,'',()=>requestCommit(),'primary')
  const hint=el(foot,'span','','note')
  hint.style.marginLeft='auto'

  const syncUi=()=>{
    dot.dataset.tone=toneOf(intent)
    const curCat=SINGLE_INTENT_CAT[intent]
    refRow.hidden=!curCat||!closeReasonNeedsRef(curCat)
    msgWrap.hidden=intent==='stop_tracking'||intent==='hold'
    commitBtn.disabled=intent==='hold'
    if(!canRun){
      commitBtn.textContent=intent==='mark_sent'?'Mark sent':intent==='stop_tracking'?'Stop tracking & finish':'Mark done & finish'
      hint.textContent=intent==='stop_tracking'?'Leaves #'+p.id+' open on GitHub.':'Updates local status.'
    }else if(intent==='hold'){
      commitBtn.textContent='No actions staged'
      hint.textContent=d.action==='Split scope'&&d.split?.createdNumber?'Tracking remaining scope in #'+d.split.createdNumber+'.':'Choose an action above when ready.'
    }else if(intent==='reply'){
      commitBtn.textContent='Send reply'
      hint.textContent='Stays in Follow-up.'
    }else if(intent==='stop_tracking'){
      commitBtn.textContent='Stop tracking & finish'
      hint.textContent='Leaves #'+p.id+' open on GitHub.'
    }else{
      commitBtn.textContent='Close & finish'
      hint.textContent='Completes #'+p.id+' · advances to next follow-up'
    }
  }
  refInput.oninput=()=>{
    closeRef=normalizeCloseRef(refInput.value)
    if(!customEdited){replyText=defaultReply(intent,closeRef);area.value=replyText}
  }
  sel.onchange=()=>{
    intent=sel.value
    if(!customEdited){replyText=defaultReply(intent,closeRef);area.value=replyText}
    syncUi()
  }
  syncUi()

  function requestCommit(){
    if(canWrite&&(Boolean(SINGLE_INTENT_CAT[intent])||intent==='reply')){
      liveConfirmHost.replaceChildren()
      const box=el(liveConfirmHost,'div',null,'live-confirm-bar')
      el(box,'strong','Confirm live GitHub action on '+p.repo+' #'+p.id)
      const cCat=SINGLE_INTENT_CAT[intent]
      el(box,'p',intent==='reply'?'Post comment on #'+p.id+'.':'Post reply and close #'+p.id+(cCat?' ('+formatCloseReason(cCat,closeRef)+')':'')+'.')
      const acts=el(box,'div',null,'action-buttons')
      button(acts,'Confirm & execute on GitHub',()=>{liveConfirmHost.replaceChildren();runCommit()},'primary')
      button(acts,'Cancel',()=>{liveConfirmHost.replaceChildren()},'btn-neutral')
      return
    }
    runCommit()
  }

  async function runCommit(){
    const n=turn()
    commitBtn.disabled=true
    commitBtn.textContent='Applying…'
    try{
      if(intent==='stop_tracking'){
        await request('/thread/mark',{...identity(row),state:'stopped'})
        notice.textContent='Stopped tracking #'+p.id+' locally (still open on GitHub).'
      }else if(intent==='mark_done'||intent==='mark_sent'){
        await request('/thread/mark',{...identity(row),state:intent==='mark_done'?'resolved':'sent'})
        notice.textContent=intent==='mark_done'?'Marked #'+p.id+' done.':'Marked #'+p.id+' sent.'
      }else{
        const isClose=intent!=='reply'
        const closeReason=closeReasonToGithubState(SINGLE_INTENT_CAT[intent]||'Not planned')
        const updated=await request('/thread/reply',{...identity(row),body:area.value,close:isClose,closeReason})
        if(n!==turn())return
        notice.textContent=updated.execution?.note||(isClose?'Closed.':'Reply sent.')
        if(updated.execution?.status==='blocked'){
          await render(true)
          return
        }
      }
      if(n!==turn())return
      if(intent==='reply'||intent==='mark_sent'){
        await render(true)
        return
      }
      const nextState=await request('/queue')
      if(n!==turn())return
      const nextHref=nextFollowUpHref(nextState,selfHref)
      if(nextHref!==selfHref){location.hash=nextHref;return}
      await render(true)
    }catch(err){
      if(n!==turn())return
      notice.textContent=err.message
      commitBtn.disabled=false
      syncUi()
    }
  }
}

// Decisions tab immutable record (#decision/:key/:at).
function decision(row){
  const {packet:p,decision:d,receipt,execution:ex,superseded}=row
  const canWrite=Boolean(state.sandboxWrite&&!state.example)
  const trainingMode=Boolean(state.trainingMode&&!state.example&&!canWrite)
  const canRun=canWrite||trainingMode
  const closed=Boolean(receipt?.mode==='github'||receipt?.mode==='dry_run'||ex?.status==='closed')
  const stopped=Boolean(receipt?.mode==='stopped'||ex?.mode==='stopped')
  const done=Boolean(receipt||ex?.status==='resolved'||closed)
  const sent=['done','already_done','manual','dry_run'].includes(ex?.steps?.comment?.status)||ex?.status==='sent'||closed
  const st=threadStatus(row)

  savedPicker(state,decisionRoute(row))
  link(main,'← Decisions','#history','back')
  el(main,'small',p.repo+' · '+(p.type==='PR'?'PR':'Issue')+' #'+p.id+' · '+stamp(d.at))
  heading(p.title)

  const panel=el(main,'section',null,'panel narrow')
  const outcomeBar=el(panel,'div',null,'decision-outcome-line')
  const leftHead=el(outcomeBar,'div')
  el(leftHead,'h2',describe(d,row),'decision-outcome-title')
  if(p.url)link(leftHead,'Open '+(p.type==='PR'?'PR':'issue')+' #'+p.id+' on GitHub ↗',p.url,'plain')
  el(outcomeBar,'span',st.label,'status-pill '+st.cls)

  renderMetaChips(panel,p)
  legacyWarning(panel,row)

  if(done||sent){
    const recRow=el(panel,'div',null,'receipt-row')
    const recText=closed?'Closed · '+stamp(ex?.at||receipt?.at||d.at)
      :stopped?'Stopped tracking locally (open on GitHub) · '+stamp(receipt?.at||ex?.at||d.at)
      :done?(receipt?.state||'Done')+' · '+stamp(receipt?.at||ex?.at||d.at)
      :'Sent · '+stamp(ex?.at||d.at)
    el(recRow,'span',recText,'receipt-ok')
    const commentUrl=ex?.steps?.comment?.url||receipt?.url
    if(commentUrl)link(recRow,'View comment ↗',commentUrl,'source')
  }

  if(d.patch)link(panel,'Reviewed PR #'+d.pr+' at '+d.head.slice(0,10)+' ↗','https://github.com/'+p.repo+'/commit/'+d.head,'plain')
  if(d.warnings?.length)el(panel,'p',d.warnings.join('\n'),'guard')
  if(d.referenceNote)el(panel,'p','Reference note: '+d.referenceNote,'note')
  if(d.evidence)link(panel,'Cited link ↗',d.evidence,'plain')
  if(d.reason&&d.reason.trim()!==(d.reply||'').trim())el(panel,'p',d.reason)

  if(d.split){
    const sBox=el(panel,'div',null,'split-record-box')
    el(sBox,'span',d.split.createdNumber?'Created narrow follow-up issue':'Split scope draft','section-label')
    el(sBox,'h3',(d.split.createdNumber?'#'+d.split.createdNumber+' · ':'')+d.split.title)
    if(d.split.createdUrl)link(sBox,'Open new issue #'+d.split.createdNumber+' on GitHub ↗',d.split.createdUrl,'plain')
    const bodyDet=details(sBox,'Narrow issue body')
    el(bodyDet,'pre',d.split.body)
    draftCopy(sBox,'Title: '+d.split.title+'\n\n'+d.split.body,'Copy issue draft')
  }

  if(d.reply){
    el(panel,'span',sent?'Sent message':'Recorded message','section-label')
    const box=el(panel,'div',null,'reply-preview')
    el(box,'p',d.reply)
  }

  if(!superseded){
    const btns=el(panel,'div',null,'action-buttons')
    if(done&&canRun&&closed){
      button(btns,'Reopen',async()=>{
        const n=turn()
        await request('/thread/reopen',identity(row))
        if(n!==turn())return
        notice.textContent='Reopened #'+p.id+'.'
        location.hash=threadFollowRoute(p.key)
      },'inline-action')
    }else if(done&&(stopped||ex?.mode==='manual')){
      button(btns,'Reopen follow-up',async()=>{
        const n=turn()
        await request('/thread/mark',{...identity(row),state:'pending'})
        if(n!==turn())return
        location.hash=threadFollowRoute(p.key)
      },'inline-action')
    }
    if(!done)link(btns,'Open in Follow-up →',threadFollowRoute(p.key),'primary')
    reviewChatButton(btns,state,{kind:'thread',key:p.key})
    link(btns,'Edit decision',caseRoute(row),'plain')
    if(d.pr)link(btns,'Recheck PR #'+d.pr,patchRoute(row,d.pr),'plain')
  }

  sources(panel,p)
}

// Practice pickers switch within a single snapshot. Entering a section or
// opening a newly saved decision still reads the register, including versions.
let visibleSection
function section(page){
  return !page||page==='home'||page==='group'?'cases':page
}
function loadedPracticeView(page,key){
  if(!state?.practice||section(page)!==visibleSection)return false
  if(page==='saved')return state.groupHistory.some(e=>String(e.id)===key)
  if(page==='group')return state.groups.some(g=>g.id===key)
  return !page||page==='home'
}
function loading(busy){
  // Keep the last screen in place without allowing actions on the old route.
  main.inert=busy
  if(busy)main.setAttribute('aria-busy','true')
  else main.removeAttribute('aria-busy')
  notice.textContent=busy?'Loading…':''
}
let authReady=false
let authInFlight=null

function consumeHashToken(){
  const rawHash=location.hash.slice(1)
  if(!rawHash)return ''
  const parts=rawHash.split('&')
  let found=''
  const kept=[]
  for(const p of parts){
    const m=p.match(/^(?:token|clawback_token)=([a-zA-Z0-9._-]{24,256})$/)
    if(m&&!found)found=m[1]
    else if(p)kept.push(p)
  }
  if(!found)return ''
  const nextHash=kept.length?'#'+kept.join('&'):'#home'
  try{history.replaceState(null,'',location.pathname+location.search+nextHash)}catch{location.hash=nextHash}
  return found
}

function renderPortalSignIn(errorMsg=''){
  loading(false)
  main.replaceChildren()
  const card=el(main,'section',null,'panel narrow auth-panel')
  el(card,'h1','Sign in to Clawback')
  const intro=el(card,'p',null,'note')
  appendInlineMarkdown(intro,'Ask **Clawback** in OpenClaw chat for a single-use unlock code (valid 2 minutes), or paste your local Portal token.')
  const tokInput=field(card,'Unlock code or Portal token','',null)
  tokInput.type='password'
  tokInput.autocomplete='off'
  tokInput.spellcheck=false
  tokInput.placeholder='XXXX-XXXX unlock code (from Clawback chat) or Portal token'
  const msg=el(card,'p',errorMsg,'guard')
  if(!errorMsg)msg.hidden=true
  const submit=async()=>{
    const val=tokInput.value.trim()
    if(!val){msg.hidden=false;msg.textContent='Enter your unlock code or Portal token first.';return}
    msg.hidden=true
    try{
      await authenticateWithToken(val)
      authReady=true
      reloadCustomThemeCss()
      refreshJobs()
      await render(true)
    }catch(err){
      msg.hidden=false
      msg.textContent=err.message||'Invalid or expired unlock code.'
    }
  }
  const acts=el(card,'div',null,'action-buttons auth-actions')
  button(acts,'Unlock Decision Desk',submit,'primary')
  const showBtn=button(acts,'Show',()=>{
    const reveal=tokInput.type==='password'
    tokInput.type=reveal?'text':'password'
    showBtn.textContent=reveal?'Hide':'Show'
  },'inline-action')
  tokInput.onkeydown=ev=>{if(ev.key==='Enter'){ev.preventDefault();submit()}}
  const tip=el(card,'p',null,'note auth-tip')
  appendInlineMarkdown(tip,'No terminal needed — say *"give me an unlock code"* to your **Clawback** agent in OpenClaw chat.')
}

async function ensureAuthenticated(){
  const hashToken=consumeHashToken()
  if(hashToken){
    authInFlight=(async()=>{
      try{
        await authenticateWithToken(hashToken)
        authReady=true
        reloadCustomThemeCss()
        refreshJobs()
        return true
      }finally{
        authInFlight=null
      }
    })()
    return authInFlight
  }
  if(authInFlight)return authInFlight
  if(authReady&&getCsrfToken())return true
  authInFlight=(async()=>{
    try{
      const status=await checkAuthStatus()
      if(status?.authenticated){
        authReady=true
        reloadCustomThemeCss()
        refreshJobs()
        return true
      }
      authReady=false
      return false
    }finally{
      authInFlight=null
    }
  })()
  return authInFlight
}

async function render(refresh=false){
  const n=advance()
  try{
    const okAuth=await ensureAuthenticated()
    if(n!==turn())return
    if(!okAuth){
      visibleSection=undefined
      renderPortalSignIn()
      return
    }
  }catch(err){
    if(n!==turn())return
    visibleSection=undefined
    renderPortalSignIn(err.message)
    return
  }
  const [page,key,part,value]=location.hash.slice(1).split('/')
  try{
    if(refresh||!loadedPracticeView(page,key)){
      loading(true)
      const next=await request('/queue')
      if(n!==turn())return
      state=next
      if(!themeSynced&&state.settings){
        themeSynced=true
        syncThemeFromServer(state.settings)
      }
    }
    loading(false)
    main.replaceChildren()
    visibleSection=section(page)
    const matches=r=>encodeURIComponent(r.packet.key)===key
    const row=[...state.inbox,...state.followUp,...state.parked,...state.earlier].find(matches)||state.history.find(r=>matches(r)&&!r.superseded)
    const archived=state.history.find(r=>matches(r)&&r.decision.at===part)
    const group=state.groups.find(g=>g.id===key)
    const saved=state.groupHistory.find(e=>String(e.id)===key)
    counters(state)
    const needsWelcome=!state.batch&&!state.example&&!state.privateRepo
    const tab=page==='help'?'help':page==='case'?row?.decision?'follow':'home':['followup','thread-followup'].includes(page)?'follow':['saved','decision'].includes(page)?'history':page==='log'?'log':['group','threads'].includes(page)?'home':page==='settings'?'settings':(!state.batch&&state.privateRepo)?'settings':page||'home'
    for(const a of document.querySelectorAll('nav a')){
      if(a.hash==='#'+tab)a.setAttribute('aria-current','page')
      else a.removeAttribute('aria-current')
    }
    if(page==='help')renderHelpPage(state)
    else if(page==='log')await renderLogPage(state)
    else if(page==='settings'||(!state.batch&&state.privateRepo))settings()
    else if(needsWelcome&&(!page||page==='home'||page==='threads'))renderWelcome(state,{onReady:()=>render(true)})
    else if(page==='group'&&group)dashboard(state,group)
    else if(page==='followup'&&saved)followUpCase(saved,render,state,{followPicker,nextFollowUpHref,evidence})
    else if(page==='thread-followup'&&row?.decision)threadFollowUp(row)
    else if(page==='saved'&&saved)savedCase(saved,render,state)
    else if(page==='threads')inbox(true)
    else if(page==='history')history()
    else if(page==='follow')follow()
    else if(page==='decision'&&archived)decision(archived)
    else if(page==='case'&&row){
      if(part==='pr')await review(row,Number(value),refresh)
      else issue(row)
    }else if(['case','decision','group','saved','followup','thread-followup'].includes(page)){
      const decodedKey=key?decodeURIComponent(key).toLowerCase():''
      const movedGroup=page==='case'&&decodedKey?state.groups.find(g=>g.items.some(i=>i.key.toLowerCase()===decodedKey)):null
      if(movedGroup){
        heading('Moved into a shared case')
        el(main,'p','This thread is now grouped under “'+movedGroup.question+'”.','note')
        const acts=el(main,'div',null,'action-buttons')
        link(acts,'Open shared case →','#group/'+movedGroup.id,'primary')
        link(acts,'Back to Inbox','#threads','plain')
      }else{
        heading('This view has changed')
        link(main,'Check the decision history','#history')
      }
    }else inbox()
  }catch(e){
    if(n!==turn())return
    visibleSection=undefined
    if(e?.authRequired){
      authReady=false
      renderPortalSignIn(e.message)
      return
    }
    loading(false)
    main.replaceChildren()
    heading('Couldn’t load this page')
    const why=e.name==='TimeoutError'?'The desk took too long to respond.':e.message
    el(main,'p',why,'guard')
    button(main,'Reconnect',()=>render())
  }
  if(n===turn()){main.focus();window.scrollTo(0,0)}
}
window.onhashchange=()=>{if(hasRunningJobs())refreshJobs();render()}
window.addEventListener('clawback:repo-switched',ev=>{
  const target=ev.detail?.href||'#home'
  if(location.hash===target)render(true)
  else location.hash=target
})
initJobsBar({
  onJobCompleted:job=>{
    if(job.kind==='suggest')return
    if(['advise','verify','evaluate'].includes(job.kind)){
      const m=String(job.href||'').match(/^#group\/([^/]+)$/)
      if(m){
        if(job.kind==='evaluate'&&Number.isInteger(job.selectChoice))selectGroupChoice(m[1],job.selectChoice)
        clearGroupEdit(m[1])
      }
    }
    const activeRepo=(state?.activeRepo||state?.settings?.connectedRepo?.repo||'').toLowerCase()
    if(job.repo&&activeRepo&&job.repo.toLowerCase()!==activeRepo)return
    if(document.querySelector('.inbox-drawer:not([hidden]) .cluster-card'))return
    const focused=document.activeElement?.tagName
    if(focused==='TEXTAREA'||focused==='INPUT')return
    if((job.kind==='expand'||job.kind==='add-thread')&&job.href&&job.href.startsWith('#group/')){
      const curHash=location.hash||'#home'
      const onSeedCase=job.sourceKey&&curHash.toLowerCase()==='#case/'+encodeURIComponent(job.sourceKey).toLowerCase()
      const onTargetGroup=curHash.toLowerCase()===job.href.toLowerCase()
      const onInbox=curHash==='#home'||curHash==='#threads'||curHash===''
      if(onSeedCase||onTargetGroup||(job.kind==='expand'&&onInbox)){
        notice.textContent=job.summary||'Opened updated shared case.'
        if(onTargetGroup)render(true)
        else location.hash=job.href
        return
      }
    }
    if(job.kind==='intake'||job.kind==='load-next'){
      refreshJobs()
    }
    render(true)
  },
  onNavigateJob:async job=>{
    if(job.kind==='evaluate'&&Number.isInteger(job.selectChoice)){
      const m=String(job.href||'').match(/^#group\/([^/]+)$/)
      if(m){
        selectGroupChoice(m[1],job.selectChoice)
        clearGroupEdit(m[1])
      }
    }
    const activeRepo=(state?.activeRepo||state?.settings?.connectedRepo?.repo||'').toLowerCase()
    if(job.repo&&activeRepo&&job.repo.toLowerCase()!==activeRepo&&!state?.pinned){
      try{await request('/repos/switch',{repo:job.repo})}catch{}
    }
    const target=job.href||'#home'
    if(location.hash===target)render(true)
    else location.hash=target
  }
})
render()
