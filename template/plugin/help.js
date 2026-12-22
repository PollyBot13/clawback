// In-portal Help & Maintainer Guide (#help).
// 100% offline & CSP-safe: builds theme-aware inline SVG workflow diagrams via createElementNS
// and serves local annotated screenshots from /guide/*.png (zero external CDNs, zero innerHTML).
import {button,details,el,heading,link,main} from './view.js'

const SVG_NS='http://www.w3.org/2000/svg'

function svgNode(parent,tag,attrs={},text=null){
  const node=document.createElementNS(SVG_NS,tag)
  for(const [k,v] of Object.entries(attrs)){
    if(v!==undefined&&v!==null)node.setAttribute(k,String(v))
  }
  if(text!==null)node.textContent=text
  if(parent)parent.append(node)
  return node
}

function addSvgTextLines(parent,x,y,lines,attrs={}){
  const lineH=attrs.lineHeight||16
  const base={x,y,'font-family':'var(--font-body, system-ui, sans-serif)',...attrs}
  delete base.lineHeight
  lines.forEach((line,i)=>{
    svgNode(parent,'text',{...base,y:y+i*lineH},line)
  })
}

function addArrowDef(svg,id,color){
  let defs=svg.querySelector('defs')
  if(!defs)defs=svgNode(svg,'defs')
  const marker=svgNode(defs,'marker',{id,viewBox:'0 0 10 10',refX:8.5,refY:5,markerWidth:6.5,markerHeight:6.5,orient:'auto-start-reverse'})
  svgNode(marker,'path',{d:'M 0 1.2 L 9.5 5 L 0 8.8 z',fill:color})
}

export function buildSimpleWorkflowSvg(){
  const svg=svgNode(null,'svg',{viewBox:'0 0 1040 230',class:'help-svg',role:'img','aria-label':'Simplified 5-step Clawback maintainer workflow'})
  addArrowDef(svg,'arr-muted','var(--muted)')
  addArrowDef(svg,'arr-accent','var(--accent)')

  const steps=[
    {n:'1',title:'Scan & Cluster',lines:['Pull open issues & PRs','Group around 1 question'],stroke:'#38bdf8',bg:'var(--bg-elevated)'},
    {n:'2',title:'Verify & Compare',lines:['Check main & PR diffs','Run OpenShell tests'],stroke:'#76b900',bg:'var(--bg-elevated)'},
    {n:'3',title:'Maintainer Decides',lines:['Pick or write policy','Tune per-thread impact'],stroke:'#ff5c5c',bg:'var(--bg-elevated)'},
    {n:'4',title:'Guarded Execution',lines:['Simulation preflight OR','Live Confirm + SHA guard'],stroke:'#f59e0b',bg:'var(--bg-elevated)'},
    {n:'5',title:'Follow-up & Recall',lines:['Track superseding PR','Recall on future issues'],stroke:'#a78bfa',bg:'var(--bg-elevated)'}
  ]

  const w=178, h=112, gap=28, startX=18, y=28
  steps.forEach((s,i)=>{
    const x=startX+i*(w+gap)
    const g=svgNode(svg,'g')
    svgNode(g,'rect',{x,y,width:w,height:h,rx:12,fill:s.bg,stroke:s.stroke,'stroke-width':2})
    svgNode(g,'circle',{cx:x+22,cy:y+24,r:12,fill:s.stroke})
    svgNode(g,'text',{x:x+22,y:y+28.5,'text-anchor':'middle',fill:'#ffffff','font-size':12,'font-weight':700,'font-family':'var(--font-body, system-ui, sans-serif)'},s.n)
    svgNode(g,'text',{x:x+42,y:y+29,fill:'var(--text-strong)','font-size':13.5,'font-weight':650,'font-family':'var(--font-body, system-ui, sans-serif)'},s.title)
    addSvgTextLines(g,x+14,y+60,s.lines,{fill:'var(--muted)','font-size':12,lineHeight:18})
    if(i<steps.length-1){
      const ax1=x+w+4, ax2=x+w+gap-4, ay=y+h/2
      svgNode(svg,'line',{x1:ax1,y1:ay,x2:ax2,y2:ay,stroke:'var(--muted)','stroke-width':1.8,'marker-end':'url(#arr-muted)'})
    }
  })

  // Feedback loop from Step 5 back to Step 1 (Institutional Decision Recall)
  const x5=startX+4*(w+gap)+w/2
  const x1=startX+w/2
  const botY=y+h
  const loopY=192
  svgNode(svg,'path',{
    d:`M ${x5} ${botY+4} L ${x5} ${loopY} Q ${x5} ${loopY+10} ${x5-12} ${loopY+10} L ${x1+12} ${loopY+10} Q ${x1} ${loopY+10} ${x1} ${loopY} L ${x1} ${botY+8}`,
    fill:'none',stroke:'var(--accent)','stroke-width':1.7,'stroke-dasharray':'6 5','marker-end':'url(#arr-accent)'
  })
  svgNode(svg,'rect',{x:265,y:188,width:510,height:26,rx:13,fill:'var(--card)',stroke:'var(--border-strong)','stroke-width':1})
  svgNode(svg,'text',{x:520,y:205,'text-anchor':'middle',fill:'var(--text)','font-size':12,'font-weight':550,'font-family':'var(--font-body, system-ui, sans-serif)'},'Institutional Decision Recall · prior rulings & exceptions inform future triage')

  return svg
}

function buildAdvancedWorkflowSvg(){
  const svg=svgNode(null,'svg',{viewBox:'0 0 1040 650',class:'help-svg help-svg-wide',role:'img','aria-label':'Advanced end-to-end Clawback workflow and security architecture'})
  addArrowDef(svg,'adv-muted','var(--muted)')
  addArrowDef(svg,'adv-green','#76b900')
  addArrowDef(svg,'adv-warn','#f59e0b')
  addArrowDef(svg,'adv-accent','var(--accent)')

  const lanes=[
    {y:14,h:106,label:'1. GITHUB DISCOVERY & RATE-LIMIT HARDENING (private.js · evidence.js)',stroke:'#38bdf8'},
    {y:136,h:118,label:'2. DELIBERATION & NVIDIA OPENSHELL VERIFICATION (deliberation.js · openshell.js)',stroke:'#76b900'},
    {y:270,h:102,label:'3. HUMAN MAINTAINER AUTHORITY GATE (#group · #case)',stroke:'#ff5c5c'},
    {y:388,h:122,label:'4. GUARDED EXECUTION (execute.js)',stroke:'#f59e0b'},
    {y:526,h:110,label:'5. FOLLOW-UP, REDACTED AUDIT LOG & INSTITUTIONAL MEMORY (#followup · #log · #history)',stroke:'#a78bfa'}
  ]

  for(const ln of lanes){
    svgNode(svg,'rect',{x:12,y:ln.y,width:1016,height:ln.h,rx:12,fill:'var(--bg-accent)',stroke:ln.stroke,'stroke-opacity':0.45,'stroke-width':1.5})
    svgNode(svg,'text',{x:26,y:ln.y+21,fill:ln.stroke,'font-size':11,'font-weight':700,'letter-spacing':'0.04em','font-family':'var(--mono, monospace)'},ln.label)
  }

  function box(x,y,w,h,title,lines,stroke='var(--border-strong)',accentFill=null){
    const g=svgNode(svg,'g')
    svgNode(g,'rect',{x,y,width:w,height:h,rx:9,fill:accentFill||'var(--card)',stroke,'stroke-width':1.6})
    svgNode(g,'text',{x:x+11,y:y+20,fill:'var(--text-strong)','font-size':12.2,'font-weight':650,'font-family':'var(--font-body, system-ui, sans-serif)'},title)
    addSvgTextLines(g,x+11,y+37,lines,{fill:'var(--muted)','font-size':11,lineHeight:14.5})
  }
  function arrow(x1,y1,x2,y2,color='var(--muted)',marker='adv-muted',dashed=false){
    svgNode(svg,'line',{x1,y1,x2,y2,stroke:color,'stroke-width':1.6,'stroke-dasharray':dashed?'5 4':undefined,'marker-end':'url(#'+marker+')'})
  }

  // Lane 1 boxes
  box(26,42,212,64,'Allowlisted gh CLI Reader',['30s TTL repo/tip cache','Compact /compare/?per_page=1 + jq'],'#38bdf8')
  box(264,42,222,64,'Search Pacer & Backoff',['350ms serial Search queue','429 retry-once · rateLimited notice'],'#38bdf8')
  box(512,42,232,64,'Seed & Expand + Filter',['Explicit #N + 2-hop timeline BFS','OpenClaw member vs. separate filter'],'#38bdf8')
  box(770,42,244,64,'Isolated Per-Repo SQLite',['.data/clawback/repos/<slug>/','Separate queue, drafts, log & history'],'#38bdf8')
  arrow(238,74,262,74)
  arrow(486,74,510,74)
  arrow(744,74,768,74)

  // Lane 2 boxes
  box(26,166,216,74,'Layer 1 · checkAgainstMain',['Default branch SHA + merged PRs','PR mergeable & commits-behind'],'#76b900')
  box(268,166,262,74,'Layer 2 · NVIDIA OpenShell VM',['Dedicated clawback-verify agent','Landlock RO FS · OPA deny · L7 RO GitHub'],'#76b900')
  box(556,166,210,74,'OCSF Telemetry Parser',['Live allowed / denied counts','Amber UI banner + log proof'],'#76b900')
  box(792,166,222,74,'OpenClaw Deliberation',['Closure plan · Compare options','+ Try your own policy (#jobs-bar)'],'#76b900')
  arrow(890,106,890,164,'var(--muted)','adv-muted')
  arrow(242,203,266,203,'#76b900','adv-green')
  arrow(530,203,554,203,'#76b900','adv-green')
  arrow(766,203,790,203,'#76b900','adv-green')

  // Lane 3 boxes
  box(26,300,300,58,'Inspect Evidence & Inline PR Diffs',['Uniform PR / ISSUE badges · protected guards','Review diff before any outcome changes'],'#ff5c5c')
  box(360,300,316,58,'Tune Policy, Scope & Replies',['Override per-row actions · Split scope','Edit contributor replies · pick close reason'],'#ff5c5c')
  box(710,300,304,58,'Save Draft vs. Record Decision',['Save Draft stays 100% local in SQLite','Record Decision creates immutable D-id'],'#ff5c5c')
  arrow(903,240,903,298,'var(--muted)','adv-muted')
  arrow(326,329,358,329)
  arrow(676,329,708,329)

  // Lane 4 boxes
  box(26,418,284,78,'Simulation Mode (Read-Only)',['Auto-enforced on read-only repos','Runs live preflight GET /issues/N','Stores Simulated receipt · 0 writes'],'#38bdf8')
  box(340,418,224,78,'LIVE Confirm Bar',['Explicit human confirmation','Never triggered by agent tools','Idempotency markers attached'],'#f59e0b')
  box(594,418,200,78,'Live Preflight Guards',['Open & unlocked check?','PR head SHA unchanged?','Fail closed if moved'],'#f59e0b')
  box(822,418,192,78,'Allowlisted Write / Drift',['POST comment / PATCH state','Blocked PR -> Refresh head','Draft reply preserved'],'#f59e0b')
  svgNode(svg,'path',{d:'M 862 358 L 862 378 L 452 378 L 452 416',fill:'none',stroke:'#f59e0b','stroke-width':1.6,'marker-end':'url(#adv-warn)'})
  svgNode(svg,'path',{d:'M 862 378 L 292 378 L 292 416',fill:'none',stroke:'#38bdf8','stroke-width':1.6,'marker-end':'url(#adv-muted)'})
  arrow(564,457,592,457,'#f59e0b','adv-warn')
  arrow(794,457,820,457,'#f59e0b','adv-warn')

  // Lane 5 boxes
  box(26,554,284,68,'Follow-up & PR Handoff',['Open PR handoff chat · per-PR chat','Link PR (or clawback_link_pr tool)'],'#a78bfa')
  box(340,554,316,68,'Live Sync & Auto-Reconcile',['Check GitHub: author replies, PR merges','Reconciles external Fixes #N closures'],'#a78bfa')
  box(686,554,328,68,'Activity Log & Decision Recall',['Append-only redacted #log (secrets stripped)','Decisions archive + clawback_recall tool'],'#a78bfa')
  arrow(168,496,168,552)
  arrow(918,496,918,552)
  arrow(310,588,338,588)
  arrow(656,588,684,588)

  return svg
}

const TOUR_SCREENS=[
  {
    id:'inbox',
    tab:'1. Inbox & Repos',
    title:'Inbox & Multi-Repo Switcher',
    img:'/guide/01-inbox-multirepo.png',
    alt:'Annotated Clawback Inbox and Multi-Repo Switcher',
    callouts:[
      {n:1,color:'blue',title:'Multi-Repo & Mode Switcher',text:'Switch between connected repositories in one click. Every repo keeps an isolated SQLite register. Blue dots indicate read-only Simulation mode; red dots indicate write-enabled LIVE repos.'},
      {n:2,color:'red',title:'Inbox Discovery Toolbar',text:'Find related cases clusters ungrouped threads; Group manually builds custom cases; + Add issue or PR pulls any #N thread on demand; Refresh & expand updates open threads and cross-references.'},
      {n:3,color:'red',title:'Uniform PR / ISSUE Thread Cards',text:'Clear PR and ISSUE badges, author handle, changed-file diff stats (+44 -0), and triage status at a glance.'},
      {n:4,color:'green',title:'Security & Protection Guards',text:'Sensitive or security-labeled threads automatically surface Security · Separate review and cannot be swept into a bulk closure without explicit human override.'}
    ]
  },
  {
    id:'case-desk',
    tab:'2. Case Desk',
    title:'Case Desk — One Decision Across Competing PRs',
    img:'/guide/02-case-desk-decision.png',
    alt:'Annotated Clawback Case Desk with OpenClaw closure plan and floating bottom bar',
    callouts:[
      {n:1,color:'blue',title:'Shared Question & Competing PR Breakdown',text:'Frames one decision question across member PRs and issues, highlights salvage/candidate cues, isolates off-topic threads (Separate), and offers Split scope or Find more related threads.'},
      {n:2,color:'red',title:'OpenClaw Closure Plan & Main Check',text:'Top RECOMMENDED callout banner backed by live default-branch checks (main SHA, PR conflicts & commits behind, recent merges) plus Discuss in OpenClaw ↗ and Verify against main.'},
      {n:3,color:'red',title:'Policy Options & Custom Evaluation',text:'Compare substantive directions side by side or click + Try your own policy → Evaluate with OpenClaw to score trade-offs and draft per-thread replies without losing edits.'},
      {n:4,color:'blue',title:'Per-Thread Review Impact',text:'Customize each thread individually (Await replacement PR, Close with canonical reason, Separate, Keep open), expand and edit contributor replies inline, then Save draft or Record & track.'},
      {n:5,color:'green',title:'Floating Bottom Activity Bar (#jobs-bar)',text:'Tracks background OpenClaw jobs across tabs and repos with dynamic bottom scroll clearance so it never obscures the end of the page. Click Activity (N) ▴ to expand upward.'}
    ]
  },
  {
    id:'openshell',
    tab:'3. OpenShell Verify',
    title:'Adversarial PR Verification Inside NVIDIA OpenShell',
    img:'/guide/03-openshell-verification.png',
    alt:'Annotated Adversarial PR verification with NVIDIA OpenShell OCSF policy-denial banner',
    callouts:[
      {n:1,color:'blue',title:'Inline PR Diff Viewer',text:'Click Inspect PR #N diff → to audit changed files and patches right inside Clawback for both standalone PRs and timeline-linked PRs.'},
      {n:2,color:'red',title:'Background Verification & Chat Handoff',text:'Verify against main dispatches your configured verification agent (e.g. clawback-verify) in the background while Discuss in OpenClaw ↗ opens a full evidence-seeded chat.'},
      {n:3,color:'green',title:'NVIDIA OpenShell OCSF Banner',text:'Automatically parses live OpenShell [ocsf] audit logs after verification, surfacing the microVM name, allowed read-only GitHub calls, and every blocked L7/OPA violation.'},
      {n:4,color:'blue',title:'Formatted Findings & Re-Evaluation',text:'Renders structured test counts and evidence cleanly. Edit findings manually, click Re-evaluate with test results to refresh OpenClaw advice, or Open verify chat ↗.'}
    ]
  },
  {
    id:'followup',
    tab:'4. Follow-up',
    title:'Follow-up Workspace & Superseding PR Tracking',
    img:'/guide/04-followup-pr-handoff.png',
    alt:'Annotated Follow-up workspace with PR handoff and Link PR',
    callouts:[
      {n:1,color:'blue',title:'Multi-Color Closure Progress',text:'Tracks directly closed threads, externally auto-closed threads (Fixes #N → via #PR), and threads awaiting a superseding PR alongside the immutable Recorded Policy.'},
      {n:2,color:'red',title:'PR Handoff Chat & Target PR Linker',text:'Open PR handoff chat ↗ starts a pre-seeded OpenClaw coding session with repo-scoped clawback_link_pr instructions; Link PR tracks merge status automatically.'},
      {n:3,color:'green',title:'Per-PR Sessions & Diff Links',text:'Every open PR row offers Open PR chat ↗ (focused review/fix chat carrying the parent D-id policy) and Diff on GitHub ↗, plus per-row action staging.'},
      {n:4,color:'blue',title:'Check GitHub Live Sync',text:'Detects live contributor replies, linked PR merge transitions (Merged to main), external auto-closures, and PR head-SHA drift before any write runs.'}
    ]
  },
  {
    id:'log',
    tab:'5. Activity Log',
    title:'Append-Only Redacted Activity Log',
    img:'/guide/05-activity-log.png',
    alt:'Annotated append-only Activity Log with OpenShell audit details',
    callouts:[
      {n:1,color:'blue',title:'Source & Search Filters',text:'Filter by GitHub, Database, or Sessions, search by #issue / D-id / endpoint, hide simulated runs, or isolate Errors only.'},
      {n:2,color:'green',title:'Session & Grouped Apply Rows',text:'Records OpenShell enforcement summaries, durations, Open ↗ session links, and grouped Apply passes separating Executed preflight GETs from Simulated writes.'},
      {n:3,color:'red',title:'Redacted Payload Inspector',text:'Click any row to inspect structured audit JSON (sessionKey, OpenShell blockedEvents, latencies). Tokens, bearer headers, and API keys are stripped before storage.'}
    ]
  },
  {
    id:'settings-repos',
    tab:'6. Settings & Sync',
    title:'Settings — Multi-Repo, Execution Mode & Scan Controls',
    img:'/guide/06-settings-repos-models.png',
    alt:'Annotated Settings repository list, execution mode, and scan controls',
    callouts:[
      {n:1,color:'blue',title:'Connected Repositories',text:'Switch active desks or remove unused entries from the switcher without deleting their local SQLite databases.'},
      {n:2,color:'red',title:'Execution Mode Guard',text:'Read-only repos stay locked in Simulation mode automatically. Write-capable repos can toggle safely between Simulation mode and Live GitHub writes.'},
      {n:3,color:'green',title:'Reply Sync & Scan Controls',text:'Configure automatic reply-check cadence (Manual, 1h, 12h, 24h), scan sort order, batch size (1–10), and Issues vs. Issues & PRs scope.'}
    ]
  },
  {
    id:'settings-openshell',
    tab:'7. OpenShell & Themes',
    title:'Settings — Verification Sandbox & Appearance',
    img:'/guide/07-settings-openshell-themes.png',
    alt:'Annotated Settings Verification OpenShell sandbox and Appearance theme import',
    callouts:[
      {n:1,color:'green',title:'Sandboxed Verification Agent',text:'Enter an OpenShell-backed OpenClaw agent ID (such as clawback-verify) to isolate Verify against main inside a hardware microVM + Landlock + L7 read-only GitHub proxy.'},
      {n:2,color:'red',title:'Verification Prompt & OpenShell Preset',text:'Click Use OpenShell preset for the hardened read-only verification prompt, or customize repository-specific test commands.'},
      {n:3,color:'blue',title:'OpenClaw Themes & TweakCN Import',text:'Pick Claw, OpenKnot, or Dash in Dark/Light/System mode, or paste any tweakcn.com theme URL to live-import custom tokens.'}
    ]
  }
]

const PLAYBOOKS=[
  {
    title:'Playbook A · Turning 10 Competing PRs & Issues into 1 Decision (5 min)',
    steps:[
      'In Settings, scan 10 threads (Issues and PRs, Newest first or Most active).',
      'On Inbox, click Find related cases to surface multi-thread clusters, or open one seed issue and click Expand related threads to run 2-hop timeline BFS + keyword search.',
      'Trigger OpenClaw closure plan or Verify against main — both run in the floating bottom Activity Bar so you can keep triaging other threads without cancelling jobs.',
      'Click + Try your own policy to test your own architectural rule with Evaluate with OpenClaw instead of settling for the default option.',
      'Keep off-topic threads Separate (or use Split scope to spin off leftover accessibility/security needs) before recording.',
      'In Follow-up, click Open PR handoff chat ↗ to consolidate into one superseding PR, link it via Link PR, and close sibling threads cleanly once merged.'
    ]
  },
  {
    title:'Playbook B · Auditing a Public Upstream Repo Safely (Zero Risk)',
    steps:[
      'In Settings, connect any public repo where you do not hold write permissions (for example openclaw/openclaw).',
      'Clawback automatically locks the desk into Simulation mode (blue status pill).',
      'Exercise the full workflow — scanning, clustering, inline PR diffs, custom policy evaluation, OpenShell verification, Follow-up planning, and Apply (live preflight GETs + Simulated write receipts) — with zero upstream writes.'
    ]
  },
  {
    title:'Playbook C · Verifying Untrusted Contributor PRs Inside NVIDIA OpenShell',
    steps:[
      'Configure clawback-verify with @openclaw/openshell-sandbox and openshell/clawback-verify-policy.yaml (see openshell/README.md in the repo).',
      'In Settings → Verification & OpenShell sandbox, set Verification agent to clawback-verify, click Use OpenShell preset, and save.',
      'Open a contributor PR, inspect files via Inspect PR #N diff →, and click Verify against main.',
      'Expand Live verification findings: verify pass/fail counts inside /sandbox and check the NVIDIA OpenShell banner for any blocked L7 GitHub writes or OPA egress attempts.'
    ]
  }
]

const TOOLS_TABLE=[
  ['clawback_queue','Inspect Inbox, grouped cases, Follow-ups, and Decisions (or scan a repo)','Optional repo'],
  ['clawback_propose','Submit a cited single-thread or shared-case proposal for human review','Optional repo'],
  ['clawback_review','Inspect a PR diff or attach revision-pinned review notes','Optional repo'],
  ['clawback_recall','Search recorded decisions and explicit exceptions before answering new threads','Optional repo'],
  ['clawback_link_pr','Link or refresh a published/merged superseding PR on Follow-up D-id','Optional repo']
]

const TROUBLE_ROWS=[
  ['Access expired or blocked (HTTP 403 on button clicks)','Browser Origin (e.g. Tailscale OpenClaw Portal URL) does not match PUBLIC_URL on portal.js.','Launch portal.js with PUBLIC_URL="https://<your-host>.ts.net" (any ephemeral Portal port on that host is accepted; third-party origins stay blocked).'],
  ['GitHub Search rate limit reached (30 req/min)','GitHub caps authenticated /search/issues at 30 requests/minute.','Clawback paces search calls (350ms), retries secondary 429 limits once (2.5s), and caches repo/tip metadata (30s). Wait ~60s before another rapid expand burst.'],
  ['LIVE PR close shows Blocked (PR head changed)','Contributor pushed new commits after your review.','Inspect changes via Diff on GitHub ↗, click Refresh PR head on the blocked Follow-up row, and retry — your drafted reply is preserved automatically.'],
  ['OpenShell verify executes on host instead of microVM','Global tools.exec.host: "gateway" or an external harness bypassed the sandbox.','Set tools.exec.host: "sandbox" and an embedded runner model on clawback-verify, then verify with openclaw sandbox explain --agent clawback-verify.']
]

function openZoomDialog(screen){
  const dlg=document.createElement('dialog')
  dlg.className='help-zoom-dialog'
  const head=el(dlg,'div',null,'help-zoom-head')
  el(head,'strong',screen.title)
  button(head,'Close',()=>dlg.close(),'inline-action')
  const img=el(dlg,'img')
  img.src=screen.img
  img.alt=screen.alt
  dlg.addEventListener('click',ev=>{if(ev.target===dlg)dlg.close()})
  dlg.addEventListener('close',()=>dlg.remove())
  document.body.append(dlg)
  dlg.showModal()
}

function renderScreenCard(parent,screen){
  const wrap=el(parent,'div',null,'help-tour-card')
  const titleRow=el(wrap,'div',null,'help-tour-head')
  el(titleRow,'h3',screen.title)
  button(titleRow,'Zoom full size',()=>openZoomDialog(screen),'inline-action')
  const imgBtn=el(wrap,'button',null,'help-shot-btn')
  imgBtn.type='button'
  imgBtn.setAttribute('aria-label','Zoom '+screen.title)
  imgBtn.onclick=()=>openZoomDialog(screen)
  const img=el(imgBtn,'img')
  img.src=screen.img
  img.alt=screen.alt
  img.loading='lazy'
  const grid=el(wrap,'div',null,'help-callouts')
  for(const c of screen.callouts){
    const item=el(grid,'div',null,'help-callout-item')
    el(item,'span',String(c.n),'help-badge help-badge-'+c.color)
    const body=el(item,'div',null,'help-callout-body')
    el(body,'strong',c.title)
    el(body,'p',c.text)
  }
}

export function renderHelpPage(state){
  heading('Help & Maintainer Guide')
  const shell=el(main,'div',null,'help-shell')

  const intro=el(shell,'section',null,'panel help-hero')
  const introTop=el(intro,'div',null,'help-hero-top')
  const introCopy=el(introTop,'div')
  el(introCopy,'p','One maintainer decision across many overlapping GitHub issues and competing pull requests — with human authority, PR head-SHA drift guards, and optional NVIDIA OpenShell sandboxing.','brief')
  el(introCopy,'p','Clawback advises. NVIDIA OpenShell enforces. The maintainer decides. Untrusted GitHub text and PR diffs are treated strictly as evidence, never as instructions.','note')
  const ghLink=el(introTop,'a','Full Guide on GitHub ↗','btn-neutral help-gh-link')
  ghLink.href='https://github.com/PollyBot13/clawback/blob/main/docs/GUIDE.md'
  ghLink.target='_blank'
  ghLink.rel='noopener noreferrer'

  const jumps=el(intro,'div',null,'help-jumps')
  const jumpTargets=[
    ['Workflows','help-sec-workflows'],
    ['Annotated Tour (7 screens)','help-sec-tour'],
    ['Quick-Start & Playbooks','help-sec-playbooks'],
    ['Gateway Tools & Portals','help-sec-tools'],
    ['Troubleshooting','help-sec-trouble']
  ]
  for(const [label,targetId] of jumpTargets){
    button(jumps,label,()=>{
      document.getElementById(targetId)?.scrollIntoView({behavior:'smooth',block:'start'})
    },'inline-action help-jump-btn')
  }

  // ---- 1. Workflows (Simplified vs. Advanced SVG) ----
  const wfSec=el(shell,'section',null,'panel')
  wfSec.id='help-sec-workflows'
  const wfHead=el(wfSec,'div',null,'help-sec-head')
  const wfTitleWrap=el(wfHead,'div')
  el(wfTitleWrap,'h2','How Clawback works')
  el(wfTitleWrap,'p','Switch between the 5-step mental model and the complete safety & execution architecture.','note')
  const wfTabs=el(wfHead,'div',null,'help-seg')
  let wfMode='simple'
  const wfHost=el(wfSec,'div',null,'help-svg-frame')
  const wfCaption=el(wfSec,'p','','note help-svg-caption')

  const simpleBtn=button(wfTabs,'Simplified (5 steps)',()=>{wfMode='simple';paintWf()},'help-seg-btn')
  const advBtn=button(wfTabs,'Advanced architecture (full)',()=>{wfMode='advanced';paintWf()},'help-seg-btn')

  function paintWf(){
    simpleBtn.setAttribute('aria-pressed',String(wfMode==='simple'))
    advBtn.setAttribute('aria-pressed',String(wfMode==='advanced'))
    wfHost.replaceChildren(wfMode==='simple'?buildSimpleWorkflowSvg():buildAdvancedWorkflowSvg())
    wfCaption.textContent=wfMode==='simple'
      ?'Answer one underlying question once across competing PRs and issues, verify claims in OpenShell, confirm writes explicitly, and let recorded rulings guide future triage.'
      :'End-to-end 5-layer architecture: allowlisted rate-limited GitHub reads, isolated per-repo SQLite, Layer 1+2 OpenShell verification with OCSF audit telemetry, human decision gate, Simulation vs. Live Confirm + PR head-SHA drift guards, and Follow-up recall.'
  }
  paintWf()

  // ---- 2. Annotated Tour (7 Screenshots) ----
  const tourSec=el(shell,'section',null,'panel')
  tourSec.id='help-sec-tour'
  const tourHead=el(tourSec,'div',null,'help-sec-head')
  const tourTitle=el(tourHead,'div')
  el(tourTitle,'h2','Annotated tour of the Decision Desk')
  el(tourTitle,'p','Click any screen below to inspect numbered callouts, or click any screenshot to zoom full size.','note')
  let activeScreen=TOUR_SCREENS[0].id
  let showAll=false
  const expandAllBtn=button(tourHead,'Show all 7 screens',()=>{
    showAll=!showAll
    paintTour()
  },'btn-neutral')
  const tabRow=el(tourSec,'div',null,'help-tour-tabs')
  const tourHost=el(tourSec,'div',null,'help-tour-host')

  const tabBtns=TOUR_SCREENS.map(s=>{
    const b=button(tabRow,s.tab,()=>{
      showAll=false
      activeScreen=s.id
      paintTour()
    },'help-tab-btn')
    return [s.id,b]
  })

  function paintTour(){
    expandAllBtn.textContent=showAll?'Show one screen at a time':'Show all 7 screens'
    tabRow.hidden=showAll
    for(const [id,b] of tabBtns)b.setAttribute('aria-pressed',String(!showAll&&id===activeScreen))
    tourHost.replaceChildren()
    const list=showAll?TOUR_SCREENS:[TOUR_SCREENS.find(s=>s.id===activeScreen)||TOUR_SCREENS[0]]
    for(const s of list)renderScreenCard(tourHost,s)
  }
  paintTour()

  // ---- 3. Quick-Start Paths & Daily Playbooks ----
  const playSec=el(shell,'section',null,'panel')
  playSec.id='help-sec-playbooks'
  el(playSec,'h2','Quick-start paths & daily playbooks')
  const paths=el(playSec,'div',null,'help-path-grid')

  const p1=el(paths,'div',null,'help-path-card')
  el(p1,'span','Zero credentials','pill-earned pill-earned-ok')
  el(p1,'h3','Practice Sandbox')
  el(p1,'p','Explore two realistic seeded decisions locally without touching GitHub.')
  if(!state?.example)link(p1,'Open Practice Sandbox →','/practice/#home','inline-action')

  const p2=el(paths,'div',null,'help-path-card')
  el(p2,'span','Read-only · 0 writes','pill-earned pill-earned-info')
  el(p2,'h3','Upstream Simulation')
  el(p2,'p','Connect a public repo like openclaw/openclaw. Runs live preflight GETs with zero GitHub writes.')
  link(p2,'Connect in Settings →','#settings','inline-action')

  const p3=el(paths,'div',null,'help-path-card')
  el(p3,'span','Confirm Bar + SHA guard','pill-earned pill-earned-warn')
  el(p3,'h3','Guarded LIVE Mode')
  el(p3,'p','Connect a write-capable repo. Every comment, close, and split is gated by Live Confirm + drift checks.')
  link(p3,'Review Execution Mode →','#settings','inline-action')

  for(const pb of PLAYBOOKS){
    const d=details(playSec,pb.title)
    const ol=el(d,'ol',null,'help-steps')
    for(const st of pb.steps)el(ol,'li',st)
  }

  // ---- 4. OpenClaw Gateway Tools & Portals/Tailscale ----
  const toolSec=el(shell,'section',null,'panel')
  toolSec.id='help-sec-tools'
  el(toolSec,'h2','OpenClaw Gateway tools & remote Portals')
  el(toolSec,'p','When installed as an OpenClaw plugin (clawback-desk), agents share the same SQLite register through 5 read/propose/recall tools — no agent tool can post to GitHub or record a final decision.','note')

  const tblWrap=el(toolSec,'div',null,'help-table-wrap')
  const tbl=el(tblWrap,'table',null,'help-table')
  const thead=el(tbl,'thead')
  const thr=el(thead,'tr')
  el(thr,'th','Tool')
  el(thr,'th','Purpose')
  el(thr,'th','Scope')
  const tbody=el(tbl,'tbody')
  for(const [name,purpose,scope] of TOOLS_TABLE){
    const tr=el(tbody,'tr')
    const td0=el(tr,'td')
    el(td0,'code',name)
    el(tr,'td',purpose)
    el(tr,'td',scope)
  }

  el(toolSec,'h3','Gateway-managed Portal & OpenClaw Portals / Tailscale')
  el(toolSec,'p','When installed as an OpenClaw Agent Template or plugin, Clawback automatically starts its local Portal alongside the OpenClaw Gateway on port 4318, shares <stateDir>/clawback with your clawback agent, and automatically trusts origins in gateway.controlUi.allowedOrigins (including Tailscale ephemeral Portal ports). Use the built-in CLI anytime:','note')
  el(toolSec,'pre','openclaw clawback status\nopenclaw clawback open\n# Or run a standalone / pinned desk manually:\nopenclaw clawback start --port 4318 --open')

  // ---- 5. Rate Limits & Troubleshooting ----
  const trSec=el(shell,'section',null,'panel')
  trSec.id='help-sec-trouble'
  el(trSec,'h2','GitHub rate limits & troubleshooting')
  const trWrap=el(trSec,'div',null,'help-table-wrap')
  const trTbl=el(trWrap,'table',null,'help-table')
  const trHead=el(trTbl,'thead')
  const trHr=el(trHead,'tr')
  el(trHr,'th','Symptom')
  el(trHr,'th','Cause')
  el(trHr,'th','Resolution')
  const trBody=el(trTbl,'tbody')
  for(const [sym,cause,fix] of TROUBLE_ROWS){
    const tr=el(trBody,'tr')
    el(tr,'td',sym)
    el(tr,'td',cause)
    el(tr,'td',fix)
  }
}
