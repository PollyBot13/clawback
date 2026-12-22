// First-run Welcome & Quick-Start screen (shown on #home before any repository is scanned).
// Keeps orientation, live readiness checks, and 1-click Connect & Scan cleanly above the fold.
import {buildSimpleWorkflowSvg} from './help.js'
import {button,details,el,field,link,main,notice,request,turn} from './view.js'

const DEMO_REPO='openclaw/openclaw'

function renderReadinessRow(parent,{label,tone,text,hint}){
  const item=el(parent,'div',null,'readiness-item readiness-'+tone)
  const head=el(item,'div',null,'readiness-head')
  el(head,'span','','readiness-dot')
  el(head,'strong',label)
  el(head,'span',text,'readiness-val')
  if(hint)el(item,'p',hint,'readiness-hint')
  return item
}

export function renderWelcome(state,{onReady}={}){
  document.title='Clawback · Get started'
  const grid=el(main,'div',null,'grid shared welcome-grid')
  const left=el(grid,'section',null,'panel welcome-orient')
  const right=el(grid,'section',null,'panel welcome-start')

  // Left: Orientation + compact 5-step visual workflow + live readiness checks
  const badgeRow=el(left,'div',null,'welcome-eyebrow-row')
  el(badgeRow,'span',state?.managedByGateway?'Gateway-managed Portal':'Local Decision Desk','pill-earned '+(state?.managedByGateway?'pill-earned-ok':'pill-earned-muted'))
  el(left,'h1','Welcome to Clawback')
  el(left,'p','Work one maintainer decision at a time across overlapping GitHub issues and competing pull requests — safely, with explicit human approval.','lead')

  const svgWrap=el(left,'div',null,'welcome-svg-frame')
  svgWrap.append(buildSimpleWorkflowSvg())

  const readySec=el(left,'div',null,'welcome-readiness')
  const readyHead=el(readySec,'div',null,'welcome-readiness-head')
  el(readyHead,'span','Environment readiness','section-label')
  const readyList=el(readySec,'div',null,'readiness-list')
  const paintReadiness=data=>{
    readyList.replaceChildren()
    if(!data){
      renderReadinessRow(readyList,{label:'Checking setup…',tone:'muted',text:'Verifying GitHub CLI, OpenClaw model, and agent'})
      return
    }
    const ghOk=Boolean(data.gh?.authenticated)
    renderReadinessRow(readyList,{
      label:'GitHub CLI',
      tone:ghOk?'ok':'warn',
      text:ghOk?(data.gh.account?'@'+data.gh.account:'Signed in'):(data.gh?.installed?'Not signed in':'Not installed'),
      hint:ghOk?'':(data.gh?.message||'Run `gh auth login` to connect private or write-capable repositories.')
    })
    const modelOk=Boolean(data.model?.ready)
    renderReadinessRow(readyList,{
      label:'AI model',
      tone:modelOk?'ok':'warn',
      text:modelOk?(data.model.activeLabel||'Ready'):'Not configured',
      hint:modelOk?'':(data.model?.message||'Configure a model provider in OpenClaw (`openclaw configure`) to enable AI advice.')
    })
    const ag=data.agent||{}
    renderReadinessRow(readyList,{
      label:'Review agent',
      tone:ag.clawbackInstalled?'ok':'info',
      text:ag.reviewAgent||'main',
      hint:ag.clawbackInstalled?'Dedicated clawback agent active for review & PR handoff chats.':'Using default agent (install the Clawback Agent Template for a dedicated clawback agent).'
    })
  }
  const loadReadiness=async(refresh=false)=>{
    const n=turn()
    if(refresh)paintReadiness(null)
    try{
      const res=await request('/readiness'+(refresh?'?refresh=1':''))
      if(n!==turn())return
      paintReadiness(res)
    }catch{
      if(n!==turn())return
      readyList.replaceChildren()
      renderReadinessRow(readyList,{label:'Readiness check',tone:'muted',text:'Unavailable right now'})
    }
  }
  button(readyHead,'Recheck',()=>loadReadiness(true),'inline-action')
  paintReadiness(null)
  loadReadiness(false)

  const leftFoot=el(left,'div',null,'welcome-links')
  link(leftFoot,'Try two decisions →','/practice/#home','plain')
  link(leftFoot,'Maintainer Guide →','#help','plain')
  link(leftFoot,'All settings →','#settings','plain')

  // Right: 1-click Connect & scan + 1-click live demo + offline practice
  el(right,'h2','Connect your first repository')
  el(right,'p','Connect any GitHub repo and scan your first batch in one click. Nothing is posted or closed on GitHub without your explicit confirmation.','note')

  const repoLabel=el(right,'label','GitHub repository')
  const repoInput=el(right,'input')
  repoInput.id='welcome-github-repo'
  repoLabel.htmlFor=repoInput.id
  repoInput.value=state?.settings?.connectedRepo?.repo||''
  repoInput.placeholder='owner/repository or https://github.com/owner/repo'
  repoInput.autocomplete='off'

  const safeRow=el(right,'label',null,'welcome-safe-check')
  const safeCheck=el(safeRow,'input')
  safeCheck.type='checkbox'
  safeCheck.checked=true
  const safeBody=el(safeRow,'span',null,'welcome-safe-body')
  el(safeBody,'strong','Start in safe Simulation mode first')
  el(safeBody,'span','Reads GitHub live with zero writes. You can enable Live GitHub writes on write-capable repos anytime in Settings.','note')

  const optsDet=details(right,'Scan options (5 oldest issues & PRs)')
  optsDet.classList.add('welcome-opts')
  const optsGrid=el(optsDet,'div',null,'settings-scan-grid')
  const orderCol=el(optsGrid,'div')
  const sizeCol=el(optsGrid,'div')
  const scopeCol=el(optsGrid,'div')
  const orderSel=field(orderCol,'Sort order','oldest',{oldest:'Oldest first',newest:'Newest first',quiet:'Least recently updated',active:'Recently updated'})
  const sizeInput=field(sizeCol,'Threads per scan',5)
  sizeInput.type='number';sizeInput.min=1;sizeInput.max=10
  const scopeSel=field(scopeCol,'Scan scope','mixed',{issues:'Issues only',mixed:'Issues and PRs'})

  const statusLine=el(right,'p','','connect-status note')
  const primaryRow=el(right,'div',null,'welcome-primary-row')
  const goBtn=button(primaryRow,'Connect & scan 5 threads',()=>connectAndScan(repoInput.value.trim(),{safeFirst:safeCheck.checked}),'primary')

  const syncLabels=()=>{
    const n=Math.max(1,Math.min(10,Number(sizeInput.value)||5))
    const mixed=scopeSel.value==='mixed'
    const ordLabel=orderSel.options[orderSel.selectedIndex]?.textContent?.toLowerCase()||'oldest'
    const sum=optsDet.querySelector('summary')
    if(sum)sum.textContent='Scan options ('+n+' '+ordLabel+' '+(mixed?'issues & PRs':'issues')+')'
    if(!busy)goBtn.textContent='Connect & scan '+n+' '+(mixed?'thread':'issue')+(n===1?'':'s')
  }
  orderSel.onchange=sizeInput.oninput=scopeSel.onchange=syncLabels

  let busy=false
  async function connectAndScan(rawRepo,{safeFirst=true}={}){
    const target=String(rawRepo||'').trim()
    if(!target){
      statusLine.className='connect-status guard'
      statusLine.textContent='Enter a GitHub repository (for example, owner/repo) or try the public demo below.'
      repoInput.focus()
      return
    }
    if(busy)return
    busy=true
    const n=turn()
    const limit=Math.max(1,Math.min(10,Number(sizeInput.value)||5))
    const includePRs=scopeSel.value==='mixed'
    goBtn.disabled=true
    demoBtn.disabled=true
    goBtn.textContent='Connecting…'
    statusLine.className='connect-status note'
    statusLine.textContent='Verifying GitHub access for '+target+'…'
    try{
      const conn=await request('/repo/connect',{repo:target,dryRun:Boolean(safeFirst)})
      if(n!==turn())return
      const repoName=conn?.connected?.repo||target
      repoInput.value=repoName
      goBtn.textContent='Scanning '+limit+' '+(includePRs?'threads':'issues')+'…'
      statusLine.className='connect-status '+(conn?.trainingMode?'connect-readonly':'receipt-ok')
      statusLine.textContent='Connected to '+repoName+(conn?.trainingMode?' (Simulation mode — zero GitHub writes)':'')+'. Scanning '+limit+' open '+(includePRs?'threads':'issues')+'…'
      await request('/scan',{repo:repoName,order:orderSel.value,limit,includePRs,startPage:1})
      if(n!==turn())return
      notice.textContent='Scanned '+repoName+' — ready to review.'
      if(location.hash==='#home'||!location.hash){
        if(onReady)await onReady()
      }else{
        location.hash='home'
      }
    }catch(err){
      if(n!==turn())return
      statusLine.className='connect-status guard'
      statusLine.textContent=err.message||'Could not connect and scan that repository.'
      busy=false
      goBtn.disabled=false
      demoBtn.disabled=false
      syncLabels()
    }
  }

  repoInput.onkeydown=ev=>{
    if(ev.key==='Enter'){
      ev.preventDefault()
      connectAndScan(repoInput.value.trim(),{safeFirst:safeCheck.checked})
    }
  }

  const explore=el(right,'div',null,'welcome-explore')
  el(explore,'span','Or explore immediately','section-label')
  const exploreBtns=el(explore,'div',null,'welcome-explore-grid')
  const demoBtn=button(exploreBtns,'Try '+DEMO_REPO+' (Simulation)',()=>{
    repoInput.value=DEMO_REPO
    safeCheck.checked=true
    connectAndScan(DEMO_REPO,{safeFirst:true})
  },'btn-neutral')
  demoBtn.title='Connects to openclaw/openclaw in read-only Simulation mode (zero GitHub writes) and scans 5 open threads.'
  link(exploreBtns,'Offline practice sandbox (0 credentials)','/practice/#home','btn-neutral welcome-link-btn')
}
