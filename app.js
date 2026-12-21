import {allowed,draft} from './choices.js'
const desk=document.querySelector('#desk'),nav=document.querySelector('#nav'),notice=document.querySelector('#notice')
const get=(key,initial)=>JSON.parse(localStorage.getItem('claw:'+key)??'null')??initial
function put(key,value){
  try{localStorage.setItem('claw:'+key,JSON.stringify(value));return true}
  catch{notice.textContent='Browser storage full or disabled. Changes are not backed up.';return false}
}
let prefs=get('settings',{}),state,page,task,epoch=0
const go=name=>location.hash=name
let dismiss
function msg(text){
  clearTimeout(dismiss)
  notice.textContent=text
  if(text.startsWith('Saved')||text.startsWith('Assessment ready'))dismiss=setTimeout(()=>notice.textContent='',4000)
}
async function request(path,data,signal){
  const res=await fetch(path,data?{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify(data),signal}:{})
  if(!res.ok) throw Error(await res.text()||'Request failed. Reload to check the register.')
  return res.json()
}
function el(parent,tag,text,cls){
  const node=document.createElement(tag)
  if(text!=null) node.textContent=text
  if(cls) node.className=cls
  parent.append(node)
  return node
}
function button(parent,label,click,cls){
  const b=el(parent,'button',label,cls)
  b.onclick=click
  return b
}
function field(parent,label,obj,key){
  const wrap=el(parent,'label',label)
  const t=el(wrap,'textarea')
  t.value=obj[key]
  t.rows=Math.min(6,Math.ceil(t.value.length/50)+1)
  t.maxLength=3000
  t.oninput=()=>obj[key]=t.value
}
async function load(){
  const n=++epoch
  task?.abort()
  task=null
  prefs=get('settings',{})
  page=location.hash.slice(1)|| (prefs.started?'sandbox':'welcome')
  if(!location.hash&&page==='welcome')history.replaceState(null,'','#welcome')
  msg('')
  try{
    const next=await request('/state?'+new URLSearchParams({round:prefs.round||0,...(prefs.repo?{repo:prefs.repo}:{})}))
    if(n!==epoch)return
    state=next
    render()
    window.scrollTo(0,0)
    desk.focus({preventScroll:true})
  }catch(e){
    if(n!==epoch)return
    desk.replaceChildren()
    el(desk,'h1','Desk unavailable')
    el(desk,'p','Check that Clawback is running. If you just confirmed, check Decisions before retrying.')
    button(desk,'Reconnect',load)
    el(desk,'code',e.message)
  }
}
function settings(){
  const box=el(desk,'section',null,'panel narrow')
  el(box,'h1','Settings')
  el(box,'p','Applies in this browser. Cancel leaves your current setup unchanged.')
  const select=(title,values,current)=>{
    const l=el(box,'label',title),s=el(l,'select')
    for(const [key,name] of values)el(s,'option',name).value=key
    s.value=current
    return s
  }
  const language=select('Explanation level',[['plain','Plain language'],['technical','Technical detail']],prefs.language||'plain')
  const example=el(box,'p')
  language.onchange=()=>example.textContent=language.value==='technical'?'Shows revision IDs, timestamps, model details and receipt attempts.':'Shows what will change, what stays open and what needs attention.'
  language.onchange()
  el(box,'h3','Sandbox assistance')
  el(box,'p','Manual review needs no model. OpenClaw can assess the fictional case on demand using Ollama on this Mac. No hosted provider is offered.')
  const model=select('Inference',[['','Manual review']], '')
  const status=el(box,'p','Looking for local models…')
  model.disabled=true
  request('/models').then(names=>{
    for(const name of names)el(model,'option','OpenClaw · '+name).value=name
    if(prefs.model&&!names.includes(prefs.model))el(model,'option','Unavailable · '+prefs.model).value=prefs.model
    model.value=prefs.model||''
    status.textContent=names.length?'Choose a chat model. Availability does not guarantee a valid answer.':'No models found. Start Ollama with a chat model installed, then reopen Settings.'
    model.disabled=false
  }).catch(()=>status.textContent='Model check failed. Reopen Settings to retry.')
  el(box,'h3','Public GitHub repository')
  el(box,'p','Optional · Up to 10 oldest open issues and pull requests. Titles only. No sign-in, comments or changes. Previous drafts stay on this device.')
  const l=el(box,'label','Repository name or GitHub URL'),repo=el(l,'input')
  repo.type='text';repo.placeholder='octocat/Hello-World';repo.value=prefs.name||state.public?.packet.repo||''
  const refresh=el(box,'label'),cb=el(refresh,'input')
  cb.type='checkbox';refresh.append(' Fetch a new snapshot even if unchanged')
  const error=el(box,'p',null,'error');error.role='alert'
  const save=button(box,'Save settings',async()=>{
    const name=repo.value.trim().replace(/^https:\/\/github\.com\//i,'').replace(/\/$/,'').replace(/\.git$/,'')
    if(name&&!/^[a-z0-9_-]+\/[a-z0-9_][a-z0-9_.-]*$/i.test(name)){
      error.textContent='Enter owner/repository, not an issue link.';repo.focus();return
    }
    const next={...prefs,started:true,language:language.value,model:model.disabled?prefs.model:model.value,name,repo:name?state.public?.key:''}
    const importing=name&&(cb.checked||name!==state.public?.packet.repo)
    const controller=task=new AbortController()
    try{
      if(importing){
        save.disabled=true;error.textContent='Reading public titles from GitHub…'
        for(const node of box.querySelectorAll('input,select'))node.disabled=true
        const result=await request('/sample',{repo:name},controller.signal)
        next.repo=result.key;next.name=result.repo
      }
      if(controller.signal.aborted)return
      if(put('settings',next))go(importing?'github':history.state?.from==='github'&&name?'github':'sandbox')
    }catch(e){
      if(!controller.signal.aborted)error.textContent=e.message+' Settings unchanged.'
    }finally{save.disabled=false;for(const node of box.querySelectorAll('input,select'))node.disabled=false}
  },'primary')
  button(box,'Cancel',()=>{task?.abort();go(history.state?.from|| (prefs.started?'sandbox':'welcome'))})
}
function openSettings(){
  history.pushState({from:page},'','#settings')
  load()
}
function completed(){
  return state.history.find(d=>d.fingerprint===state.demo.key)
}
function startRound(){
  const round=completed()?.id??prefs.round
  if(!put('settings',{...prefs,started:true,round}))return
  if(page==='sandbox')load()
  else go('sandbox')
}
function welcome(){
  const box=el(desk,'section',null,'panel narrow')
  el(box,'small','CLAWBACK   /   DECISION DESK')
  el(box,'h1','Six threads. One decision.')
  el(box,'p','Compare five styling requests without closing a keyboard accessibility report. Edit replies, review the impact and try recovering a failed action.')
  el(box,'strong','Nothing is sent to GitHub.')
  el(box,'p','Drafts stay in this browser. Confirmed decisions stay on this computer. No account or AI model needed.')
  const saved=completed()
  const draft=get(state.demo.key,null)
  button(box,saved?'Start another simulation':draft?'Resume sandbox draft':'Try the sandbox',startRound,'primary')
  if(state.history.length)button(box,'View saved decisions',()=>go('decisions'))
  button(box,'Set up GitHub or OpenClaw',openSettings)
}
async function post(path,data,b){
  const n=epoch
  b.disabled=true
  try{
    await request(path,data)
    if(data.key)localStorage.removeItem('claw:'+data.key)
    if(n!==epoch)return
    if(page==='decisions')await load()
    else{history.replaceState(null,'','#decisions');await load()}
    msg('Saved locally · No GitHub changes')
  }catch(e){if(n===epoch){msg(e.message+' Check Decisions before trying again.');b.disabled=false}}
}
function render(){
  desk.oninput=desk.onchange=null
  nav.replaceChildren();desk.replaceChildren()
  for(const [key,title] of [['welcome','Home'],['sandbox','Sandbox'],['github','GitHub'],['decisions','Decisions'],['settings','Settings']]){
    const b=button(nav,title,key==='settings'?openSettings:()=>go(key),page.startsWith(key)?'active':'')
    if(page===key)b.setAttribute('aria-current','page')
    if(key==='settings'&&page===key)b.disabled=true
  }
  if(page==='welcome')return welcome()
  if(page==='settings')return settings()
  if(page==='decisions')return archive()
  if(!['sandbox','github','sandbox-review','github-review'].includes(page))return welcome()
  const c=page.startsWith('github')?state.public:state.demo
  if(!c){
    el(desk,'h1','Preview a public backlog')
    el(desk,'p','Choose a repository to read its oldest open titles. You can’t close or comment on GitHub here.')
    button(desk,'Choose repository',openSettings);return
  }
  const {packet:p,key}=c,sim=p.mode==='simulation'
  const saved=state.history.find(d=>d.fingerprint===key)
  if(saved){
    if(sim)button(desk,'Start another simulation',startRound)
    else button(desk,'Change or refresh repository',openSettings)
    card(saved)
    return
  }
  const session=get(key,{current:sim?'Keep shared styling':'Keep open',plans:{},fail:false})
  const persist=()=>put(key,session)
  const a=session.advice?.model===prefs.model?session.advice:null
  if(!a&&session.current==='OpenClaw proposal')session.current='Keep open'
  if(page.endsWith('-review')&&(!session.plans[session.current]||history.state?.key&&history.state.key!==key)){
    history.replaceState(null,'','#'+(sim?'sandbox':'github'))
    return load()
  }
  const technical=prefs.language==='technical'
  const home=sim?'sandbox':'github'
  const grid=el(desk,'div',null,'grid')
  const left=el(grid,'section'),right=el(grid,'section',null,'panel')
  el(left,'small',p.repo+'   /   '+(sim?'FICTIONAL CASE':'READ-ONLY SAMPLE'))
  const headline=sim?'Should New session have its own style?':'Which proposals belong together?'
  el(left,'h1',headline)
  el(left,'p',p.evidence)
  if(technical)el(left,'code',p.revision+(p.at?' · '+p.at:''))
  el(left,'strong',sim?'Practice only · Nothing will be posted.':'Preview only · Propose closures here without posting to GitHub.')
  if(!sim)el(left,'p','Snapshot: '+new Date(p.at).toLocaleString()+'. Check the linked threads before deciding.')
  if(sim){
    el(left,'p','Design policy rules out five cosmetic changes. Close #1–5 and investigate keyboard focus (#6) separately.')
    if(!prefs.model)button(left,'Configure OpenClaw',openSettings)
  }
  if(sim&&prefs.model&&!a){
    const status=el(left,'p','Optional · '+prefs.model)
    let job
    const run=button(left,'Analyze with OpenClaw',async()=>{
      const controller=task=new AbortController()
      job=crypto.randomUUID()
      run.disabled=true;cancel.hidden=false;status.textContent='Checking the fictional case… You can keep editing.'
      try{
        const result=await request('/analyze',{id:job,model:prefs.model},controller.signal)
        if(controller.signal.aborted||cancel.disabled)return
        if(session.advice)session.plans['OpenClaw proposal · '+session.advice.model]=session.plans['OpenClaw proposal']
        session.advice=result;session.plans['OpenClaw proposal']=session.plans['OpenClaw proposal · '+result.model]
        persist();render();msg('Assessment ready. Your plan has not changed.')
      }catch(e){status.textContent=controller.signal.aborted||cancel.disabled?'Analysis canceled. Your draft is unchanged.':e.message}
      finally{run.disabled=false;cancel.hidden=true}
    })
    const cancel=button(left,'Cancel analysis',async()=>{
      const controller=task
      cancel.disabled=true
      try{await request('/cancel',{id:job},AbortSignal.timeout(3000))}
      catch{status.textContent='Server unreachable. Stopping local wait.'}
      finally{controller.abort();cancel.disabled=false}
    });cancel.hidden=true
  }
  if(a){
    el(left,'h3','OpenClaw assessment')
    el(left,'p',a.question)
    el(left,'p',a.reason)
    el(left,'small',a.model+' · Verify before deciding')
    const details=el(left,'details')
    el(details,'summary','Why these items?')
    for(const row of a.rows) el(details,'p','#'+row.id+' · '+row.why)
  }
  const presets=[...(a?['OpenClaw proposal']:[]),...(sim?['Keep shared styling']:[]),'Ask for evidence','Keep open']
  el(right,'small','01   /   Choose a starting point')
  const picker=el(right,'div',null,'picker')
  for(const label of presets) button(picker,label,()=>{task?.abort();session.current=label;persist();render();[...desk.querySelectorAll(".chosen")][0]?.focus()},label===session.current?'chosen':'')
  const name=session.current
  const ai=name==='OpenClaw proposal'
  if(!session.plans[name]){
    const reason=ai?a.reason:name==='Keep shared styling'?'Retain the shared design rather than individual style overrides.':name==='Ask for evidence'?'Request concrete examples before deciding.':'Leave proposals open for further investigation.'
    session.plans[name]={question:headline,reason,exceptions:(ai&&a.exceptions)||(sim?'Keyboard focus and contrast require separate review.':'Unrelated items remain outside this decision.'),rows:p.items.map((item,i)=>{
      const action=item.protected?'Untouched':ai?a.rows[i].action:name==='Keep shared styling'?'Close':name==='Ask for evidence'?'Ask':'Keep'
      return {id:item.id,action,reply:draft(item,action),edits:{}}
    })}
  }
  const plan=session.plans[name]
  if(page.endsWith('-review')){
    desk.replaceChildren()
    const box=el(desk,'section',null,'panel narrow')
    el(box,'small',p.repo+' / FINAL CHECK')
    el(box,'h1',sim?'Confirm simulation':'Confirm local preview')
    el(box,'strong','This record cannot be edited after saving. Nothing goes to GitHub.')
    el(box,'h2',plan.question);el(box,'p',plan.reason);el(box,'p','Outside scope: '+plan.exceptions)
    plan.rows.forEach((r,i)=>{
      const line=el(box,'div',null,'row')
      el(line,'strong','#'+r.id+' · '+r.action+(p.items[i].protected?' · Protected':''))
      el(line,'p',p.items[i].title)
      if(r.reply)el(line,'p',r.reply)
    })
    const fail=sim&&session.fail&&plan.rows.some(r=>r.reply)
    if(fail)el(box,'strong','The final simulated reply will fail so you can practice recovery.')
    const confirm=button(box,sim?'Confirm simulation':'Save local preview',()=>post('/save',{sim,key,round:p.round,plan:{...plan,rows:plan.rows.map(({id,action,reply})=>({id,action,reply}))},fail,advice:ai?a:null},confirm),'primary')
    button(box,'Cancel and edit',()=>history.state?.review?history.back():go(home))
    return
  }
  desk.oninput=desk.onchange=persist
  el(left,'h3','Decision record')
  field(left,'Decision question',plan,'question')
  field(left,'Your rationale',plan,'reason')
  field(left,'Outside this decision',plan,'exceptions')
  el(right,'small','02   /   Review impact')
  el(right,'p',technical?'Untouched items have no execution receipt. Only replies enter the simulation or preview.':'Keep leaves a thread open. Untouched excludes it from this decision. Ask and Review draft replies.')
  const rows=el(right,'div')
  const controls=el(right,'div',null,'controls')
  if(sim){
    const l=el(controls,'label')
    const cb=el(l,'input')
    cb.type='checkbox';cb.checked=session.fail
    cb.oninput=()=>session.fail=cb.checked
    l.append(' Simulate a failure on the last action')
  }
  const hint=el(controls,'p')
  const save=button(controls,'',()=>{
    if(!persist())return
    history.pushState({review:true,key},'','#'+home+'-review');load()
  },'primary')
  el(controls,'small','Drafts saved in this browser · One editing tab at a time')
  button(controls,'Discard draft',()=>{
    if(confirm('Discard all draft plans and any cached assessment for this case? Saved decisions stay intact.')){
      localStorage.removeItem('claw:'+key);load()
    }
  })
  function count(){
    const totals={}
    for(const row of plan.rows) totals[row.action]=(totals[row.action]||0)+1
    save.textContent='Review'+' · '+Object.entries(totals).map(([k,v])=>v+' '+k.toLowerCase()).join(' / ')
    const none=plan.rows.every(r=>r.action==='Untouched')
    const unfinished=plan.rows.some((r,i)=>r.action==='Propose closure'&&r.reply.trim()===draft(p.items[i],r.action).trim())
    const blank=[plan.reason,plan.question,plan.exceptions,...plan.rows.filter((r,i)=>draft(p.items[i],r.action)).map(r=>r.reply)].some(v=>!v.trim())
    hint.textContent=none?'Include at least one item.':unfinished?'Edit each proposed closure reply to explain why.':blank?'Complete all decision fields and replies before review.':'Check your rationale and replies before confirming.'
    save.disabled=none||blank||unfinished
    const cb=controls.querySelector('input')
    if(cb){
      cb.disabled=!plan.rows.some(r=>r.reply)
      cb.checked=!cb.disabled&&session.fail
      cb.parentElement.lastChild.textContent=cb.disabled?' Choose an action with a reply to test failure recovery.':' Simulate a failure on the last reply'
    }
  }
  desk.oninput=()=>{persist();count()}
  p.items.forEach((item,i)=>{
    const row=plan.rows[i],wrap=el(rows,'div',null,'row'),line=el(wrap,'div',null,'line')
    const title=el(line,sim?'span':'a',item.type+' #'+item.id+'   '+item.title)
    if(!sim){title.href='https://github.com/'+p.repo+'/issues/'+item.id;title.target='_blank';title.rel='noreferrer'}
    if(item.protected){el(line,'strong','Protected');return}
    const select=el(line,'select')
    select.setAttribute('aria-label','Action for #'+item.id)
    for(const action of allowed(p,item)) el(select,'option',action)
    select.value=row.action
    const reply=el(wrap,'div')
    function refresh(){
      reply.replaceChildren()
      if(draft(item,row.action)){
        const d=el(reply,'details')
        el(d,'summary','Edit reply')
        field(d,'Draft only',row,'reply')
      }
      count()
    }
    select.onchange=()=>{
      row.edits[row.action]=row.reply
      row.action=select.value
      if(row.action==='Propose closure' && ['Leave proposals open for further investigation.','Request concrete examples before deciding.'].includes(plan.reason)){
        plan.reason='Review the linked threads and use the reasons in each closure reply.'
        left.querySelectorAll('textarea')[1].value=plan.reason
      }
      row.reply=row.edits[row.action]??draft(item,row.action)
      refresh()
    }
    refresh()
  })
}
function card(d){
  const panel=el(desk,'section',null,'panel')
  el(panel,'small','D-'+String(d.id).padStart(4,'0')+'  /  '+d.packet.repo+'  /  '+d.created+' UTC')
  if(prefs.language==='technical')el(panel,'code',d.packet.revision+(d.plan.advice?' · '+d.plan.advice.model:''))
  el(panel,'h2',d.plan.question)
  el(panel,'p',d.plan.reason)
  el(panel,'strong','Exception · '+d.plan.exceptions)
  for(const row of d.plan.rows){
    const r=d.receipts.find(r=>r.item===row.id)
    const line=el(panel,'div',null,'row')
    el(line,'span','#'+row.id+' '+d.packet.items.find(i=>i.id===row.id).title+' → '+row.action)
    if(r) el(line,'small','   '+r.status+(prefs.language==='technical'&&r.attempts?' · attempts '+r.attempts:''))
    if(row.reply) el(line,'p',row.reply)
  }
  if(d.receipts.some(r=>['Pending','Blocked'].includes(r.status))){
    const b=button(panel,'Resume unfinished simulation',()=>post('/resume',{id:d.id},b),'primary')
  }
  el(panel,'p','Local record only · Nothing sent to GitHub')
}
function archive(){
  el(desk,'h1','Decisions')
  const actions=el(desk,'div',null,'picker')
  if(completed())button(actions,'Start another simulation',startRound)
  button(actions,'Back to start',()=>go('welcome'))
  if(!state.history.length) el(desk,'p','No decisions saved yet.')
  state.history.forEach(card)
}
desk.tabIndex=-1
window.onhashchange=load
window.onpageshow=e=>{if(e.persisted)load()}
load()
