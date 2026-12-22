// Server-side background job manager for lengthy OpenClaw turns (Verify against main,
// Advice, Expand related threads, Evaluate policy, Refresh & expand, Suggest cases).
// Jobs survive client navigation across tabs, cases, and repos, and expose clickable links on completion.

const MAX_HISTORY=40

export function createJobManager(){
  const jobs=[]
  const controllers=new Map()
  let seq=0

  function prune(){
    while(jobs.length>MAX_HISTORY){
      const idx=jobs.findIndex(j=>j.status!=='running')
      if(idx<0)break
      jobs.splice(idx,1)
    }
  }

  function snapshot(j){
    return {
      id:j.id,
      repo:j.repo||'',
      kind:j.kind,
      title:j.title,
      status:j.status,
      stage:j.stage||'',
      href:j.href||'',
      external:Boolean(j.external),
      startedAt:j.startedAt,
      finishedAt:j.finishedAt||null,
      durationMs:j.finishedAt?Math.max(0,Date.parse(j.finishedAt)-Date.parse(j.startedAt)):Math.max(0,Date.now()-Date.parse(j.startedAt)),
      summary:j.summary||'',
      error:j.error||'',
      dismissed:Boolean(j.dismissed),
      canRetry:Boolean(j.retryPayload),
      ...(Number.isInteger(j.selectChoice)?{selectChoice:j.selectChoice}:{}),
      ...(j.sourceKey?{sourceKey:j.sourceKey}:{})
    }
  }

  function findRunning(dedupeKey){
    if(!dedupeKey)return null
    return jobs.find(j=>j.status==='running'&&j.dedupeKey===dedupeKey)||null
  }

  function start(meta,fn){
    const existing=findRunning(meta.dedupeKey)
    if(existing)return {job:snapshot(existing),deduped:true}

    const id='job_'+(++seq)+'_'+Date.now().toString(36).slice(-4)
    const job={
      id,
      dedupeKey:meta.dedupeKey||'',
      repo:meta.repo||'',
      kind:meta.kind||'task',
      title:meta.title||'OpenClaw task',
      status:'running',
      stage:meta.stage||'Starting OpenClaw…',
      href:meta.href||'',
      external:Boolean(meta.external),
      startedAt:new Date().toISOString(),
      finishedAt:null,
      summary:'',
      error:'',
      dismissed:false,
      retryPayload:meta.retryPayload||null
    }
    const controller=new AbortController()
    controllers.set(id,controller)
    jobs.unshift(job)
    prune()

    const progress=stage=>{
      if(typeof stage==='string'&&stage.trim()&&job.status==='running'){
        job.stage=stage.trim().slice(0,160)
      }
    }

    ;(async()=>{
      try{
        const out=await fn({progress,signal:controller.signal,job})
        if(controller.signal.aborted){
          job.status='error'
          job.error='Cancelled.'
          job.stage='Cancelled'
        }else{
          job.status='done'
          job.stage='Complete'
          if(out&&typeof out==='object'){
            if(typeof out.href==='string'&&out.href)job.href=out.href
            if(typeof out.summary==='string'&&out.summary)job.summary=out.summary.slice(0,240)
            if(typeof out.title==='string'&&out.title)job.title=out.title.slice(0,140)
            if(typeof out.external==='boolean')job.external=out.external
            if(Number.isInteger(out.selectChoice))job.selectChoice=out.selectChoice
            if(typeof out.sourceKey==='string'&&out.sourceKey)job.sourceKey=out.sourceKey
          }
        }
      }catch(err){
        job.status='error'
        job.error=controller.signal.aborted?'Cancelled.':(err?.message||'Task failed.')
        job.stage=controller.signal.aborted?'Cancelled':'Failed'
      }finally{
        job.finishedAt=new Date().toISOString()
        controllers.delete(id)
      }
    })()

    return {job:snapshot(job),deduped:false}
  }

  function registerExternal(meta){
    const id='job_'+(++seq)+'_'+Date.now().toString(36).slice(-4)
    const job={
      id,
      dedupeKey:meta.dedupeKey||'',
      repo:meta.repo||'',
      kind:meta.kind||'task',
      title:meta.title||'OpenClaw task',
      status:'running',
      stage:meta.stage||'Starting OpenClaw…',
      href:meta.href||'',
      external:Boolean(meta.external),
      startedAt:new Date().toISOString(),
      finishedAt:null,
      summary:'',
      error:'',
      dismissed:false,
      retryPayload:meta.retryPayload||null
    }
    jobs.unshift(job)
    prune()
    return {
      id,
      progress(stage){if(typeof stage==='string'&&stage.trim()&&job.status==='running')job.stage=stage.trim().slice(0,160)},
      done(patch={}){
        job.status='done'
        job.stage='Complete'
        job.finishedAt=new Date().toISOString()
        if(patch.href)job.href=patch.href
        if(patch.summary)job.summary=String(patch.summary).slice(0,240)
        if(patch.title)job.title=String(patch.title).slice(0,140)
      },
      fail(msg){
        job.status='error'
        job.stage='Failed'
        job.error=String(msg||'Task failed.').slice(0,240)
        job.finishedAt=new Date().toISOString()
      }
    }
  }

  function cancel(id){
    const ctrl=controllers.get(id)
    if(!ctrl)return false
    ctrl.abort()
    return true
  }

  function dismiss(id){
    const j=jobs.find(x=>x.id===id)
    if(!j||j.status==='running')return false
    j.dismissed=true
    return true
  }

  function clearDone(){
    let cleared=0
    for(const j of jobs){
      if(j.status!=='running'&&!j.dismissed){
        j.dismissed=true
        cleared++
      }
    }
    return cleared
  }

  function list({includeDismissed=false}={}){
    return jobs
      .filter(j=>includeDismissed||!j.dismissed)
      .map(snapshot)
  }

  function retryPayloadFor(id){
    const j=jobs.find(x=>x.id===id)
    if(!j||j.status!=='error'||!j.retryPayload)return null
    return structuredClone(j.retryPayload)
  }

  return {start,registerExternal,cancel,dismiss,clearDone,list,retryPayloadFor}
}
