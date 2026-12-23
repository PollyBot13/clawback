// Multi-repository registry & isolated per-repo SQLite desk pool.
// Zero-loss migration: existing root `<dataDir>/queue.sqlite` stays in place as `dbDir: '.'`,
// while every additional repository gets its own isolated `<dataDir>/repos/<owner>__<repo>/queue.sqlite`.
import {existsSync,mkdirSync,readFileSync,renameSync,writeFileSync} from 'node:fs'
import {join} from 'node:path'
import {desk} from './queue.js'
import {normalizeRepoRef,verifyRepoAccess} from './private.js'

const REGISTRY_FILE='repos.json'

function repoKey(repo){
  return String(repo||'').trim().toLowerCase()
}

function repoSlug(repo){
  return repoKey(repo).replace(/[^a-z0-9._-]+/g,'__')
}

function followUpCount(state){
  const openGroups=(state.groupHistory||[]).filter(e=>e.pending?.length).length
  const openThreads=(state.followUp||[]).length
  return openGroups+openThreads
}

function inboxCount(state){
  return (state.groups||[]).length+(state.inbox||[]).length
}

export async function createRepoManager(dataDir,{actor,privateRepo=null,allowLiveWrites,adapters=null,readApi,writeApi}={}){
  // Single-repo pinned mode (CLAWBACK_PRIVATE_REPO): preserves strict pinned isolation!
  if(privateRepo){
    const dbDir=join(dataDir,'private',...privateRepo.split('/'))
    const db=desk(dbDir,{adapters:adapters||undefined,actor,privateRepo,allowLiveWrites})
    return {
      pinned:true,
      activeRepo:()=>privateRepo,
      activeDesk:()=>db,
      deskForRepo:repo=>!repo||repoKey(repo)===repoKey(privateRepo)?db:null,
      listRepos:()=>{
        const s=db.list()
        return [{
          repo:privateRepo,
          defaultBranch:s.settings?.connectedRepo?.defaultBranch||'main',
          liveWrite:Boolean(s.sandboxWrite&&!s.trainingMode),
          trainingMode:Boolean(s.trainingMode),
          inboxCount:inboxCount(s),
          followUpCount:followUpCount(s),
          decisionsCount:(s.groupHistory||[]).length+(s.history||[]).length,
          active:true,
          pinned:true
        }]
      },
      addRepo:async()=>{throw Error('This portal is pinned to '+privateRepo+'. Use the main Clawback portal for multi-repository management.')},
      switchRepo:()=>{throw Error('This portal is pinned to '+privateRepo+'.')},
      removeRepo:()=>{throw Error('This portal is pinned to '+privateRepo+'.')},
      syncSharedSetting:()=>{},
      allDesks:()=>[db],
      close:()=>db.close()
    }
  }

  mkdirSync(dataDir,{recursive:true})
  const regPath=join(dataDir,REGISTRY_FILE)
  const desks=new Map() // dbDir -> desk instance
  let registry={active:'',repos:[]}

  function saveRegistry(){
    const tmp=regPath+'.tmp'
    writeFileSync(tmp,JSON.stringify(registry,null,2))
    renameSync(tmp,regPath)
  }

  function loadRegistry(){
    if(!existsSync(regPath))return false
    try{
      const parsed=JSON.parse(readFileSync(regPath,'utf8'))
      if(parsed&&Array.isArray(parsed.repos)){
        registry={
          active:typeof parsed.active==='string'?parsed.active:'',
          repos:parsed.repos.filter(r=>r&&typeof r.repo==='string'&&typeof r.dbDir==='string')
        }
        return true
      }
    }catch{}
    return false
  }

  function openDesk(dbDir){
    if(desks.has(dbDir))return desks.get(dbDir)
    const fullDir=dbDir==='.'?dataDir:join(dataDir,dbDir)
    const db=desk(fullDir,{adapters:adapters||undefined,actor})
    desks.set(dbDir,db)
    return db
  }

  // Boot & zero-loss auto-migration of existing single-repo root SQLite DB!
  const hadRegistry=loadRegistry()
  if(!hadRegistry){
    const rootDb=openDesk('.')
    await rootDb.restoreConnection?.({readApi,writeApi})
    const st=rootDb.list()
    const existingRepo=st.settings?.connectedRepo?.repo||st.batch?.repo||''
    if(existingRepo){
      registry={
        active:existingRepo,
        repos:[{
          repo:existingRepo,
          dbDir:'.',
          defaultBranch:st.settings?.connectedRepo?.defaultBranch||'main',
          permissions:st.settings?.connectedRepo?.permissions||{push:false},
          addedAt:new Date().toISOString()
        }]
      }
      saveRegistry()
    }
  }else{
    for(const entry of registry.repos){
      const db=openDesk(entry.dbDir)
      await db.restoreConnection?.({readApi,writeApi})
    }
    if(registry.repos.length&&!registry.repos.some(r=>repoKey(r.repo)===repoKey(registry.active))){
      registry.active=registry.repos[0].repo
      saveRegistry()
    }
  }

  function findEntry(repo){
    if(!repo)return null
    const k=repoKey(repo)
    return registry.repos.find(r=>repoKey(r.repo)===k)||null
  }

  function activeEntry(){
    return findEntry(registry.active)||registry.repos[0]||null
  }

  function activeDesk(){
    const entry=activeEntry()
    return openDesk(entry?entry.dbDir:'.')
  }

  function deskForRepo(repo){
    if(!repo)return activeDesk()
    const entry=findEntry(repo)
    if(!entry)return null
    return openDesk(entry.dbDir)
  }

  function listRepos(){
    const curKey=repoKey(activeEntry()?.repo||'')
    return registry.repos.map(entry=>{
      const db=openDesk(entry.dbDir)
      const s=db.list()
      return {
        repo:entry.repo,
        defaultBranch:s.settings?.connectedRepo?.defaultBranch||entry.defaultBranch||'main',
        liveWrite:Boolean(s.sandboxWrite&&!s.trainingMode),
        trainingMode:Boolean(s.trainingMode),
        inboxCount:inboxCount(s),
        followUpCount:followUpCount(s),
        decisionsCount:(s.groupHistory||[]).length+(s.history||[]).length,
        active:repoKey(entry.repo)===curKey,
        pinned:false
      }
    })
  }

  // Shared UI preferences (theme, AI model & review agent) stay consistent across connected repos.
  function syncSharedSetting(patch,sourceDesk){
    const shared={}
    if(patch.model!==undefined)shared.model=patch.model
    if(patch.reviewAgent!==undefined)shared.reviewAgent=patch.reviewAgent
    if(patch.theme!==undefined)shared.theme=patch.theme
    if(patch.themeMode!==undefined)shared.themeMode=patch.themeMode
    if(patch.clearCustomTheme)shared.clearCustomTheme=true
    if(!Object.keys(shared).length)return
    for(const db of desks.values()){
      if(db===sourceDesk)continue
      try{db.updateSettings(shared)}catch{}
    }
  }

  async function addRepo(repoInput){
    const normalized=normalizeRepoRef(repoInput)
    const existing=findEntry(normalized)
    if(existing){
      registry.active=existing.repo
      saveRegistry()
      const db=openDesk(existing.dbDir)
      const res=await db.connectRepo({repo:existing.repo},{readApi,writeApi})
      existing.defaultBranch=res.connected.defaultBranch||'main'
      existing.permissions=res.connected.permissions||{push:false}
      saveRegistry()
      return {...res,active:existing.repo,repos:listRepos(),created:false}
    }

    // Verify repo access BEFORE creating a new isolated DB directory so typos leave zero empty folders!
    const verified=await verifyRepoAccess(normalized,readApi)
    const canonical=verified.repo
    const alreadyCanonical=findEntry(canonical)
    if(alreadyCanonical){
      registry.active=alreadyCanonical.repo
      saveRegistry()
      const db=openDesk(alreadyCanonical.dbDir)
      const res=await db.connectRepo({repo:canonical},{readApi,writeApi})
      return {...res,active:alreadyCanonical.repo,repos:listRepos(),created:false}
    }

    // Use root '.' only if no repo has ever been registered and root has no batch/cases yet.
    const prevDesk=registry.repos.length?activeDesk():null
    const prevSettings=prevDesk?.getSettings?.()||null
    const dbDir=registry.repos.length===0?'.':join('repos',repoSlug(canonical))
    const db=openDesk(dbDir)
    const res=await db.connectRepo({repo:canonical},{readApi,writeApi})
    if(prevSettings){
      const inherit={}
      if(prevSettings.model)inherit.model=prevSettings.model
      if(prevSettings.reviewAgent)inherit.reviewAgent=prevSettings.reviewAgent
      if(prevSettings.theme&&prevSettings.theme!=='custom')inherit.theme=prevSettings.theme
      if(prevSettings.themeMode)inherit.themeMode=prevSettings.themeMode
      if(Object.keys(inherit).length){
        try{db.updateSettings(inherit)}catch{}
      }
    }
    registry.repos.push({
      repo:canonical,
      dbDir,
      defaultBranch:res.connected.defaultBranch||'main',
      permissions:res.connected.permissions||{push:false},
      addedAt:new Date().toISOString()
    })
    registry.active=canonical
    saveRegistry()
    return {...res,active:canonical,repos:listRepos(),created:true}
  }

  function switchRepo(repoInput){
    const entry=findEntry(repoInput)
    if(!entry)throw Error('Repository '+repoInput+' is not connected. Add it in Settings first.')
    registry.active=entry.repo
    saveRegistry()
    return {active:entry.repo,repos:listRepos()}
  }

  function removeRepo(repoInput){
    const entry=findEntry(repoInput)
    if(!entry)throw Error('Repository not found.')
    if(registry.repos.length<=1)throw Error('Keep at least one repository connected.')
    registry.repos=registry.repos.filter(r=>repoKey(r.repo)!==repoKey(entry.repo))
    if(repoKey(registry.active)===repoKey(entry.repo)){
      registry.active=registry.repos[0]?.repo||''
    }
    saveRegistry()
    return {active:registry.active,repos:listRepos()}
  }

  function allDesks(){
    return registry.repos.length
      ?registry.repos.map(e=>openDesk(e.dbDir))
      :[openDesk('.')]
  }

  function close(){
    for(const db of desks.values())db.close()
    desks.clear()
  }

  return {
    pinned:false,
    activeRepo:()=>activeEntry()?.repo||'',
    activeDesk,
    deskForRepo,
    listRepos,
    addRepo,
    switchRepo,
    removeRepo,
    syncSharedSetting,
    allDesks,
    close
  }
}
