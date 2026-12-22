import {createServer} from 'node:http'
import {readFileSync} from 'node:fs'
import {join} from 'node:path'
import {desk} from './queue.js'
import {createJobManager} from './jobs.js'
import {createRepoManager} from './repos.js'
import {privateReader,privateWriter} from './private.js'

const port=Number(process.env.PORT||4318)
const local='http://127.0.0.1:'+port
const localOrigins=new Set([local,'http://localhost:'+port])
const publicUrl=process.env.PUBLIC_URL?new URL(process.env.PUBLIC_URL):null
const publicOrigin=publicUrl?publicUrl.origin:local
// OpenClaw Portals rewrites Host to localhost:PORT while preserving the browser Origin,
// and may allocate ephemeral ports on the same Tailscale/public hostname across sessions.
const hosts=new Set(['127.0.0.1:'+port,'localhost:'+port,...(publicUrl?[publicUrl.host]:[])])
function isAllowedHost(rawHost){
  if(!rawHost)return false
  if(hosts.has(rawHost))return true
  if(!publicUrl)return false
  const hostOnly=String(rawHost).replace(/:\d+$/,'').toLowerCase()
  return hostOnly===publicUrl.hostname.toLowerCase()
}
function isAllowedOrigin(rawOrigin){
  if(!rawOrigin)return false
  if(localOrigins.has(rawOrigin))return true
  if(!publicUrl)return false
  try{
    const parsed=new URL(rawOrigin)
    return parsed.protocol===publicUrl.protocol&&parsed.hostname.toLowerCase()===publicUrl.hostname.toLowerCase()
  }catch{
    return false
  }
}
const dir=process.env.CLAWBACK_DIR||'.data/clawback'
const privateRepo=process.env.CLAWBACK_PRIVATE_REPO
// Operator configuration only. No Gateway credentials or commands in the desk.
const control=new URL(process.env.CLAWBACK_CONTROL_URL||'http://127.0.0.1:18789/')
if(control.protocol!=='https:'&&!(control.protocol==='http:'&&['127.0.0.1','localhost','[::1]'].includes(control.hostname))
  ||control.username||control.password||control.search||control.hash)throw Error('Use a token-free HTTPS or loopback Control UI URL.')
const controlBase=control.pathname.replace(/\/?$/,'')
control.pathname=controlBase+'/new'
const newSession=control.href
const chatControl=new URL(control.href)
chatControl.pathname=controlBase+'/chat'
const chatBase=chatControl.href
const reader=privateRepo?await privateReader(privateRepo):undefined
const writer=privateRepo&&process.env.CLAWBACK_SANDBOX_WRITE==='1'?await privateWriter(privateRepo):null
const actor={id:process.env.CLAWBACK_ACTOR_ID||'local-maintainer',role:'maintainer',mode:'standalone'}

const repoMgr=await createRepoManager(dir,{actor,privateRepo,adapters:privateRepo?{reader,writer}:null})
const jobs=createJobManager()
let sandbox,practice,running,draftRunning

const files=new Map([['/',['desk.html','text/html']],['/openclaw-theme.css',['openclaw-theme.css','text/css']],['/desk.css',['desk.css','text/css']],['/theme.js',['theme.js','text/javascript']],['/mobile.js',['mobile.js','text/javascript']],['/workflow.js',['workflow.js','text/javascript']],['/editor.js',['editor.js','text/javascript']],['/view.js',['view.js','text/javascript']]])
for(const name of ['choices','impact','dashboard','brief','recall','followup','advice-ui','log','model-picker','jobs-ui','help'])files.set('/'+name+'.js',[name+'.js','text/javascript'])
files.set('/dashboard.css',['dashboard.css','text/css'])
const guideImages=new Set([
  '01-inbox-multirepo.png',
  '02-case-desk-decision.png',
  '03-openshell-verification.png',
  '04-followup-pr-handoff.png',
  '05-activity-log.png',
  '06-settings-repos-models.png',
  '07-settings-openshell-themes.png'
])

function clipTitle(text,max=56){
  const s=String(text||'').trim().replace(/\s+/g,' ')
  if(s.length<=max)return s
  const cut=s.slice(0,max)
  const sp=cut.lastIndexOf(' ')
  return (sp>max*0.5?cut.slice(0,sp):cut).replace(/[,:;.-]+$/,'')+'…'
}

function describeTask(path,input,db){
  const repo=db.list().settings?.connectedRepo?.repo||repoMgr.activeRepo()||''
  if(path==='/case/advise'){
    const g=db.list().groups.find(x=>x.id===input?.id)
    return {kind:'advise',repo,title:'OpenClaw closure plan · '+(g?clipTitle(g.question):'case'),href:g?'#group/'+g.id:'#home'}
  }
  if(path==='/thread/advise'){
    return {kind:'advise',repo,title:'OpenClaw advice · #'+(String(input?.key||'').split('#').pop()||'thread'),href:input?.key?'#case/'+encodeURIComponent(input.key):'#home'}
  }
  if(path==='/case/evaluate'){
    const g=db.list().groups.find(x=>x.id===input?.id)
    return {kind:'evaluate',repo,title:'Evaluate policy · '+clipTitle(input?.policy||g?.question||'case',48),href:g?'#group/'+g.id:'#home'}
  }
  if(path==='/case/expand'||path==='/thread/expand'){
    return {kind:'expand',repo,title:'Expand related threads',href:'#home'}
  }
  if(path==='/case/suggest'){
    return {kind:'suggest',repo,title:'Find related cases',href:'#home'}
  }
  if(path==='/inbox/refresh'){
    return {kind:'refresh',repo,title:'Refresh & expand inbox',href:'#home'}
  }
  return {kind:'task',repo,title:'OpenClaw task',href:'#home'}
}

function startBackgroundJob(db,input){
  const kind=String(input?.kind||'')
  const state=db.list()
  const repo=state.settings?.connectedRepo?.repo||state.batch?.repo||repoMgr.activeRepo()||''
  const retryPayload={...input,repo}

  if(kind==='verify'){
    const targetKind=input?.targetKind==='thread'?'thread':'group'
    const targetId=targetKind==='thread'?String(input?.key||''):String(input?.id||'')
    const g=targetKind==='group'?state.groups.find(x=>x.id===targetId):null
    const row=targetKind==='thread'?state.inbox.find(r=>r.packet.key===targetId):null
    const label=targetKind==='group'
      ?(g?clipTitle(g.question,58):'shared case')
      :(row?'#'+row.packet.id+' · '+clipTitle(row.packet.title,48):targetId)
    const href=targetKind==='group'?'#group/'+targetId:'#case/'+encodeURIComponent(targetId)
    return jobs.start(
      {dedupeKey:'verify:'+repo+':'+targetKind+':'+targetId,repo,kind:'verify',title:'Verify against main · '+label,stage:'Checking default branch & PRs…',href,retryPayload},
      async({progress,signal})=>{
        const res=await db.verifyAgainstMain({kind:targetKind,id:input?.id,key:input?.key},{chatBase,progress,signal})
        return {href:res.href||href,summary:res.summary||'Verified against main and updated closure plan.'}
      }
    )
  }

  if(kind==='advise'){
    const targetKind=input?.targetKind==='thread'?'thread':'group'
    if(targetKind==='group'){
      const g=state.groups.find(x=>x.id===input?.id)
      const href=g?'#group/'+g.id:'#home'
      return jobs.start(
        {dedupeKey:'advise:'+repo+':group:'+(input?.id||''),repo,kind:'advise',title:'OpenClaw closure plan · '+(g?clipTitle(g.question):'case'),stage:'Assessing threads & open PRs…',href,retryPayload},
        async({progress,signal})=>{
          const adv=await db.adviseGroupCase({id:input?.id,verification:input?.verification},{progress,signal})
          return {href,summary:adv?.outcome?(adv.outcome+(adv.summary?' — '+adv.summary:'')):(adv?.summary||'Closure plan updated.')}
        }
      )
    }
    const href=input?.key?'#case/'+encodeURIComponent(input.key):'#home'
    return jobs.start(
      {dedupeKey:'advise:'+repo+':thread:'+(input?.key||''),repo,kind:'advise',title:'OpenClaw advice · #'+(String(input?.key||'').split('#').pop()||'thread'),stage:'Checking thread & main branch…',href,retryPayload},
      async({progress,signal})=>{
        const adv=await db.adviseSingleThread({key:input?.key,version:input?.version,verification:input?.verification},{progress,signal})
        return {href,summary:adv?.action?(adv.action+(adv.summary?' — '+adv.summary:'')):(adv?.summary||'Advice updated.')}
      }
    )
  }

  if(kind==='expand'){
    return jobs.start(
      {dedupeKey:'expand:'+repo+':'+(input?.groupId||input?.key||input?.number||''),repo,kind:'expand',title:'Expand related threads',stage:'Scanning cross-references & PRs…',href:'#home',retryPayload},
      async({progress,signal})=>{
        const res=await db.expandSeed(input,{progress,signal})
        return {href:res.groupId?'#group/'+res.groupId:'#home',summary:res.added?'Pulled '+res.added+' related thread(s) ('+res.totalThreads+' total).':(res.message||'No additional related threads found.')}
      }
    )
  }

  if(kind==='refresh'){
    return jobs.start(
      {dedupeKey:'refresh:'+repo,repo,kind:'refresh',title:'Refresh & expand inbox',stage:'Refreshing open threads from GitHub…',href:'#home',retryPayload},
      async({progress,signal})=>{
        const res=await db.refreshInbox({expand:input?.expand!==false},{progress,signal})
        const added=(res.expanded||[]).reduce((sum,x)=>sum+(x.added||0),0)
        return {href:'#home',summary:'Refreshed '+res.refreshed+' thread(s)'+(added?' · pulled '+added+' related':'')+'.'}
      }
    )
  }

  if(kind==='suggest'){
    return jobs.start(
      {dedupeKey:'suggest:'+repo,repo,kind:'suggest',title:'Find related cases',stage:'Scanning ungrouped threads…',href:'#threads',retryPayload},
      async({progress,signal})=>{
        const res=await db.suggestGroups({progress,signal})
        const n=(res.suggestions||[]).length
        return {href:'#threads',summary:n?'Found '+n+' candidate case(s).':'No new multi-thread cases found.'}
      }
    )
  }

  if(kind==='evaluate'){
    const g=state.groups.find(x=>x.id===input?.id)
    const href=g?'#group/'+g.id:'#home'
    return jobs.start(
      {dedupeKey:'evaluate:'+repo+':'+(input?.id||''),repo,kind:'evaluate',title:'Evaluate policy · '+clipTitle(input?.policy||g?.question||'case',48),stage:'Evaluating trade-offs & drafting replies…',href,retryPayload},
      async({progress,signal})=>{
        const res=await db.evaluateCase({id:input?.id,version:input?.version,policy:input?.policy},{progress,signal})
        return {href,summary:'Policy evaluated and added to options.',selectChoice:Number.isInteger(res?.choice)?res.choice:undefined}
      }
    )
  }

  if(kind==='prepare'){
    const keys=(input?.items||[]).map(i=>i.key).sort().join(',')
    return jobs.start(
      {dedupeKey:'prepare:'+repo+':'+keys,repo,kind:'prepare',title:'Compare options · '+clipTitle(input?.focus||'selected threads',48),stage:'Comparing policy options & drafting replies…',href:'#home',retryPayload},
      async({progress,signal})=>{
        const res=await db.prepareCase(input,{progress,signal})
        return {href:res?.id?'#group/'+res.id:'#home',summary:'Prepared options for '+(input?.items?.length||0)+' threads.'}
      }
    )
  }

  throw Error('Unsupported background job kind: '+kind)
}

createServer(async(req,res)=>{
  res.setHeader('Cache-Control','no-store')
  res.setHeader('Content-Security-Policy',"default-src 'self'; base-uri 'none'; form-action 'none'; frame-ancestors 'self' "+(process.env.PUBLIC_URL?publicOrigin.replace(/:\d+$/,'')+':*':""))
  res.setHeader('X-Content-Type-Options','nosniff')
  if(!isAllowedHost(req.headers.host))return res.writeHead(403).end()
  const [url,qs='']=req.url.split('?')
  const params=new URLSearchParams(qs)
  const training=url.startsWith('/practice/')
  const example=url.startsWith('/example/')
  const path=training?url.slice('/practice'.length):example?url.slice('/example'.length):url
  const reqRepo=req.headers['x-clawback-repo']||params.get('repo')||''
  const activeDb=()=>training
    ?(practice??=desk(join(dir,'practice'),{practice:true}))
    :example
      ?(sandbox??=desk(join(dir,'example'),{example:true}))
      :(repoMgr.deskForRepo(reqRepo)||repoMgr.activeDesk())
  const send=data=>res.writeHead(200,{'Content-Type':'application/json'}).end(JSON.stringify(data))

  try{
    if(req.method==='GET'){
      if(path==='/queue'){
        const db=activeDb()
        if(training)return send({...db.list(),privateRepo})
        return send({
          ...db.list(),
          privateRepo,
          activeRepo:example?'':repoMgr.activeRepo(),
          repos:example?[]:repoMgr.listRepos(),
          pinned:repoMgr.pinned,
          newSession:example?undefined:newSession,
          chatBase:example?undefined:chatBase
        })
      }
      if(path==='/repos'){
        return send({active:repoMgr.activeRepo(),repos:repoMgr.listRepos(),pinned:repoMgr.pinned})
      }
      if(path==='/jobs'){
        return send({jobs:jobs.list({includeDismissed:params.get('all')==='1'})})
      }
      if(path==='/recall'){
        const db=activeDb()
        return send({results:db.recall(params.get('q')||'',{limit:Number(params.get('limit'))||6})})
      }
      if(path==='/log'){
        const db=activeDb()
        return send({
          events:db.getLogs({
            source:params.get('source')||'',
            hideSimulated:params.get('hideSimulated')==='1',
            errorsOnly:params.get('errorsOnly')==='1',
            query:params.get('q')||'',
            limit:Number(params.get('limit'))||150
          })
        })
      }
      if(path==='/models'){
        const db=activeDb()
        return send(await db.getModels({refresh:params.get('refresh')==='1'}))
      }
      if(path==='/custom-theme.css'){
        const db=activeDb()
        return res.writeHead(200,{'Content-Type':'text/css; charset=utf-8'}).end(db.customThemeCss())
      }
      if(path.startsWith('/guide/')){
        const imgName=path.slice('/guide/'.length)
        if(!guideImages.has(imgName))return res.writeHead(404).end()
        return res.writeHead(200,{'Content-Type':'image/png'}).end(readFileSync(new URL('guide/'+imgName,import.meta.url)))
      }
      const file=files.get(path)
      if(!file)return res.writeHead(404).end()
      return res.writeHead(200,{'Content-Type':file[1]+'; charset=utf-8'}).end(readFileSync(new URL(file[0],import.meta.url)))
    }

    if(req.method!=='POST'||!isAllowedOrigin(req.headers.origin)||req.headers['content-type']!=='application/json')return res.writeHead(403).end()
    if(training&&!['/case/draft','/case/record','/case/evaluate','/case/redraft','/case/option','/decision/mark','/decision/apply-followup','/recall','/settings','/theme/import'].includes(path))return res.writeHead(404).end()
    const db=training?practice:example?sandbox:(repoMgr.deskForRepo(reqRepo)||repoMgr.activeDesk())
    if(!db)throw Error('Open the example before saving.')
    const budget=path.startsWith('/case/')?db.caseBudget():16000
    let raw=''
    req.setEncoding('utf8')
    for await(const chunk of req){raw+=chunk;if(raw.length>budget)throw Error('Too large')}
    const input=JSON.parse(raw)

    if(path==='/jobs/dismiss'){
      if(input?.clearDone)return send({cleared:jobs.clearDone(),jobs:jobs.list()})
      return send({ok:jobs.dismiss(String(input?.id||'')),jobs:jobs.list()})
    }
    if(path==='/jobs/cancel'){
      return send({ok:jobs.cancel(String(input?.id||'')),jobs:jobs.list()})
    }
    if(path==='/jobs/retry'){
      if(example||training)throw Error('Background jobs are available on connected repositories.')
      const jobId=String(input?.id||'')
      const payload=jobs.retryPayloadFor(jobId)
      if(!payload)throw Error('This task cannot be retried.')
      jobs.dismiss(jobId)
      const targetDb=payload.repo?repoMgr.deskForRepo(payload.repo)||db:db
      return send(startBackgroundJob(targetDb,payload))
    }
    if(path==='/jobs/run'){
      if(example||training)throw Error('Background jobs are available on connected repositories.')
      const targetDb=input?.repo?repoMgr.deskForRepo(input.repo)||db:db
      return send(startBackgroundJob(targetDb,input))
    }
    if(path==='/repos/add')return send(await repoMgr.addRepo(input?.repo))
    if(path==='/repos/switch')return send(repoMgr.switchRepo(input?.repo))
    if(path==='/repos/remove')return send(repoMgr.removeRepo(input?.repo))

    if(path==='/recall')return send({results:db.recall(input.query||'',{limit:input.limit||6})})
    if(path==='/settings'){
      const updated=db.updateSettings(input)
      if(!example&&!training)repoMgr.syncSharedSetting(input,db)
      return send(updated)
    }
    if(path==='/theme/import')return send(await db.importTheme(input))
    if(path==='/decision/mark')return send(db.markAction(input))
    if(path==='/decision/apply-followup'){
      if(training||example){
        const safe=(input.actions||[]).filter(a=>['mark_resolved','mark_sent','stop_tracking'].includes(a?.intent))
        return send(await db.applyFollowUp({...input,actions:safe}))
      }
      const actCount=Array.isArray(input?.actions)?input.actions.filter(a=>a&&a.intent&&a.intent!=='hold'&&a.intent!=='hold_pr').length:0
      const repo=db.list().settings?.connectedRepo?.repo||repoMgr.activeRepo()||''
      const tracked=actCount>=2?jobs.registerExternal({
        kind:'apply',repo,
        title:'Applying '+actCount+' Follow-up actions on D-'+input.id,
        stage:'Running 1 of '+actCount+'…',
        href:'#followup/'+input.id
      }):null
      try{
        const res=await db.applyFollowUp({...input,progress:msg=>tracked?.progress(msg)})
        tracked?.done({href:'#followup/'+input.id,summary:'Completed '+res.succeeded+' action'+(res.succeeded===1?'':'s')+(res.failed?' ('+res.failed+' failed)':'')+'.'})
        return send(res)
      }catch(err){
        tracked?.fail(err?.message||'Follow-up batch failed.')
        throw err
      }
    }
    if(path==='/case/aside')return send(db.setAside(input))
    if(path==='/case/option')return send(db.addCaseOption(input))

    const DRAFT_PREFILL_PATHS=new Set(['/case/redraft','/thread/draft','/thread/draft-split','/case/draft-split'])
    const task=new Map([
      ['/case/prepare',db.prepareCase],['/case/redraft',db.redraftCase],['/case/evaluate',db.evaluateCase],
      ['/case/suggest',(_,opts)=>db.suggestGroups(opts)],['/case/draft-split',db.draftGroupSplitScope],
      ['/case/advise',db.adviseGroupCase],
      ['/thread/draft',db.draftThread],['/thread/advise',db.adviseSingleThread],['/thread/draft-split',db.draftSplitScope],
      ['/thread/expand',db.expandSeed],['/case/expand',db.expandSeed],['/inbox/refresh',db.refreshInbox]
    ]).get(path)
    if(task){
      const isPrefill=DRAFT_PREFILL_PATHS.has(path)
      if(isPrefill){
        // Supersede any stale inline draft prefill cleanly instead of returning HTTP 409 Conflict.
        if(draftRunning){try{draftRunning.abort()}catch{}}
      }else if(running){
        throw Error('OpenClaw is already preparing a decision. Wait or cancel the current run.')
      }
      const controller=new AbortController()
      if(isPrefill)draftRunning=controller
      else running=controller
      const tracked=!example&&!training&&!isPrefill?jobs.registerExternal(describeTask(path,input,db)):null
      res.on('close',()=>controller.abort())
      res.writeHead(200,{'Content-Type':'application/x-ndjson; charset=utf-8'})
      const emit=data=>res.write(JSON.stringify(data)+'\n')
      try{
        emit({status:'Reading the selected evidence'})
        const options={signal:controller.signal,progress:status=>{tracked?.progress(status);emit({status})}}
        const result=await task(input,options)
        if(tracked){
          const href=result?.groupId?'#group/'+result.groupId:undefined
          const summary=result?.summary||result?.outcome||result?.action||(Array.isArray(result?.clusters)?(result.clusters.length?result.clusters.length+' candidate cluster'+(result.clusters.length===1?'':'s')+' found.':'No shared clusters found.'):'Done.')
          tracked.done({href,summary})
        }
        emit({result})
      }catch(e){
        tracked?.fail(controller.signal.aborted?'Cancelled.':e.message)
        if(!controller.signal.aborted)emit({error:e.message})
      }finally{
        if(isPrefill){if(draftRunning===controller)draftRunning=null}
        else{if(running===controller)running=null}
        res.end()
      }
      return
    }

    if(path==='/case/draft'||path==='/case/record')return send(db.saveCase(input,path==='/case/record'))
    if(path==='/thread/mark')return send(db.markThread(input))
    if(example&&!['/draft','/decision'].includes(path))return res.writeHead(404).end()
    if(path==='/thread/execute')return send(await db.executeThread(input))
    if(path==='/thread/reopen')return send(await db.reopenThread(input))
    if(path==='/thread/reply')return send(await db.replyThread(input))
    if(path==='/thread/split')return send(await db.splitScopeThread(input))
    if(path==='/case/split')return send(await db.splitScopeCase(input))
    if(path==='/review-session')return send(await db.openReviewChat(input,{chatBase}))
    if(path==='/pr-session')return send(await db.openPrSession(input,{chatBase}))
    if(path==='/verify-session')return send(await db.openVerifySession(input,{chatBase}))
    if(path==='/repo/connect'){
      if(!repoMgr.pinned)return send(await repoMgr.addRepo(input?.repo))
      return send(await db.connectRepo(input))
    }
    if(path==='/followup/sync')return send(await db.syncFollowUp({decisionId:input?.decisionId||null,key:input?.key||null}))
    if(path==='/decision/refresh-pr')return send(await db.refreshDecisionPr(input))
    if(path==='/decision/refresh-head')return send(await db.refreshDecisionItemHead(input))
    if(path==='/decision/execute')return send(await db.executeAction(input))
    if(path==='/decision/run')return send(await db.runDecision(input))
    if(path==='/decision/link-pr')return send(await db.linkDecisionPr(input))
    if(path==='/decision/reopen')return send(await db.reopenAction(input))
    if(path==='/case/join')return send(db.joinCase(input))
    if(path==='/scan')return send(await db.load(input))
    if(path==='/review')return send(await db.review(input))
    if(path==='/draft')return send(db.draft(input))
    if(path==='/decision')return send(await db.record(input))
    if(path==='/reconcile')return send(await db.reconcile(input))
    res.writeHead(404).end()
  }catch(e){res.writeHead(409).end(e.message)}
}).listen(port,'127.0.0.1',()=>{
  console.log(local)
  const first=repoMgr.activeDesk()
  first.hydratePrStats?.().catch(()=>{})
  first.getModels?.().catch(()=>{})
})

// Periodic automatic author-reply & linked-PR check across all connected repos.
let syncBusy=false
const syncTimer=setInterval(async()=>{
  if(syncBusy)return
  syncBusy=true
  try{
    for(const db of repoMgr.allDesks()){
      const cur=db.list()
      const hours=cur.settings?.replySyncIntervalHours??12
      if(!hours||hours<=0)continue
      const hasOpen=cur.followUp.length>0||cur.groupHistory.some(e=>e.buckets?.waiting?.length>0)
      if(!hasOpen)continue
      const last=cur.settings?.lastReplySyncAt?Date.parse(cur.settings.lastReplySyncAt):0
      if(last&&Date.now()-last<hours*3600_000)continue
      await db.syncFollowUp().catch(()=>{})
    }
  }catch{}finally{syncBusy=false}
},60_000)
syncTimer.unref?.()
