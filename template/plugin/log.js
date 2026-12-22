// Activity Log tab (#log) — calm append-only audit trail for GitHub, Database & OpenClaw Sessions.
import {button,count,el,link,main,notice,request,stamp,turn} from './view.js'

const SRC_LABEL={github:'GitHub',database:'Database',session:'Session',apply:'Apply'}
function timeOnly(iso){
  try{return new Date(iso).toLocaleTimeString(undefined,{hour12:false,hour:'2-digit',minute:'2-digit',second:'2-digit'})}
  catch{return (iso||'').slice(11,19)}
}
function effectBadge(parent,ev){
  const cls=ev.effect==='failed'||ev.status==='error'||ev.status==='failed'||ev.status==='blocked'
    ?'eff-err'
    :ev.effect==='simulated'?'eff-sim':'eff-exec'
  const text=ev.effect==='simulated'
    ?'Dry run · not sent'
    :ev.effect==='failed'||ev.status==='error'||ev.status==='failed'
      ?'Failed'+(ev.status&&ev.status!=='failed'?' · '+ev.status:'')
      :ev.status==='blocked'
        ?'Blocked'
        :'Executed'+(ev.status&&ev.status!=='ok'?' · '+ev.status:'')+(Number.isFinite(ev.durationMs)&&ev.durationMs>=1000?' · '+(ev.durationMs/1000).toFixed(1)+'s':Number.isFinite(ev.durationMs)?' · '+ev.durationMs+'ms':'')
  const span=el(parent,'span',null,'log-effect '+cls)
  el(span,'span','','dot')
  span.append(text)
}
function renderDetail(parent,ev){
  const box=el(parent,'div',null,'log-detail')
  const lines=[]
  lines.push(['mode',ev.mode==='simulation'?'dry_run':(ev.mode||'dry_run')])
  if(ev.operationId)lines.push(['operation',ev.operationId])
  if(ev.target)lines.push(['target',ev.target])
  if(ev.detail&&typeof ev.detail==='object'){
    for(const [k,v] of Object.entries(ev.detail)){
      if(v===undefined||v===null)continue
      if(k==='url'&&typeof v==='string'&&v.startsWith('http')){
        const row=el(box,'div')
        el(row,'span',k+': ','k')
        link(row,v+' ↗',v,'quiet-link')
        continue
      }
      lines.push([k,typeof v==='string'?v:JSON.stringify(v)])
    }
  }
  for(const [k,v] of lines){
    const row=el(box,'div')
    el(row,'span',k+': ','k')
    row.append(String(v))
  }
  return box
}
function renderEventRow(parent,ev,{child=false}={}){
  const wrap=el(parent,'div',null,'log-entry'+(child?' log-child-wrap':''))
  const row=el(wrap,'div',null,'log-row'+(child?' log-child':''))
  row.tabIndex=0
  row.setAttribute('role','button')
  row.setAttribute('aria-expanded','false')
  el(row,'span',timeOnly(ev.at),'log-time')
  el(row,'span',SRC_LABEL[ev.source]||ev.source,'log-src')
  const sum=el(row,'div',null,'log-summary')
  const arrow=el(sum,'span',ev.detail?'▸ ':'','log-arrow')
  sum.append(ev.action)
  const target=el(row,'span',null,'log-target')
  if(ev.detail?.url&&ev.source==='session'){
    target.append((ev.target||'')+' · ')
    const a=link(target,'Open ↗',ev.detail.url,'quiet-link')
    a.onclick=e=>e.stopPropagation()
  }else{
    target.textContent=ev.target||''
  }
  effectBadge(row,ev)
  let detailEl=null
  const toggle=()=>{
    if(!ev.detail&&!ev.operationId)return
    if(detailEl){
      detailEl.remove();detailEl=null
      row.setAttribute('aria-expanded','false')
      if(ev.detail)arrow.textContent='▸ '
    }else{
      detailEl=renderDetail(wrap,ev)
      row.setAttribute('aria-expanded','true')
      if(ev.detail)arrow.textContent='▾ '
    }
  }
  row.onclick=toggle
  row.onkeydown=e=>{if(e.key==='Enter'||e.key===' '){e.preventDefault();toggle()}}
  return wrap
}

export async function renderLogPage(state){
  document.title='Clawback · Activity log'
  const panel=el(main,'section',null,'panel log-shell')
  const head=el(panel,'div',null,'log-head')
  const titleWrap=el(head,'div')
  el(titleWrap,'h1','Activity log')
  el(titleWrap,'p','Append-only audit trail of GitHub reads/writes, local SQLite updates, and OpenClaw sessions. Tokens and secrets are redacted.','note')
  const meta=el(head,'div',null,'log-head-meta')
  const countLabel=el(meta,'span','','note')

  if(state?.example){
    el(panel,'p','Activity logging is active on connected repositories (Dry run and Live modes). Open the main desk to inspect real GitHub, database, and session logs.','note')
    return
  }

  let sourceFilter=''
  let hideSimulated=false
  let errorsOnly=false
  let query=''

  const filters=el(panel,'div',null,'log-filters')
  const srcGroup=el(filters,'div',null,'preset-group')
  const srcButtons=[]
  for(const [val,label] of [['','All'],['github','GitHub'],['database','Database'],['session','Sessions']]){
    const b=button(srcGroup,label,()=>{
      sourceFilter=val
      for(const btn of srcButtons)btn.classList.toggle('active',btn.dataset.src===sourceFilter)
      load()
    },'preset-btn'+(val===''?' active':''))
    b.dataset.src=val
    srcButtons.push(b)
  }
  const search=el(filters,'input')
  search.type='search'
  search.placeholder='Filter by #issue, D-id, endpoint, or action…'
  search.setAttribute('aria-label','Filter activity log')
  let timer=null
  search.oninput=()=>{
    query=search.value.trim()
    clearTimeout(timer)
    timer=setTimeout(load,160)
  }
  const hideWrap=el(filters,'label',null,'log-toggle')
  const hideCb=el(hideWrap,'input');hideCb.type='checkbox'
  hideWrap.append('Hide dry runs')
  hideCb.onchange=()=>{hideSimulated=hideCb.checked;load()}

  const errWrap=el(filters,'label',null,'log-toggle')
  const errCb=el(errWrap,'input');errCb.type='checkbox'
  errWrap.append('Errors only')
  errCb.onchange=()=>{errorsOnly=errCb.checked;load()}

  button(filters,'Refresh',()=>load(),'btn-neutral')

  const list=el(panel,'div',null,'log-list')

  async function load(){
    const n=turn()
    const params=new URLSearchParams()
    if(sourceFilter)params.set('source',sourceFilter)
    if(hideSimulated)params.set('hideSimulated','1')
    if(errorsOnly)params.set('errorsOnly','1')
    if(query)params.set('q',query)
    params.set('limit','150')
    try{
      const res=await request('/log?'+params.toString())
      if(n!==turn())return
      const events=res.events||[]
      list.replaceChildren()
      countLabel.textContent=count(events.length,'event')
      if(!events.length){
        el(list,'p','No matching events yet. Actions toward GitHub, SQLite, and OpenClaw sessions will appear here as you work.','note')
        return
      }
      // Group children under their parent Apply operation when showing All (unfiltered by source).
      if(!sourceFilter&&!query){
        const byOp=new Map()
        for(const ev of events){
          if(ev.operationId){
            if(!byOp.has(ev.operationId))byOp.set(ev.operationId,[])
            byOp.get(ev.operationId).push(ev)
          }
        }
        const renderedOps=new Set()
        for(const ev of events){
          if(ev.operationId&&byOp.get(ev.operationId).length>1){
            if(renderedOps.has(ev.operationId))continue
            renderedOps.add(ev.operationId)
            const group=byOp.get(ev.operationId)
            const explicitParent=group.find(x=>x.source==='apply')||null
            const parentEv=explicitParent||group[0]
            const children=(explicitParent?group.filter(x=>x!==explicitParent):group).slice().reverse()
            const gWrap=el(list,'div',null,'log-op-group')
            const gRow=el(gWrap,'div',null,'log-row log-op-head')
            gRow.tabIndex=0;gRow.setAttribute('role','button');gRow.setAttribute('aria-expanded','true')
            el(gRow,'span',timeOnly(parentEv.at),'log-time')
            el(gRow,'span',explicitParent?'Apply':(children.length>=4?'Batch':(SRC_LABEL[parentEv.source]||'Apply')),'log-src')
            const sum=el(gRow,'div',null,'log-summary')
            const arrow=el(sum,'span','▾ ','log-arrow')
            sum.append(explicitParent?parentEv.action:(children.length>=4?'Batch GitHub execution (in progress)':parentEv.action))
            el(sum,'span',' ('+count(children.length,'step')+')')
            el(gRow,'span',(parentEv.target?parentEv.target+' · ':'')+ev.operationId,'log-target')
            const simN=children.filter(c=>c.effect==='simulated').length
            const execN=children.filter(c=>c.effect==='executed').length
            const failN=children.filter(c=>c.effect==='failed').length
            const badge=el(gRow,'span',null,'log-effect '+(failN?'eff-err':simN?'eff-sim':'eff-exec'))
            el(badge,'span','','dot')
            badge.append([simN?simN+' dry run':'',execN?execN+' executed':'',failN?failN+' failed':''].filter(Boolean).join(' · ')||'Done')
            const childBox=el(gWrap,'div',null,'log-op-children')
            for(const ch of children)renderEventRow(childBox,ch,{child:true})
            const toggleGroup=()=>{
              const open=!childBox.hidden
              childBox.hidden=open
              arrow.textContent=open?'▸ ':'▾ '
              gRow.setAttribute('aria-expanded',String(!open))
            }
            gRow.onclick=toggleGroup
            gRow.onkeydown=e=>{if(e.key==='Enter'||e.key===' '){e.preventDefault();toggleGroup()}}
            continue
          }
          renderEventRow(list,ev)
        }
      }else{
        for(const ev of events)renderEventRow(list,ev)
      }
    }catch(err){
      if(n!==turn())return
      notice.textContent=err.message
    }
  }
  await load()
}
