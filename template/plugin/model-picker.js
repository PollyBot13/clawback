// Reusable Quiet-UI Model Picker powered by live OpenClaw Gateway discovery (GET /models).
// Supports: always-visible Automatic button, inline search by provider/model, provider groups,
// scrollable list with highlighted current selection, Refresh models, and Settings + inline popover modes.
import {button,el,notice,request,turn} from './view.js'

let cached=null
let inflight=null

export async function loadModelCatalog({refresh=false}={}){
  if(!refresh&&cached)return cached
  if(!refresh&&inflight)return inflight
  const p=request('/models'+(refresh?'?refresh=1':''))
    .then(data=>{cached=data;inflight=null;return data})
    .catch(err=>{inflight=null;throw err})
  if(!refresh)inflight=p
  return p
}

export function clearCachedModelCatalog(){
  cached=null
  inflight=null
}

function autoDescription(catalog){
  if(!catalog?.autoResolved)return 'OpenClaw default'
  const src=catalog.autoSource==='utility'?'Utility model'
    :catalog.autoSource==='default'?'OpenClaw default'
    :catalog.autoSource==='env'?'Configured env'
    :'First available'
  return src+' · '+catalog.autoResolved
}

export function activeModelLabel(state,catalog=cached){
  const sel=state?.settings?.model||''
  if(sel)return sel
  if(catalog?.autoResolved)return 'Automatic ('+catalog.autoResolved+')'
  return 'Automatic'
}

function formatCtx(n){
  if(!Number.isFinite(n)||n<=0)return ''
  if(n>=1_000_000)return (n/1_000_000).toFixed(n%1_000_000===0?0:1)+'M'
  return Math.round(n/1000)+'k'
}

function groupByProvider(models){
  const map=new Map()
  for(const m of models){
    const key=m.providerName||m.provider
    if(!map.has(key))map.set(key,{label:key,local:Boolean(m.local),items:[]})
    const g=map.get(key)
    if(m.local)g.local=true
    g.items.push(m)
  }
  return [...map.values()].sort((a,b)=>Number(b.local)-Number(a.local)||a.label.localeCompare(b.label))
}

function matchesQuery(m,terms){
  if(!terms.length)return true
  const hay=[m.key,m.name,m.id,m.provider,m.providerName,m.local?'local':'cloud',...(m.tags||[])].join(' ').toLowerCase()
  return terms.every(t=>hay.includes(t))
}

export function renderModelPicker(parent,state,{compact=false,onChange=()=>{}}={}){
  const wrap=el(parent,'div',null,'model-picker'+(compact?' model-picker-compact':''))
  wrap.setAttribute('role','group')
  wrap.setAttribute('aria-label','AI model selection')

  const head=el(wrap,'div',null,'model-picker-head')
  const curLabel=el(head,'span','','model-picker-current')
  const refreshBtn=button(head,'Refresh models',async()=>{
    refreshBtn.disabled=true
    refreshBtn.textContent='Refreshing…'
    try{
      await fetchAndPaint(true)
      notice.textContent='Model list refreshed from OpenClaw.'
    }catch(err){
      notice.textContent=err.message||'Could not refresh models.'
    }finally{
      refreshBtn.disabled=false
      refreshBtn.textContent='Refresh models'
    }
  },'inline-action')

  // Automatic button stays pinned ABOVE search & scrolling results so switching back never needs clearing search.
  const autoBtn=el(wrap,'button',null,'model-opt model-auto-btn')
  autoBtn.type='button'

  const search=el(wrap,'input',null,'model-search')
  search.type='search'
  search.placeholder='Search provider or model (e.g. ollama, gemini, gpt)…'
  search.setAttribute('aria-label','Search provider or model')

  const results=el(wrap,'div',null,'model-results')

  let catalog=cached
  let saving=false

  const currentSelected=()=>state?.settings?.model||''

  async function selectModel(nextRef){
    if(saving)return
    const prev=currentSelected()
    if(nextRef===prev){onChange(nextRef,catalog);return}
    saving=true
    try{
      const updated=await request('/settings',{model:nextRef})
      if(state)state.settings=updated
      if(cached)cached={...cached,selected:updated.model||''}
      catalog=cached||catalog
      paint()
      notice.textContent=updated.model
        ?'AI model set to '+updated.model+'.'
        :'AI model set to Automatic'+(catalog?.autoResolved?' ('+catalog.autoResolved+')':'')+'.'
      onChange(updated.model||'',catalog)
    }catch(err){
      notice.textContent=err.message||'Could not update AI model.'
    }finally{
      saving=false
    }
  }

  autoBtn.onclick=()=>selectModel('')

  function paint(){
    const selected=currentSelected()
    curLabel.textContent='Active: '+(selected||('Automatic'+(catalog?.autoResolved?' · '+catalog.autoResolved:'')))

    autoBtn.replaceChildren()
    autoBtn.setAttribute('aria-pressed',selected?'false':'true')
    const autoMain=el(autoBtn,'span',null,'model-opt-main')
    el(autoMain,'strong','Automatic')
    el(autoMain,'span',autoDescription(catalog),'model-opt-sub')
    el(autoBtn,'span',selected?'':'✓','model-opt-check')

    results.replaceChildren()
    if(!catalog){
      el(results,'p','Discovering models from OpenClaw…','note')
      return
    }
    const list=Array.isArray(catalog.models)?catalog.models:[]
    if(!list.length){
      el(results,'p','No runnable models reported by OpenClaw yet. Configure a provider in OpenClaw and click Refresh models.','note')
    }else{
      const terms=search.value.trim().toLowerCase().split(/\s+/).filter(Boolean)
      const filtered=list.filter(m=>matchesQuery(m,terms))
      if(!filtered.length){
        const empty=el(results,'p','No matching models.','note')
        empty.setAttribute('role','status')
      }else{
        for(const group of groupByProvider(filtered)){
          const gh=el(results,'div',null,'model-group-head')
          el(gh,'span',group.label)
          if(group.local)el(gh,'span','Local','model-badge-local')
          for(const m of group.items){
            const isSel=selected===m.key
            const btn=el(results,'button',null,'model-opt')
            btn.type='button'
            btn.dataset.model=m.key
            btn.setAttribute('aria-pressed',isSel?'true':'false')
            const mainCol=el(btn,'span',null,'model-opt-main')
            el(mainCol,'strong',m.name!==m.id?m.name:m.id)
            el(mainCol,'span',m.key,'model-opt-sub')
            const metaParts=[]
            if(m.tags?.includes('utility'))metaParts.push('Utility')
            if(m.tags?.includes('default'))metaParts.push('Default')
            const ctx=formatCtx(m.contextWindow)
            if(ctx)metaParts.push(ctx)
            const rightCol=el(btn,'span',null,'model-opt-right')
            if(metaParts.length)el(rightCol,'span',metaParts.join(' · '),'model-opt-meta')
            if(isSel)el(rightCol,'span','✓','model-opt-check')
            btn.onclick=()=>selectModel(m.key)
          }
        }
      }
    }
  }

  search.oninput=paint

  async function fetchAndPaint(force=false){
    const n=turn()
    paint()
    try{
      const data=await loadModelCatalog({refresh:force})
      if(n!==turn())return
      catalog=data
      paint()
    }catch{
      if(n!==turn())return
      catalog={models:[],autoResolved:null,autoSource:'openclaw',source:'unavailable'}
      paint()
    }
  }

  fetchAndPaint(false)
  return {wrap,refresh:()=>fetchAndPaint(true)}
}

// Quiet inline trigger + popover for switching models right inside the OpenClaw advice/closure-plan inset.
export function renderInlineModelSwitcher(parent,state,{prefix='Model: ',onChange=()=>{}}={}){
  if(state?.example)return null
  const host=el(parent,'div',null,'model-inline-host')
  const trigger=el(host,'button',null,'inline-action model-inline-trigger')
  trigger.type='button'
  trigger.setAttribute('aria-expanded','false')
  const updateTrigger=()=>{
    trigger.textContent=prefix+activeModelLabel(state)+' ▾'
  }
  updateTrigger()
  if(!cached){
    loadModelCatalog({refresh:false}).then(()=>{updateTrigger()}).catch(()=>{})
  }
  const pop=el(host,'div',null,'model-popover')
  pop.hidden=true
  let mounted=false
  let docCloser=null
  const close=()=>{
    pop.hidden=true
    trigger.setAttribute('aria-expanded','false')
    if(docCloser){document.removeEventListener('click',docCloser);docCloser=null}
  }
  trigger.onclick=ev=>{
    ev.stopPropagation()
    const open=pop.hidden
    if(!open){close();return}
    if(!mounted){
      mounted=true
      renderModelPicker(pop,state,{
        compact:true,
        onChange:(ref,cat)=>{
          updateTrigger()
          onChange(ref,cat)
          close()
        }
      })
    }
    pop.hidden=false
    trigger.setAttribute('aria-expanded','true')
    docCloser=e=>{if(!host.contains(e.target))close()}
    document.addEventListener('click',docCloser)
  }
  return {host,updateTrigger}
}
