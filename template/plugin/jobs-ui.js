// Global floating bottom Background Activity Status Bar (#jobs-bar).
// Hidden when empty (zero noise at rest); floats cleanly at the bottom of the viewport with
// dynamic bottom clearance so it never obscures the last elements of a scrolled page.
import {button,el,notice,request} from './view.js'

let host=null
let pollTimer=null
let resizeObs=null
let expanded=false
let lastJobs=[]
let knownRunning=new Set()
let hooks={onJobCompleted:null,onNavigateJob:null}

function syncBodyClearance(){
  if(!host||host.hidden){
    document.body.classList.remove('has-jobs-bar')
    document.documentElement.style.removeProperty('--jobs-bar-offset')
    return
  }
  document.body.classList.add('has-jobs-bar')
  const h=Math.ceil(host.getBoundingClientRect().height)
  if(h>0)document.documentElement.style.setProperty('--jobs-bar-offset',(h+12)+'px')
}

function fmtElapsed(ms){
  const s=Math.max(0,Math.round((Number(ms)||0)/1000))
  if(s<60)return s+'s'
  const m=Math.floor(s/60)
  return m+'m '+(s%60)+'s'
}

function clipText(text,max=84){
  const s=String(text||'').trim().replace(/\s+/g,' ')
  if(s.length<=max)return s
  const cut=s.slice(0,max)
  const sp=cut.lastIndexOf(' ')
  return (sp>max*0.55?cut.slice(0,sp):cut).replace(/[,:;.-]+$/,'')+'…'
}

function schedulePoll(hasRunning){
  if(pollTimer){clearTimeout(pollTimer);pollTimer=null}
  if(!hasRunning)return
  pollTimer=setTimeout(()=>refreshJobs(),2500)
}

function openJobTarget(job){
  if(!job?.href)return
  if(job.external&&/^https?:\/\//.test(job.href)){
    window.open(job.href,'_blank','noopener,noreferrer')
    return
  }
  if(hooks.onNavigateJob){
    hooks.onNavigateJob(job)
  }else if(job.href.startsWith('#')){
    location.hash=job.href
  }
}

function paint(){
  if(!host)return
  host.replaceChildren()
  if(!lastJobs.length){
    host.hidden=true
    expanded=false
    syncBodyClearance()
    return
  }
  host.hidden=false
  const inner=el(host,'div',null,'jobs-inner')
  const running=lastJobs.filter(j=>j.status==='running')
  const done=lastJobs.filter(j=>j.status==='done')
  const failed=lastJobs.filter(j=>j.status==='error')

  if(expanded){
    const list=el(inner,'div',null,'jobs-list')
    for(const j of lastJobs){
      const item=el(list,'div',null,'job-item job-item-'+j.status)
      const mainCol=el(item,'div',null,'job-item-main')
      const headLine=el(mainCol,'div',null,'job-item-head')
      el(headLine,'span','','jobs-dot jobs-dot-'+j.status)
      if(j.repo)el(headLine,'span',j.repo,'job-repo-tag')
      if(j.status==='done'&&j.href){
        const a=el(headLine,'button',j.title+' →','inline-action job-link')
        a.type='button'
        a.onclick=()=>{expanded=false;paint();openJobTarget(j)}
      }else{
        el(headLine,'strong',j.title)
      }
      el(headLine,'span',fmtElapsed(j.durationMs),'job-elapsed')
      const subText=j.status==='running'?j.stage:j.status==='error'?j.error:j.summary
      if(subText)el(mainCol,'div',subText,'job-item-sub'+(j.status==='error'?' job-item-error-text':''))
      const actCol=el(item,'div',null,'job-item-actions')
      if(j.status==='running'){
        button(actCol,'Cancel',async()=>{
          const res=await request('/jobs/cancel',{id:j.id})
          lastJobs=res.jobs||[]
          paint()
        },'inline-action')
      }else{
        if(j.status==='error'&&j.error&&navigator.clipboard?.writeText){
          const copyBtn=button(actCol,'Copy error',async()=>{
            await navigator.clipboard.writeText(j.error)
            copyBtn.textContent='Copied'
            setTimeout(()=>{if(copyBtn.isConnected)copyBtn.textContent='Copy error'},1600)
          },'inline-action')
        }
        if(j.status==='error'&&j.canRetry){
          button(actCol,'Retry',async()=>{
            const res=await request('/jobs/retry',{id:j.id})
            if(res?.job){
              knownRunning.add(res.job.id)
              notice.textContent='Retrying in background…'
            }
            await refreshJobs()
          },'inline-action')
        }
        button(actCol,'Dismiss',async()=>{
          const res=await request('/jobs/dismiss',{id:j.id})
          lastJobs=res.jobs||[]
          paint()
        },'inline-action')
      }
    }
  }

  const row=el(inner,'div',null,'jobs-summary-row')
  const left=el(row,'div',null,'jobs-summary-left')
  const tone=running.length?'running':failed.length?'error':'done'
  const dot=el(left,'span','','jobs-dot jobs-dot-'+tone)
  void dot

  if(running.length){
    const lead=running[0]
    const prefix=running.length===1?'Running · ':running.length+' running · '
    el(left,'strong',prefix+lead.title)
    if(lead.stage)el(left,'span',' — '+lead.stage+' ('+fmtElapsed(lead.durationMs)+')','jobs-stage')
    if(done.length){
      const latest=done[0]
      const a=el(left,'button','Done: '+latest.title+' →','inline-action jobs-quick-link')
      a.type='button'
      a.onclick=()=>openJobTarget(latest)
    }
  }else if(done.length){
    const latest=done[0]
    el(left,'strong',done.length===1?'Complete · ':done.length+' complete · ')
    if(latest.href){
      const label=latest.title+(latest.summary&&latest.summary!=='Done.'?' — '+clipText(latest.summary,78):'')
      const a=el(left,'button',label+' →','inline-action jobs-quick-link')
      a.type='button'
      a.onclick=()=>openJobTarget(latest)
    }else{
      el(left,'span',latest.title,'jobs-stage')
    }
  }else if(failed.length){
    const latest=failed[0]
    el(left,'strong','Failed · '+latest.title)
    if(latest.error){
      const errBtn=el(left,'button',' — '+clipText(latest.error,105),'inline-action jobs-stage jobs-error-expand')
      errBtn.type='button'
      errBtn.title='Show full error details'
      errBtn.onclick=()=>{expanded=true;paint()}
    }
    if(latest.canRetry){
      button(left,'Retry',async()=>{
        const res=await request('/jobs/retry',{id:latest.id})
        if(res?.job){
          knownRunning.add(res.job.id)
          notice.textContent='Retrying in background…'
        }
        await refreshJobs()
      },'inline-action jobs-quick-link')
    }
  }

  const right=el(row,'div',null,'jobs-summary-right')
  const detBtn=button(right,expanded?'Hide ('+lastJobs.length+') ▾':'Activity ('+lastJobs.length+') ▴',()=>{
    expanded=!expanded
    paint()
  },'inline-action')
  detBtn.setAttribute('aria-expanded',String(expanded))
  if(done.length||failed.length){
    button(right,'Clear',async()=>{
      const res=await request('/jobs/dismiss',{clearDone:true})
      lastJobs=res.jobs||[]
      paint()
    },'inline-action')
  }

  syncBodyClearance()
  requestAnimationFrame(syncBodyClearance)
}

export async function refreshJobs(){
  if(!host)return []
  try{
    const res=await request('/jobs')
    const next=Array.isArray(res?.jobs)?res.jobs:[]
    const finishedNow=[]
    for(const j of next){
      if(knownRunning.has(j.id)&&j.status==='done')finishedNow.push(j)
    }
    knownRunning=new Set(next.filter(j=>j.status==='running').map(j=>j.id))
    lastJobs=next
    paint()
    schedulePoll(knownRunning.size>0)
    for(const j of finishedNow)hooks.onJobCompleted?.(j)
    return next
  }catch{
    schedulePoll(false)
    return lastJobs
  }
}

export async function startBackgroundJob(payload){
  const res=await request('/jobs/run',payload)
  if(res?.job){
    knownRunning.add(res.job.id)
    const idx=lastJobs.findIndex(j=>j.id===res.job.id)
    if(idx>=0)lastJobs[idx]=res.job
    else lastJobs=[res.job,...lastJobs]
    paint()
    schedulePoll(true)
    notice.textContent=res.deduped
      ?'Already running in background — watch status below.'
      :'Started in background — keep working; click the status bar below when ready.'
  }
  return res
}

export function hasRunningJobs(){
  return knownRunning.size>0
}

export function hasRunningJobFor({href='',kinds=null}={}){
  return lastJobs.some(j=>{
    if(j.status!=='running')return false
    if(Array.isArray(kinds)&&kinds.length&&!kinds.includes(j.kind))return false
    if(href&&j.href&&j.href.toLowerCase()===href.toLowerCase())return true
    if(Array.isArray(kinds)&&kinds.includes('intake')&&j.kind==='intake')return true
    if(Array.isArray(kinds)&&kinds.includes('load-next')&&j.kind==='load-next')return true
    return false
  })
}

export function initJobsBar({onJobCompleted=null,onNavigateJob=null,autoRefresh=false}={}){
  host=document.querySelector('#jobs-bar')
  hooks={onJobCompleted,onNavigateJob}
  if(!host)return
  if(['/example/','/practice/'].includes(location.pathname)){
    host.hidden=true
    syncBodyClearance()
    return
  }
  if(typeof ResizeObserver!=='undefined'){
    if(resizeObs)resizeObs.disconnect()
    resizeObs=new ResizeObserver(()=>syncBodyClearance())
    resizeObs.observe(host)
  }
  window.addEventListener('resize',syncBodyClearance)
  if(autoRefresh)refreshJobs()
}
