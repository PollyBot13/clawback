import {caseBook,membership} from './cases.js'
import {defaultModel,defaultReviewAgent,defaultVerifyAgent,discoverModels as discoverOpenClawModels,normalizeModelRef,resolveDefaultReviewAgent,runVerifyTurn,seedReviewSession} from './consult.js'
import {buildCustomThemeCss,importTweakcnTheme} from './custom-theme.js'
import {adviseCase,adviseThread,classifyThreadForCase,draftGroupSplit,draftSplit,draftThread as draftSingleThread,filterExpandedCluster,fingerprint} from './deliberation.js'
import {executeGroupSplitScope,executeSingleThread,executeSplitScope,markSingleThread,reopenSingleThread,replySingleThread,syncFollowUpReplies} from './execute.js'
import {collectOpenShellTelemetry,createVerificationExecutionId,OPENSHELL_VERIFY_PRESET,prepareOpenShellVerification} from './openshell.js'

const TRUSTED_SANDBOX_TELEMETRY=Symbol('clawback.trustedSandboxTelemetry')
import {practiceRows} from './practice.js'
import {exampleRows} from './example.js'
import {normalizeRepoRef,privateWriter,repoReader,verifyRepoAccess} from './private.js'
import {recallDecisions,recallForGroup,recallForThread} from './recall.js'
import {sqliteStore} from './store.js'
import {checkAgainstMain,checkLead,checkPatch,discoverRelated,github,hydratePackets,readPatch,samePatch,scan,verifyIssue} from './evidence.js'
import {closeReasons,groupRestrictions,leads,pending,prompts,protections,slot,verdicts} from './workflow.js'

export {scan,orders} from './evidence.js'
export const DEFAULT_VERIFICATION_PROMPT='Verify this issue or PR against the current default branch (main). Check whether the reported problem still reproduces, whether recent commits on main already fixed or superseded it, and whether any referenced PR cleanly applies and covers the need. Use the appropriate test suite, local run, or isolated test environment for this repository without pushing, merging, or posting to GitHub. End with a concise report: Checked commit, Reproduces (yes/no/inconclusive), Key evidence, and Recommended outcome.'
export const actions=Object.keys(prompts).filter(action=>action!=='Other outcome')
const now=()=>new Date().toISOString()
const sourceList=p=>[p.url,...p.comments.map(c=>c.url)]
const clean=value=>typeof value==='string'?value.trim():''
function clipLabel(value,max=72){
  const s=clean(value).replace(/\s+/g,' ')
  if(s.length<=max)return s
  const cut=s.slice(0,max)
  const sp=cut.lastIndexOf(' ')
  return (sp>max*0.55?cut.slice(0,sp):cut).replace(/[,:;.\-–—]+$/,'')+'…'
}
function required(value,label){
  const s=clean(value)
  if(!s || s.length>3000)throw Error('Provide '+label+' (1–3,000 characters).')
  return s
}
function snapshot({packet,decision,proposal,advice,verification,draft,drafts,version,receipt,execution}){
  return {packet,decision,proposal,advice,verification,draft,drafts,version,receipt,execution}
}
function normalizePlan(row,input,final){
  const {packet:p}=row
  const {action,category,verdict,pr,head}=input
  const human=input.maintainer===true
  if(!actions.includes(action)&&!(human&&action==='Other outcome'))throw Error('Choose an outcome.')
  const warnings=[]
  function advise(message){
    if(!human)throw Error(message)
    warnings.push(message)
  }
  function detail(value,label){
    if(clean(value))return required(value,label)
    if(final)advise('Provide '+label+'.')
    return ''
  }
  if(p.type==='PR'&&!['Keep open','Request evidence'].includes(action)&&!human)throw Error('Standalone PRs can only stay open or receive a local question.')
  const rawReason=clean(input.reason)||(human&&action==='Propose closure'?clean(input.reply):'')
  const reason=detail(rawReason,'a rationale')
  const plan={action,reason}
  if(human)plan.warnings=warnings
  if(action==='Propose closure'){
    if(protections(p).length)advise('Protected issue needs separate review. '+protections(p).join(' · ')+'.')
    if(!Object.hasOwn(closeReasons,category))throw Error('Select why you would close the issue.')
    plan.category=category
    const linkRequired=human?['Fixed on main','Duplicate'].includes(category):!['Not planned','Other'].includes(category)
    if(final&&linkRequired&&!clean(input.evidence))advise('Provide a supporting link before treating this as verified.')
    if(clean(input.evidence)){
      const evidence=required(input.evidence,'a supporting link')
      const url=URL.parse(evidence)
      if(url?.username||url?.password)throw Error('Remove credentials from the link.')
      if(!url||url.origin!=='https://github.com'||url.search||!url.pathname.startsWith('/'+p.repo+'/')){
        advise('Not a GitHub citation for this repository. Saved as plain text, not evidence.')
        plan.referenceNote=evidence
      }else if(category==='Fixed on main'&&!/^commit\/[a-f0-9]{40}$/.test(url.pathname.slice(p.repo.length+2))){
        advise('Link the exact default-branch commit you checked.')
        plan.referenceNote=evidence
      }else if(category==='Duplicate'&&(!/^issues\/\d+$/.test(url.pathname.slice(p.repo.length+2))||Number(url.pathname.split('/').pop())===p.id)){
        advise('Link a different issue in this repository.')
        plan.referenceNote=evidence
      }else plan.evidence=url.href
    }
  }else if(action==='Review patch'){
    checkLead(p,pr)
    if(!Object.hasOwn(verdicts,verdict)||typeof head!=='string'||!/^[a-f0-9]{40}$/.test(head))throw Error('Inspect the patch and select a finding.')
    Object.assign(plan,{verdict,pr,head})
    if(input.base)plan.base=input.base
  }
  // An old recommendation may be useful context, never a default for another action.
  const comparable=s=>clean(s).replace(/\s+/g,' ').toLowerCase()
  for(const other of [row.proposal,row.decision,row.draft,...Object.values(row.drafts||{})]){
    if(!other||slot(other)===slot(plan))continue
    // A previous beta proposal may have accidentally copied the original
    // recommendation. Its text is still valid for the original action.
    if(other===row.decision && other.action==='Propose closure' && !other.category
      && row.proposal?.reason===other.reason && row.proposal.action===action)continue
    if((reason&&comparable(reason)===comparable(other.reason))||
      (clean(input.reply)&&comparable(input.reply)===comparable(other.reply))){
      advise('Write a new rationale or reply for this outcome. The text belongs to a different choice.')
      break
    }
  }
  if(action==='Other outcome'){
    if(clean(input.reply))plan.reply=required(input.reply,'a draft reply')
  }else if(action==='Propose closure'||action==='Request evidence'||verdict==='Needs changes'){
    plan.reply=detail(input.reply,'the exact draft message')
  }
  if(action==='Propose closure'){
    if(final&&category==='Fixed on main'&&/\b(not fixed|unfixed|still (?:broken|fails?|reproduces?)|not (?:yet )?(?:verified|tested)|keep (?:this |it )?open)\b/i.test(reason+' '+plan.reply)){
      advise('This conflicts with “Fixed on main”. The reported behavior remains unverified.')
    }
    plan.next=category==='Fixed on main'?'Review the behavior check and unsent reply. The commit alone does not prove a fix.':
      category==='Duplicate'?'Confirm the other tracker covers this entire need before posting the draft.':'Review the unsent closure proposal'
  }else{
    plan.next=detail(input.next,'the next check')
    plan.due=clean(input.due)
    if(final&&(!/^\d{4}-\d\d-\d\d$/.test(plan.due)||!Number.isFinite(Date.parse(plan.due))||new Date(plan.due).toISOString().slice(0,10)!==plan.due)){
      if(plan.due)throw Error('Choose a valid date.')
      advise('Set a follow-up date.')
    }
  }
  return plan
}
async function checkClosure(p,plan,get){
  const root='repos/'+p.repo
  if(plan.category==='Fixed on main'){
    const {default_branch}=await get(root)
    const {sha}=await get(root+'/commits/'+encodeURIComponent(default_branch))
    if(new URL(plan.evidence).pathname!=='/'+p.repo+'/commit/'+sha){
      throw Error('The cited commit is not the current default branch tip. Recheck the behavior on '+sha+'.')
    }
    return {branch:default_branch,sha}
  }
  if(plan.category==='Duplicate'){
    const path=new URL(plan.evidence).pathname
    const id=Number(path.split('/').pop())
    if(!Number.isSafeInteger(id)||path!=='/'+p.repo+'/issues/'+id)throw Error('Choose an issue in this repository.')
    const issue=await get(root+'/issues/'+id)
    if(issue.pull_request||issue.state!=='open'||issue.number!==id)throw Error('Choose an open issue as the canonical tracker.')
    return {id,title:issue.title}
  }
}

export function desk(dir,{practice=false,example=practice,reader,writer,privateRepo,allowLiveWrites,store:customStore,actor,adapters}={}){
  const initialReader=adapters?.reader??reader??github
  const initialWriter=adapters?.writer??writer??null
  const canWrite=privateRepo?(allowLiveWrites!==undefined?Boolean(allowLiveWrites):Boolean(initialWriter)):true
  const modelDiscovery=adapters?.discoverModels??discoverOpenClawModels
  const hasCustomDiscovery=Boolean(adapters?.discoverModels)
  if(privateRepo&&initialReader===github)throw Error('Private reader unavailable.')
  const store=customStore||sqliteStore(dir)
  const resolvedActor=actor||{id:'local-maintainer',role:'maintainer',mode:'standalone'}
  let activeReader=initialReader
  let activeWriter=initialWriter
  const VALID_SYNC_HOURS=new Set([0,1,6,12,24])
  const VALID_THEMES=new Set(['claw','knot','dash','custom'])
  const VALID_MODES=new Set(['dark','light','system'])
  const readSetting=(key,fallback=null)=>store.getSetting(key,fallback)
  const writeSetting=(key,value)=>store.setSetting(key,value)
  function logEvent(entry){
    if(example||!store.appendLog)return null
    try{
      return store.appendLog({mode:isTrainingMode()?'dry_run':'live',...entry})
    }catch{return null}
  }
  const getLogs=(opts={})=>store.listLogs?store.listLogs(opts):[]
  const countLogs=()=>store.countLogs?store.countLogs():0
  function getConnectedRepo(){
    return readSetting('connectedRepo',privateRepo?{repo:privateRepo,private:true,defaultBranch:'main',pinned:true,access:activeWriter?'write':'read-only',permissions:{push:Boolean(activeWriter)}}:null)
  }
  function isTrainingMode(){
    if(example)return false
    if(!canWrite)return true
    const connected=getConnectedRepo()
    if(connected&&!connected.permissions?.push)return true
    return Boolean(readSetting('dryRun',false))
  }
  function effectiveWriter(){
    if(!canWrite||isTrainingMode())return null
    return activeWriter
  }
  function activeReviewAgent(){
    return readSetting('reviewAgent','')||resolveDefaultReviewAgent()
  }
  function activeVerifyAgent(){
    const envVerify=typeof process.env.CLAWBACK_VERIFY_AGENT==='string'?process.env.CLAWBACK_VERIFY_AGENT.trim():''
    return readSetting('verificationAgent','')||envVerify||activeReviewAgent()
  }
  function getSettings(){
    const customTheme=readSetting('customTheme',null)
    const savedTheme=readSetting('theme','claw')
    const theme=savedTheme==='custom'&&!customTheme?'claw':VALID_THEMES.has(savedTheme)?savedTheme:'claw'
    const modeRaw=readSetting('themeMode','dark')
    const themeMode=VALID_MODES.has(modeRaw)?modeRaw:'dark'
    const hoursRaw=readSetting('replySyncIntervalHours',12)
    const replySyncIntervalHours=VALID_SYNC_HOURS.has(hoursRaw)?hoursRaw:12
    const connectedRepo=getConnectedRepo()
    const dryRun=isTrainingMode()
    const model=readSetting('inferenceModel','')
    const verificationPrompt=readSetting('verificationPrompt','')
    const reviewAgent=readSetting('reviewAgent','')
    const effectiveDefaultReview=resolveDefaultReviewAgent()
    const verificationAgent=readSetting('verificationAgent','')
    const effectiveDefaultVerify=(typeof process.env.CLAWBACK_VERIFY_AGENT==='string'&&process.env.CLAWBACK_VERIFY_AGENT.trim())||reviewAgent||effectiveDefaultReview
    return {
      connectedRepo,
      dryRun,
      model,
      reviewAgent,
      defaultReviewAgent:effectiveDefaultReview,
      verificationPrompt,
      defaultVerificationPrompt:DEFAULT_VERIFICATION_PROMPT,
      verificationAgent,
      defaultVerifyAgent:effectiveDefaultVerify,
      openshellSandbox:readSetting('openshellSandbox',''),
      requireOpenShell:Boolean(readSetting('requireOpenShell',true)),
      openshellVerifyPreset:OPENSHELL_VERIFY_PRESET,
      replySyncIntervalHours,
      lastReplySyncAt:readSetting('lastReplySyncAt',null),
      lastReplySyncSummary:readSetting('lastReplySyncSummary',null),
      theme,
      themeMode,
      customTheme:customTheme?{label:customTheme.label,sourceUrl:customTheme.sourceUrl,themeId:customTheme.themeId,importedAt:customTheme.importedAt}:null
    }
  }
  async function getModels({refresh=false,signal}={}){
    const selected=readSetting('inferenceModel','')
    if(example){
      return {models:[],selected:'',defaultModel:null,utilityModel:null,utilityFallbacks:[],envOverride:defaultModel||null,autoResolved:null,autoSource:'openclaw',source:'practice',at:now()}
    }
    const catalog=await modelDiscovery({forceRefresh:Boolean(refresh),signal})
    return {...catalog,selected}
  }
  async function resolveActiveModel(explicitModel,{useMock=false,signal}={}){
    if(explicitModel!==undefined&&explicitModel!==null&&String(explicitModel).trim()){
      return normalizeModelRef(explicitModel,{allowBareLegacy:true})
    }
    const saved=readSetting('inferenceModel','')
    if(saved)return saved
    if(defaultModel)return defaultModel
    if(useMock&&!hasCustomDiscovery)return ''
    try{
      const catalog=await modelDiscovery({forceRefresh:false,signal})
      return catalog?.autoResolved||''
    }catch{return ''}
  }
  function updateSettings(patch={}){
    if(patch.model!==undefined){
      const normalized=normalizeModelRef(patch.model)
      writeSetting('inferenceModel',normalized)
      logEvent({source:'database',action:'Updated AI model to '+(normalized||'Automatic'),target:normalized||'automatic',effect:'executed',status:'ok'})
    }
    if(patch.verificationPrompt!==undefined){
      const rawPrompt=typeof patch.verificationPrompt==='string'?patch.verificationPrompt.trim().slice(0,4000):''
      writeSetting('verificationPrompt',rawPrompt)
      logEvent({source:'database',action:rawPrompt?'Updated custom verification prompt':'Reset verification prompt to default',target:'settings',effect:'executed',status:'ok'})
    }
    if(patch.reviewAgent!==undefined){
      const rawReview=typeof patch.reviewAgent==='string'?patch.reviewAgent.trim():''
      if(rawReview&&!/^[a-z0-9][a-z0-9_-]{0,47}$/i.test(rawReview)){
        throw Error('Review chat agent id must use letters, digits, hyphens, or underscores (1–48 chars).')
      }
      writeSetting('reviewAgent',rawReview)
      const fallbackReview=resolveDefaultReviewAgent()
      logEvent({source:'database',action:rawReview?'Routed review & PR chats to agent '+rawReview:'Reset review & PR chat agent to default ('+fallbackReview+')',target:rawReview||fallbackReview,effect:'executed',status:'ok'})
    }
    if(patch.verificationAgent!==undefined){
      const rawAgent=typeof patch.verificationAgent==='string'?patch.verificationAgent.trim():''
      if(rawAgent&&!/^[a-z0-9][a-z0-9_-]{0,47}$/i.test(rawAgent)){
        throw Error('Verification agent id must use letters, digits, hyphens, or underscores (1–48 chars).')
      }
      writeSetting('verificationAgent',rawAgent)
      const fallbackVerify=readSetting('reviewAgent','')||defaultVerifyAgent
      logEvent({source:'database',action:rawAgent?'Routed verification runs to agent '+rawAgent:'Reset verification agent to default ('+fallbackVerify+')',target:rawAgent||fallbackVerify,effect:'executed',status:'ok'})
    }
    if(patch.openshellSandbox!==undefined){
      const rawSb=typeof patch.openshellSandbox==='string'?patch.openshellSandbox.trim():''
      if(rawSb&&!/^[a-z0-9][a-z0-9._-]{0,63}$/i.test(rawSb)){
        throw Error('OpenShell sandbox name must use letters, digits, dots, hyphens, or underscores (1–64 chars).')
      }
      writeSetting('openshellSandbox',rawSb)
      logEvent({source:'database',action:rawSb?'Bound verification telemetry to OpenShell sandbox '+rawSb:'Cleared explicit OpenShell sandbox binding',target:rawSb||'openshell',effect:'executed',status:'ok'})
    }
    if(patch.requireOpenShell!==undefined){
      const req=Boolean(patch.requireOpenShell)
      writeSetting('requireOpenShell',req)
      logEvent({source:'database',action:req?'Enabled fail-closed OpenShell sandbox requirement for verification':'Disabled mandatory OpenShell sandbox requirement',target:'openshell',effect:'executed',status:'ok'})
    }
    if(patch.replySyncIntervalHours!==undefined){
      const hours=Number(patch.replySyncIntervalHours)
      if(!VALID_SYNC_HOURS.has(hours))throw Error('Choose a valid reply check interval (manual, 1h, 6h, 12h, or 24h).')
      writeSetting('replySyncIntervalHours',hours)
    }
    if(patch.dryRun!==undefined){
      const connected=getConnectedRepo()
      if(!patch.dryRun&&!canWrite){
        throw Error('Live GitHub writes are disabled in read-only pinned mode (restart with --write to enable).')
      }
      if(!patch.dryRun&&connected&&!connected.permissions?.push){
        throw Error('Dry run mode is required for read-only repository '+connected.repo+'.')
      }
      writeSetting('dryRun',Boolean(patch.dryRun))
    }
    if(patch.clearCustomTheme){
      writeSetting('customTheme',null)
      if(readSetting('theme','claw')==='custom')writeSetting('theme','claw')
    }
    if(patch.theme!==undefined){
      if(!VALID_THEMES.has(patch.theme))throw Error('Unsupported OpenClaw theme.')
      if(patch.theme==='custom'&&!readSetting('customTheme',null))throw Error('Import a custom tweakcn theme before selecting Custom.')
      writeSetting('theme',patch.theme)
    }
    if(patch.themeMode!==undefined){
      if(!VALID_MODES.has(patch.themeMode))throw Error('Choose dark, light, or system mode.')
      writeSetting('themeMode',patch.themeMode)
    }
    return getSettings()
  }
  async function connectRepo(input,{readApi,writeApi}={}){
    if(example)throw Error('Switch to the main desk to connect a GitHub repository.')
    const info=await verifyRepoAccess(input?.repo,readApi)
    if(privateRepo&&info.repo.toLowerCase()!==privateRepo.toLowerCase()){
      throw Error('This desk is pinned to '+privateRepo+' for this session.')
    }
    writeSetting('connectedRepo',info)
    if(!info.permissions.push||!canWrite){
      writeSetting('dryRun',true)
      activeWriter=null
      if(!privateRepo)activeReader=await repoReader(info.repo,readApi)
    }else{
      if(input?.dryRun!==undefined)writeSetting('dryRun',Boolean(input.dryRun))
      else writeSetting('dryRun',false)
      if(!privateRepo){
        activeReader=await repoReader(info.repo,readApi)
        activeWriter=await privateWriter(info.repo,{readApi,writeApi,allowPublic:true})
      }else if(!activeWriter&&canWrite){
        activeWriter=await privateWriter(info.repo,{readApi,writeApi,allowPublic:true})
      }
    }
    return {connected:info,sandboxWrite:Boolean(effectiveWriter()),trainingMode:isTrainingMode(),settings:getSettings()}
  }
  async function restoreConnection({readApi,writeApi}={}){
    if(example||privateRepo)return null
    const saved=readSetting('connectedRepo',null)
    if(!saved?.repo)return null
    try{
      activeReader=await repoReader(saved.repo,readApi)
      if(saved.permissions?.push){
        activeWriter=await privateWriter(saved.repo,{readApi,writeApi,allowPublic:true})
      }else{
        activeWriter=null
      }
      return saved
    }catch{
      return null
    }
  }
  async function importTheme(input,fetchImpl=fetch){
    const custom=await importTweakcnTheme(input?.url,fetchImpl)
    writeSetting('customTheme',custom)
    writeSetting('theme','custom')
    return {customTheme:getSettings().customTheme,settings:getSettings()}
  }
  function customThemeCss(){
    return buildCustomThemeCss(readSetting('customTheme',null))
  }
  const read=key=>store.getCase(key)
  function current({key,version}){
    const row=read(key)
    if(!row||row.version!==version)throw Error('Decision changed. Reload before continuing.')
    return row
  }
  function update(row){
    const old=row.version++
    if(!store.updateCaseVersioned(row.packet.key,old,row.version,row))throw Error('Concurrent edit. Reload.')
    return snapshot(row)
  }
  const book=caseBook(store,{update,current,example,practice,actor:resolvedActor})
  if(example&&!store.hasBatch()){
    const rows=practice?practiceRows():exampleRows()
    store.transaction(()=>{
      for(const row of rows)store.insertCase(row.packet.key,row.version,row)
      const batch={repo:rows[0].packet.repo,at:now(),keys:rows.map(r=>r.packet.key)}
      store.insertBatch(batch)
      if(practice){
        const due=new Date(Date.now()+7*86400000).toISOString().slice(0,10)
        for(const g of list().groups){
          const {reason,rows}=g.plans[0]
          book.save({id:g.id,version:0,choice:0,reason,rows,due},true,list,true)
        }
      }
    })
  }
  function list(){
    const batch=store.latestBatch()
    const rows=store.allCases()
    const history=rows.flatMap(r=>[snapshot(r),...r.prior.filter(s=>s.decision).map(s=>({...s,superseded:true}))]).filter(r=>r.decision&&!r.decision.groupId)
      .sort((a,b)=>b.decision.at.localeCompare(a.decision.at))
    const indexed=new Map(rows.map(r=>[r.packet.key,r]))
    const keys=new Set(batch?.keys)
    const open=rows.filter(r=>!r.decision&&r.packet.repo.toLowerCase()===batch?.repo.toLowerCase())
    const {groups,inbox:ungrouped,groupHistory}=book.present(open,indexed)
    const free=new Map(ungrouped.map(r=>[r.packet.key,r]))
    const inbox=[...keys].map(key=>free.get(key)).filter(Boolean)
    const earlier=ungrouped.filter(r=>!keys.has(r.packet.key)&&!r.draft).map(r=>({...snapshot(r),related:r.related}))
    const followUp=rows.filter(r=>r.decision&&!r.decision.groupId&&!r.receipt).map(r=>({...snapshot(r),task:pending(r)}))
      .sort((a,b)=>(a.task.due||'').localeCompare(b.task.due||'')||a.decision.at.localeCompare(b.decision.at))
    const parked=rows.filter(r=>!r.decision&&r.draft&&!batch?.keys.includes(r.packet.key))
    const settings=getSettings()
    const trainingMode=isTrainingMode()
    const state={batch,items:inbox,inbox,history,followUp,parked,groups,groupHistory,earlier,example,practice,privateRepo,
      sandboxWrite:Boolean(effectiveWriter()),trainingMode,repoAccess:settings.connectedRepo?.access||(activeWriter?'write':'read-only'),
      actor:resolvedActor,settings,reviewSessions:readSetting('reviewSessions',{}),prSessions:readSetting('prSessions',{}),
      verifySessions:readSetting('verifySessions',{}),groupVerification:readSetting('groupVerification',{}),
      groupSplits:readSetting('groupSplits',{}),groupAdvice:readSetting('groupAdvice',{}),followupMeta:readSetting('followupMeta',{}),
      logCount:example?0:countLogs()}
    if(groupHistory.length){
      for(const r of inbox){
        const hits=recallForThread(state,r.packet,{limit:2})
        if(hits.length)r.recalled=hits
      }
    }
    return state
  }
  async function load(options,get=activeReader){
    const normalized=typeof options?.repo==='string'&&/^https?:\/\//i.test(options.repo.trim())?normalizeRepoRef(options.repo):options?.repo
    const req=normalized!==options?.repo?{...options,repo:normalized}:options
    if(privateRepo&&String(req.repo||'').toLowerCase()!==privateRepo.toLowerCase())throw Error('This desk is limited to '+privateRepo+'.')
    if(example)throw Error('Use the public desk to scan.')
    const scanOpts=privateRepo?{...req,repo:privateRepo}:req
    const append=Boolean(scanOpts.append)&&!scanOpts.number
    let excludeKeys=scanOpts.excludeKeys||null
    if(append){
      const repoPrefix=String(scanOpts.repo||'').toLowerCase()+'#'
      const known=new Set(
        Array.isArray(excludeKeys)?excludeKeys:excludeKeys?[...excludeKeys]:[]
      )
      for(const {key} of store.allCaseEntries()){
        if(key.toLowerCase().startsWith(repoPrefix))known.add(key.toLowerCase())
      }
      excludeKeys=known
    }
    const packets=await scan({...scanOpts,excludeKeys},get,read)
    store.transaction(()=>{
      for(const p of packets){
        const prev=read(p.key)
        if(prev && prev.packet.updated>=p.updated){
          const hydratePr=p.type==='PR'&&!Number.isFinite(prev.packet.changedFiles)&&Number.isFinite(p.changedFiles)
          const labelsChanged=Array.isArray(p.labels)&&JSON.stringify(prev.packet.labels||[])!==JSON.stringify(p.labels)
          const nextProtected=protections({...prev.packet,labels:p.labels||prev.packet.labels,protected:false}).length>0
          const protectedChanged=Boolean(prev.packet.protected)!==nextProtected
          if(hydratePr||labelsChanged||protectedChanged){
            prev.packet={...prev.packet,...(hydratePr?{changedFiles:p.changedFiles,additions:p.additions,deletions:p.deletions,branch:p.branch,draft:p.draft}:{}),...(labelsChanged?{labels:p.labels}:{}),protected:nextProtected}
            store.updateCaseInPlace(p.key,prev)
          }
          continue
        }
        const data={packet:p,version:(prev?.version||0)+1,prior:prev?[...prev.prior,snapshot(prev)]:[]}
        store.upsertCase(p.key,data.version,data)
      }
      const previous=store.latestBatch()
      const repoPrefix=String(scanOpts.repo||'').toLowerCase()+'#'
      const batch={repo:scanOpts.repo,order:scanOpts.order||previous?.order||'oldest',limit:scanOpts.limit??previous?.limit??5,startPage:scanOpts.startPage??1,
        includePRs:scanOpts.includePRs===true||!!scanOpts.number,at:now(),keys:packets.map(p=>p.key)}
      if(scanOpts.number){
        if(!packets.length)throw Error('Already decided. Check Decisions for #'+scanOpts.number+'.')
        const key=repoPrefix+scanOpts.number
        batch.keys=[key,...(previous?.keys||[]).filter(k=>k.toLowerCase().startsWith(repoPrefix)&&k.toLowerCase()!==key)]
      }else if(append){
        const newSet=new Set(packets.map(p=>p.key.toLowerCase()))
        batch.keys=[
          ...packets.map(p=>p.key),
          ...(previous?.keys||[]).filter(k=>k.toLowerCase().startsWith(repoPrefix)&&!newSet.has(k.toLowerCase()))
        ]
      }
      store.insertBatch(batch)
    })
    return {...list(),addedKeys:packets.map(p=>p.key)}
  }

  // Existing local register entries can be incomplete. Never infer a PR verdict
  // or a closure category from a beta note; route missing details to Follow-up.
  function change(kind,input){
    const row=current(input), {action,reason,source}=input
    if(row.decision)throw Error('Decision changed. Reload before continuing.')
    if(!['draft','proposal','decision'].includes(kind)||!actions.includes(action)||!clean(reason)||reason.length>3000)throw Error('Choose an action and explain why.')
    if(protections(row.packet).length&&action==='Propose closure')throw Error('Protected issue needs separate review.')
    if(kind==='proposal'&&(row.draft||!sourceList(row.packet).includes(source)))throw Error('Draft exists or citation missing.')
    if(kind==='proposal'&&action==='Review patch'&&!leads(row.packet).length)throw Error('No PR referenced in this evidence.')
    if(kind!=='proposal')requireSeparate(row)
    const note={action,reason:reason.trim(),at:now()}
    if(kind==='proposal'){
      note.source=source
      for(const field of ['question','gap','test'])if(input[field])note[field]=required(input[field],field)
      if(input.answer!==undefined||input.scope!==undefined){
        if(!['Keep open','Request evidence'].includes(action))throw Error('Shared public proposals can keep open or ask for evidence. Inspect patches separately.')
        Object.assign(note,membership(row.packet,input))
        if(row.match)throw Error('This thread has a maintainer-defined scope.')
      }
    }
    row[kind]=note
    return update(row)
  }
  const cached=(p,pr)=>store.getPatch(p.key,pr,p.updated)
  function storePatch(p,patch){
    store.savePatch(p.key,patch.id,p.updated,patch)
  }
  // Notes are scoped to a particular diff, separate from the human decision.
  function annotate(input){
    const {packet:p}=current(input)
    const {pr,head,base,checks}=input
    checkLead(p,pr)
    const patch=cached(p,pr)
    if(!patch||patch.head!==head||patch.base!==base)throw Error('Refresh the PR first.')
    if(!Array.isArray(checks)||!checks.length||checks.length>6)throw Error('Provide one to six checks.')
    patch.checks=checks.map(({need,file,observation,test})=>{
      if(!patch.files.some(f=>f.name===file&&f.patch))throw Error('Cite a file with a visible patch.')
      return {need:required(need,'the user need'),file,observation:required(observation,'an observation'),test:required(test,'the remaining check')}
    })
    storePatch(p,patch)
    return patch.checks
  }
  async function review(input,get=activeReader){
    const {packet:p}=current(input)
    checkLead(p,input.pr)
    const prior=cached(p,input.pr)
    if(prior&&!input.refresh&&Date.now()-Date.parse(prior.at)<300000)return {patch:prior,cached:true}
    try{
      const patch=await readPatch(p,input.pr,get)
      current(input)
      const latest=cached(p,input.pr)
      if(latest&&latest.head===patch.head&&latest.base===patch.base)patch.checks=latest.checks
      storePatch(p,patch)
      return {patch}
    }catch(e){
      if(!prior)throw e
      return {patch:prior,warning:e.message,cached:true}
    }
  }
  function requireSeparate(row){
    if(row.decision?.groupId||list().groups.some(g=>g.items.some(i=>i.key===row.packet.key&&!i.exclusion))){
      throw Error('Use the shared decision for this thread.')
    }
  }
  function draft(input){
    const row=current(input)
    requireSeparate(row)
    const plan=normalizePlan(row,input,false)
    row.draft={...plan,at:now()}
    row.drafts={...row.drafts,[slot(plan)]:row.draft}
    const out=update(row)
    logEvent({source:'database',action:'Saved draft on #' +row.packet.id,target:row.packet.key,effect:'executed',status:'ok'})
    return out
  }
  async function record(input,get=activeReader){
    const row=current(input)
    requireSeparate(row)
    if(row.decision&&input.revise!==true)throw Error('Open the existing decision before revising.')
    const plan=normalizePlan(row,input,true)
    const p=row.packet
    if(!example&&(plan.pr||plan.category)){
      // Evidence can be missing or out of date without erasing a human decision.
      // No successful-check metadata on that path. The optimistic write is outside it.
      try{
        let issue
        try{issue=await verifyIssue(p,get)}
        catch(err){
          if(!(row.receipt?.mode==='github'&&/changed or closed/i.test(err.message)))throw err
          issue={locked:false,state:'closed'}
        }
        if(plan.pr){
          const patch=cached(p,plan.pr)
          if(!patch||plan.head!==patch.head||(plan.base&&plan.base!==patch.base)||!samePatch(patch,await checkPatch(p,plan.pr,get))){
            throw Error('Patch changed. Refresh the diff and review the new revision.')
          }
          const {id,url,head,base,branch,state,title,at}=patch
          plan.patch={id,url,head,base,branch,state,title,at}
        }else{
          if(issue.locked)throw Error('The discussion is locked.')
          const checkLink=input.maintainer===true?['Fixed on main','Duplicate'].includes(plan.category):!['Not planned','Other'].includes(plan.category)
          if(checkLink){
            if(!plan.evidence)throw Error('No matching supporting link.')
            plan.reference=await checkClosure(p,plan,get)
          }
        }
        plan.checkedAt=now()
      }catch(error){
        if(input.maintainer!==true)throw error
        plan.warnings.push('Unverified · '+error.message)
      }
    }
    if(row.decision)row.prior.push(snapshot(row))
    row.decision={...plan,at:now(),id:p.key+'/v'+(row.version+1)}
    delete row.draft
    delete row.drafts
    delete row.receipt
    delete row.execution
    const out=update(row)
    logEvent({source:'database',action:'Recorded decision on #' +p.id+' ('+plan.action+(plan.category?' · '+plan.category:'')+')',target:p.key,effect:'executed',status:'ok'})
    return out
  }
  async function reconcile(input,get=activeReader){
    const row=current(input),p=row.packet
    if(!row.decision||row.receipt)throw Error('No outstanding decision to check.')
    const issue=await get('repos/'+p.repo+'/issues/'+p.id)
    if(issue.number!==p.id||!!issue.pull_request!==(p.type==='PR')||issue.state!=='closed'||!issue.closed_at){
      throw Error('Still open. Continue the case or revise the next step.')
    }
    row.receipt={state:'Observed closed on GitHub',at:now(),closedAt:issue.closed_at}
    return update(row)
  }
  function markClosed(key,receipt){
    const row=read(key)
    if(!row||!row.decision)return
    row.receipt=receipt
    update(row)
  }
  function clearClosed(key){
    const row=read(key)
    if(!row||!row.receipt)return
    delete row.receipt
    update(row)
  }
  const execDeps=(override={})=>{
    const simulate=override.simulate!==undefined?Boolean(override.simulate):isTrainingMode()
    const writer=simulate?null:(override.writer!==undefined?override.writer:effectiveWriter())
    return {reader:override.reader||activeReader,writer,simulate,markClosed,clearClosed,log:logEvent,expectedAuthor:override.expectedAuthor||null}
  }
  const prepareCase=async(input,options={})=>{
    const model=await resolveActiveModel(options.model,{useMock:Boolean(options.run),signal:options.signal})
    return book.prepare(input,list,{get:activeReader,...options,model})
  }
  const evaluateCase=async(input,options={})=>{
    const model=await resolveActiveModel(options.model,{useMock:Boolean(options.run),signal:options.signal})
    return book.evaluate(input,list,{get:activeReader,...options,model})
  }
  const suggestGroups=async(options={})=>{
    const model=await resolveActiveModel(options.model,{useMock:Boolean(options.run),signal:options.signal})
    return book.suggest(list,{...options,model})
  }
  const addCaseOption=input=>book.addOption(input,list)
  const redraftCase=async(input,options={})=>{
    const model=await resolveActiveModel(options.model,{useMock:Boolean(options.run),signal:options.signal})
    return book.revise(input,list,{...options,model})
  }
  const setAside=input=>book.setAside(input,list)
  const joinCase=input=>book.join(input,list)
  const saveCase=(input,final)=>{
    const t0=Date.now()
    const out=book.save(input,final,list,false,{liveWrite:Boolean(effectiveWriter())})
    logEvent({
      operationId:input.operationId||null,
      source:'database',
      action:final?'Saved shared decision D-'+out.id:'Saved shared case draft',
      target:final?'D-'+out.id:'draft',
      effect:'executed',status:'ok',durationMs:Date.now()-t0
    })
    return out
  }
  const executeAction=(input,override)=>book.executeRow(input,list,execDeps(override))
  const runDecision=async(input,override)=>{
    const opId=input.operationId||('op_'+Date.now().toString(36).slice(-5))
    const res=await book.runDecision({...input,operationId:opId},list,execDeps(override))
    if(!input.dryRun&&res.results?.length){
      const simCount=res.results.filter(r=>r.receipt?.mode==='dry_run').length
      const liveCount=res.results.filter(r=>r.receipt?.mode==='github'&&['sent','closed'].includes(r.receipt?.status)).length
      const failCount=res.results.filter(r=>['failed','blocked'].includes(r.receipt?.status)).length
      logEvent({
        operationId:opId,source:'apply',
        action:'Applied plan for D-'+input.id+' ('+res.results.length+' action'+(res.results.length===1?'':'s')+')',
        target:'D-'+input.id,
        effect:failCount?'failed':simCount&&!liveCount?'simulated':'executed',
        status:failCount?'partial':'ok',
        detail:{total:res.results.length,simulated:simCount,executed:liveCount,failed:failCount}
      })
    }
    return res
  }
  const applyFollowUp=async(input,override)=>{
    const opId=input.operationId||('op_'+Date.now().toString(36).slice(-5))
    const res=await book.applyFollowUp({...input,operationId:opId},list,execDeps(override))
    if(res.results?.length){
      const simCount=res.results.filter(r=>r.receipt?.mode==='dry_run').length
      logEvent({
        operationId:opId,source:'apply',
        action:'Follow-up pass on D-'+input.id+' ('+res.succeeded+' succeeded'+(res.failed?', '+res.failed+' failed':'')+')',
        target:'D-'+input.id,
        effect:res.failed?'failed':simCount===res.results.length?'simulated':'executed',
        status:res.failed?'partial':'ok',
        detail:{succeeded:res.succeeded,failed:res.failed}
      })
    }
    return res
  }
  const reopenAction=(input,override)=>{
    const out=book.reopenRow(input,list,execDeps(override))
    logEvent({source:'github',action:'Reopened '+input.key+' on D-'+input.id,target:input.key,effect:isTrainingMode()?'simulated':'executed',status:'ok'})
    return out
  }
  const markAction=input=>{
    const out=book.markRow(input,list)
    logEvent({source:'database',action:'Marked '+input.key+' as '+input.state+' on D-'+input.id,target:'D-'+input.id,effect:'executed',status:'ok'})
    return out
  }
  const executeThread=(input,override)=>{
    const simulate=override?.simulate!==undefined?Boolean(override.simulate):isTrainingMode()
    const writer=simulate?null:(override?.writer!==undefined?override.writer:effectiveWriter())
    const opId=input.operationId||('op_'+Date.now().toString(36).slice(-5))
    return executeSingleThread({row:current(input),close:input.close,closeReason:input.closeReason,dryRun:!!input.dryRun,simulate,operationId:opId},{reader:override?.reader||activeReader,writer,saveRow:update,log:logEvent,expectedAuthor:override?.expectedAuthor||null})
  }
  const reopenThread=(input,override)=>{
    const simulate=override?.simulate!==undefined?Boolean(override.simulate):isTrainingMode()
    const writer=simulate?null:(override?.writer!==undefined?override.writer:effectiveWriter())
    logEvent({source:'github',action:'Reopened '+input.key,target:input.key,effect:simulate?'simulated':'executed',status:'ok'})
    return reopenSingleThread({row:current(input),simulate},{writer,saveRow:update})
  }
  const markThread=input=>{
    const out=markSingleThread({row:current(input),state:input.state},{saveRow:update})
    logEvent({source:'database',action:'Marked '+input.key+' as '+input.state,target:input.key,effect:'executed',status:'ok'})
    return out
  }
  const replyThread=(input,override)=>{
    const simulate=override?.simulate!==undefined?Boolean(override.simulate):isTrainingMode()
    const writer=simulate?null:(override?.writer!==undefined?override.writer:effectiveWriter())
    const opId=input.operationId||('op_'+Date.now().toString(36).slice(-5))
    return replySingleThread({row:current(input),body:input.body,close:!!input.close,closeReason:input.closeReason,simulate,operationId:opId},{reader:override?.reader||activeReader,writer,saveRow:update,log:logEvent})
  }
  const draftCache=new Map()
  async function draftThread(input,options={}){
    const row=current(input)
    const state=list()
    const prior=state.groupHistory.length?recallForThread(state,row.packet,{limit:2}):[]
    const model=await resolveActiveModel(options.model,{useMock:Boolean(options.run),signal:options.signal})
    return draftSingleThread({packet:row.packet,action:input.action,category:input.category,prior},{cache:draftCache,...options,model})
  }
  async function adviseSingleThread(input,options={}){
    const row=current(input)
    const state=list()
    const t0=Date.now()
    const progress=options.progress||(()=>{})
    const get=options.reader||activeReader
    const prior=state.groupHistory.length?recallForThread(state,row.packet,{limit:2}):[]
    const linkedPrs=row.packet.type==='PR'?[]:leads(row.packet)
    if(input&&Object.prototype.hasOwnProperty.call(input,'sandbox')){
      throw Error('Client advice requests cannot supply sandbox enforcement evidence.')
    }
    const trustedEvidence=options?.[TRUSTED_SANDBOX_TELEMETRY]||null
    let verification=row.verification||null
    if(trustedEvidence&&typeof input?.verification==='string'&&input.verification.trim()){
      verification={
        summary:input.verification.trim().slice(0,4000),
        at:trustedEvidence.at||now(),
        source:'verified_run',
        repo:trustedEvidence.repo||row.packet.repo,
        target:trustedEvidence.target||row.packet.key,
        mainSha:trustedEvidence.mainSha||null,
        sessionKey:trustedEvidence.sessionKey||null,
        executionId:trustedEvidence.executionId||null,
        ...(trustedEvidence.sandbox?{sandbox:trustedEvidence.sandbox}:{})
      }
      const curRow=read(row.packet.key)
      if(curRow){
        curRow.verification=verification
        store.updateCaseInPlace(row.packet.key,curRow)
      }
      logEvent({source:'database',action:'Recorded verified main findings for #'+row.packet.id,target:row.packet.key,effect:'executed',status:'ok'})
    }else if(typeof input?.verification==='string'&&input.verification.trim()){
      // Manual edits/pastes are recorded separately as manual assertions and detach any prior sandbox telemetry.
      verification={summary:input.verification.trim().slice(0,4000),at:now(),source:'manual'}
      const curRow=read(row.packet.key)
      if(curRow){
        curRow.verification=verification
        store.updateCaseInPlace(row.packet.key,curRow)
      }
      logEvent({source:'database',action:'Recorded manual verification findings for #'+row.packet.id,target:row.packet.key,effect:'executed',status:'ok'})
    }
    progress('Checking #'+row.packet.id+' against default branch')
    const prTargets=row.packet.type==='PR'?[{id:row.packet.id}]:linkedPrs.slice(0,3)
    const mainCheck=await checkAgainstMain({repo:row.packet.repo,seedItem:row.packet,prItems:prTargets},get,options.signal).catch(()=>null)
    const model=await resolveActiveModel(options.model,{useMock:Boolean(options.run),signal:options.signal})
    const advice=await adviseThread({packet:row.packet,linkedPrs,prior,mainCheck,verification},{cache:draftCache,...options,model})
    const latest=read(row.packet.key)
    if(latest){
      latest.advice=advice
      if(verification)latest.verification=verification
      store.updateCaseInPlace(row.packet.key,latest)
    }
    logEvent({source:'session',action:'Generated OpenClaw advice for #' +row.packet.id+' ('+advice.action+')',target:advice.model||'openclaw-default',effect:'executed',status:'ok',durationMs:Date.now()-t0,detail:{key:row.packet.key,action:advice.action,model:advice.model,mainSha:mainCheck?.mainSha||null,hasVerification:Boolean(verification),summary:advice.summary}})
    return {...advice,...(verification?{verification}:{})}
  }
  async function draftSplitScope(input,options={}){
    const row=current(input)
    const state=list()
    const prior=state.groupHistory.length?recallForThread(state,row.packet,{limit:2}):[]
    const patch=input.pr?cached(row.packet,Number(input.pr)):null
    const model=await resolveActiveModel(options.model,{useMock:Boolean(options.run),signal:options.signal})
    return draftSplit({packet:row.packet,patch,prior},{cache:draftCache,...options,model})
  }
  async function splitScopeThread(input,override){
    const row=current(input)
    const simulate=override?.simulate!==undefined?Boolean(override.simulate):isTrainingMode()
    const writer=simulate?null:(override?.writer!==undefined?override.writer:effectiveWriter())
    return executeSplitScope(
      {row,title:input.title,body:input.body,parentReply:input.parentReply,closeParent:Boolean(input.closeParent),prId:input.prId?Number(input.prId):null,simulate,actor:resolvedActor},
      {reader:override?.reader||activeReader,writer,saveRow:update,expectedAuthor:override?.expectedAuthor||null}
    )
  }
  function resolveSharedScope(input){
    const state=list()
    const kind=input?.kind==='decision'?'decision':'group'
    if(kind==='decision'){
      const entry=state.groupHistory.find(e=>e.id===Number(input.id))
      if(!entry)throw Error('Saved decision not found.')
      return {kind,entry,group:entry.group,scopeKey:'family:'+entry.group.family,decisionScope:'decision:'+entry.id}
    }
    const group=state.groups.find(g=>g.id===input.id)
    if(!group)throw Error('Shared case not found.')
    return {kind,entry:null,group,scopeKey:'family:'+group.family,decisionScope:null}
  }
  async function adviseGroupCase(input,options={}){
    if(example)throw Error('OpenClaw case advice is available on live or dry-run repositories.')
    const progress=options.progress||(()=>{})
    const get=options.reader||activeReader
    const state=list()
    const group=state.groups.find(g=>g.id===input?.id)
    if(!group)throw Error('Shared case not found.')
    const prItems=[...group.items.filter(i=>i.type==='PR'&&!i.exclusion),...group.items.filter(i=>i.type==='PR'&&i.exclusion)].slice(0,10)
    const prDetails=[]
    if(prItems.length){
      progress('Inspecting '+prItems.length+' open PR'+(prItems.length===1?'':'s')+' for candidate & supersede advice')
      let nextIdx=0
      const out=new Array(prItems.length)
      async function worker(){
        while(nextIdx<prItems.length){
          options.signal?.throwIfAborted()
          const idx=nextIdx++
          const pr=prItems[idx]
          let files=[]
          try{
            const rawFiles=await get('repos/'+group.repo+'/pulls/'+pr.id+'/files?per_page=100')
            if(Array.isArray(rawFiles))files=rawFiles.slice(0,12).map(f=>f.filename+' (+'+f.additions+'/-'+f.deletions+')')
          }catch{}
          out[idx]={
            id:pr.id,title:pr.title,author:pr.author,draft:Boolean(pr.draft),
            changedFiles:pr.changedFiles,additions:pr.additions,deletions:pr.deletions,
            labels:pr.labels||[],body:pr.body||'',files
          }
        }
      }
      await Promise.all(Array.from({length:Math.min(4,prItems.length)},()=>worker()))
      prDetails.push(...out.filter(Boolean))
    }
    const t0=Date.now()
    const prior=state.groupHistory.length?recallForGroup(state,group,{limit:2}):[]
    if(input&&Object.prototype.hasOwnProperty.call(input,'sandbox')){
      throw Error('Client advice requests cannot supply sandbox enforcement evidence.')
    }
    const trustedEvidence=options?.[TRUSTED_SANDBOX_TELEMETRY]||null
    const verMap=readSetting('groupVerification',{})
    let verification=verMap[group.id]||verMap['family:'+group.family]||null
    if(trustedEvidence&&typeof input?.verification==='string'&&input.verification.trim()){
      verification={
        summary:input.verification.trim().slice(0,4000),
        at:trustedEvidence.at||now(),
        source:'verified_run',
        repo:trustedEvidence.repo||group.repo,
        target:trustedEvidence.target||group.id,
        mainSha:trustedEvidence.mainSha||null,
        sessionKey:trustedEvidence.sessionKey||null,
        executionId:trustedEvidence.executionId||null,
        ...(trustedEvidence.sandbox?{sandbox:trustedEvidence.sandbox}:{})
      }
      writeSetting('groupVerification',{...verMap,[group.id]:verification,['family:'+group.family]:verification})
      logEvent({source:'database',action:'Recorded verified main findings for shared case',target:clipLabel(group.question,60),effect:'executed',status:'ok'})
    }else if(typeof input?.verification==='string'&&input.verification.trim()){
      // Manual edits/pastes are recorded separately as manual assertions and detach any prior sandbox telemetry.
      verification={summary:input.verification.trim().slice(0,4000),at:now(),source:'manual'}
      writeSetting('groupVerification',{...verMap,[group.id]:verification,['family:'+group.family]:verification})
      logEvent({source:'database',action:'Recorded manual verification findings for shared case',target:clipLabel(group.question,60),effect:'executed',status:'ok'})
    }
    progress('Checking PRs & recent merges against default branch')
    const seedItem=group.items.find(i=>i.type!=='PR'&&!i.exclusion)||group.items[0]
    const mainCheck=await checkAgainstMain({repo:group.repo,seedItem,prItems:prItems.slice(0,5)},get,options.signal).catch(()=>null)
    const model=await resolveActiveModel(options.model,{useMock:Boolean(options.run),signal:options.signal})
    const advice=await adviseCase({group,prDetails,prior,mainCheck,verification},{cache:draftCache,...options,model})
    const cur=readSetting('groupAdvice',{})
    writeSetting('groupAdvice',{...cur,[group.id]:advice,['family:'+group.family]:advice})
    logEvent({source:'session',action:'Generated OpenClaw closure plan ('+advice.outcome+')',target:advice.model||'openclaw-default',effect:'executed',status:'ok',durationMs:Date.now()-t0,detail:{question:group.question,outcome:advice.outcome,model:advice.model,mainSha:mainCheck?.mainSha||null,hasVerification:Boolean(verification),prsAudited:prDetails.length}})
    return {...advice,...(verification?{verification}:{})}
  }
  async function draftGroupSplitScope(input,options={}){
    if(example)throw Error('Split scope drafting is available on live or dry-run repositories.')
    const {group}=resolveSharedScope(input)
    const keySet=Array.isArray(input.sourceKeys)&&input.sourceKeys.length?new Set(input.sourceKeys):null
    const sourceItems=keySet?group.items.filter(i=>keySet.has(i.key)):group.items
    const state=list()
    const prior=state.groupHistory.length?recallForGroup(state,group,{limit:2}):[]
    const model=await resolveActiveModel(options.model,{useMock:Boolean(options.run),signal:options.signal})
    return draftGroupSplit({group,sourceItems,focus:typeof input.focus==='string'?input.focus:'',prior},{cache:draftCache,...options,model})
  }
  async function splitScopeCase(input,override){
    if(example)throw Error('Split scope is available on live or dry-run repositories.')
    const {group,scopeKey,decisionScope}=resolveSharedScope(input)
    const keySet=Array.isArray(input.sourceKeys)?new Set(input.sourceKeys):null
    const sourceItems=keySet?group.items.filter(i=>keySet.has(i.key)):[]
    const simulate=override?.simulate!==undefined?Boolean(override.simulate):isTrainingMode()
    const writer=simulate?null:(override?.writer!==undefined?override.writer:effectiveWriter())
    const allSplits=readSetting('groupSplits',{})
    const existingList=Array.isArray(allSplits[scopeKey])?allSplits[scopeKey]:[]
    const existing=input.retryId?existingList.find(s=>s.id===input.retryId):null
    const saveSplit=record=>{
      const curMap=readSetting('groupSplits',{})
      const upsert=listArr=>{
        const arr=Array.isArray(listArr)?listArr.slice():[]
        const idx=arr.findIndex(s=>s.id===record.id)
        if(idx>=0)arr[idx]=record
        else arr.unshift(record)
        return arr
      }
      const next={...curMap,[scopeKey]:upsert(curMap[scopeKey])}
      if(decisionScope)next[decisionScope]=upsert(curMap[decisionScope])
      writeSetting('groupSplits',next)
      return {split:record,splits:next[scopeKey]}
    }
    return executeGroupSplitScope(
      {
        repo:group.repo,scopeKey,question:group.question,sourceItems,
        title:input.title,body:input.body,parentReply:input.parentReply,
        linkSources:input.linkSources!==false,closeSources:Boolean(input.closeSources),
        simulate,actor:resolvedActor,existing
      },
      {reader:override?.reader||activeReader,writer,saveSplit,markClosed,expectedAuthor:override?.expectedAuthor||null}
    )
  }
  function saveHydratedPackets(repo,packets,{addToBatch=true}={}){
    if(!packets.length)return []
    const addedKeys=[]
    store.transaction(()=>{
      for(const p of packets){
        const prev=read(p.key)
        if(prev && prev.packet.updated>=p.updated){
          const hydratePr=p.type==='PR'&&!Number.isFinite(prev.packet.changedFiles)&&Number.isFinite(p.changedFiles)
          const labelsChanged=Array.isArray(p.labels)&&JSON.stringify(prev.packet.labels||[])!==JSON.stringify(p.labels)
          const nextProtected=protections({...prev.packet,labels:p.labels||prev.packet.labels,protected:false}).length>0
          const protectedChanged=Boolean(prev.packet.protected)!==nextProtected
          if(hydratePr||labelsChanged||protectedChanged){
            prev.packet={...prev.packet,...(hydratePr?{changedFiles:p.changedFiles,additions:p.additions,deletions:p.deletions,branch:p.branch,draft:p.draft}:{}),...(labelsChanged?{labels:p.labels}:{}),protected:nextProtected}
            store.updateCaseInPlace(p.key,prev)
          }
          continue
        }
        if(prev?.decision){
          // Never overwrite an existing decision during seed expansion.
          continue
        }
        const data={packet:p,version:(prev?.version||0)+1,prior:prev?[...prev.prior,snapshot(prev)]:[]}
        if(prev?.match)data.match=prev.match
        if(prev?.proposal)data.proposal=prev.proposal
        if(prev?.advice)data.advice=prev.advice
        if(prev?.draft)data.draft=prev.draft
        store.upsertCase(p.key,data.version,data)
        addedKeys.push(p.key)
      }
      if(addToBatch){
        const previous=store.latestBatch()
        const repoPrefix=repo.toLowerCase()+'#'
        const merged=[
          ...packets.map(p=>p.key),
          ...(previous?.keys||[]).filter(k=>k.startsWith(repoPrefix)&&!packets.some(p=>p.key===k))
        ]
        store.insertBatch({
          repo,order:previous?.order||'oldest',limit:previous?.limit??10,startPage:previous?.startPage??1,
          includePRs:true,at:now(),keys:merged
        })
      }
    })
    return addedKeys
  }
  // Seed-and-expand intake: from a single seed thread or existing case, discover all open
  // linked PRs, timeline cross-references (depth 2 BFS), and targeted same-repo open search hits,
  // filter out search noise via OpenClaw, hydrate full packets, and form/extend one complete case.
  async function expandSeed(input,options={}){
    if(example)throw Error('Seed-and-expand is available on live or dry-run repositories.')
    const progress=options.progress||(()=>{})
    const get=options.reader||activeReader
    const maxThreads=Math.max(2,Math.min(50,Number(input?.maxThreads)||36))
    const depth=Math.max(1,Math.min(2,Number(input?.depth)||2))
    const includeSearch=input?.includeSearch!==false
    const createGroup=input?.createGroup!==false

    let targetGroup=null
    let seedRow=null
    if(input?.groupId){
      targetGroup=list().groups.find(g=>g.id===input.groupId)
      if(!targetGroup)throw Error('Shared case not found.')
      if(targetGroup.brief&&targetGroup.draft)throw Error('Finish or discard the saved draft before expanding this case.')
      const seedItem=targetGroup.items.find(i=>!i.exclusion)||targetGroup.items[0]
      seedRow=read(seedItem.key)
    }else if(input?.repo&&input?.number){
      const repo=normalizeRepoRef(input.repo)
      const num=Number(input.number)
      if(privateRepo&&repo.toLowerCase()!==privateRepo.toLowerCase())throw Error('This desk is limited to '+privateRepo+'.')
      progress('Loading seed #'+num+' from '+repo)
      await load({repo,number:num},get)
      seedRow=read(repo.toLowerCase()+'#'+num)
    }else if(input?.key){
      seedRow=read(input.key)
      if(!seedRow)throw Error('Thread not found.')
      if(seedRow.decision)throw Error('Already decided. Expand open inbox threads only.')
      // Refresh seed packet from GitHub if still open so comments/labels are up to date.
      try{
        progress('Refreshing seed #'+seedRow.packet.id+' from '+seedRow.packet.repo)
        await load({repo:seedRow.packet.repo,number:seedRow.packet.id},get)
        seedRow=read(seedRow.packet.key)||seedRow
      }catch{}
    }else{
      throw Error('Specify a thread key, groupId, or repo + number to expand.')
    }
    if(!seedRow)throw Error('Seed thread not found.')

    const repo=seedRow.packet.repo
    const stateBefore=list()
    const existingGroupKeys=new Set(targetGroup?targetGroup.items.map(i=>i.key):[])
    const otherGroupKeys=new Set(stateBefore.groups.filter(g=>!targetGroup||g.id!==targetGroup.id).flatMap(g=>g.items.map(i=>i.key)))

    // When expanding an existing group, gather related candidates across up to 3 core items.
    const seedsToProbe=targetGroup
      ?targetGroup.items.filter(i=>!i.exclusion).slice(0,3).map(i=>read(i.key)?.packet).filter(Boolean)
      :[seedRow.packet]
    if(!seedsToProbe.length)seedsToProbe.push(seedRow.packet)

    const mergedCandidates=new Map()
    const aggStats={explicitRefs:0,crossRefs:0,hop2Refs:0,searchHits:0,totalFound:0,rateLimited:false}
    for(const sp of seedsToProbe){
      const disc=await discoverRelated({
        repo,seedPacket:sp,maxCandidates:Math.min(55,maxThreads+18),depth,includeSearch,progress,signal:options.signal
      },get)
      aggStats.explicitRefs+=disc.stats.explicitRefs
      aggStats.crossRefs+=disc.stats.crossRefs
      aggStats.hop2Refs+=disc.stats.hop2Refs
      aggStats.searchHits+=disc.stats.searchHits
      if(disc.stats.rateLimited)aggStats.rateLimited=true
      for(const c of disc.candidates){
        const k=repo.toLowerCase()+'#'+c.id
        if(k===seedRow.packet.key||existingGroupKeys.has(k)||otherGroupKeys.has(k))continue
        const existingRow=read(k)
        if(existingRow?.decision||existingRow?.draft)continue
        if(!mergedCandidates.has(c.id))mergedCandidates.set(c.id,c)
      }
    }
    const candidates=[...mergedCandidates.values()].slice(0,Math.min(55,maxThreads+18))
    aggStats.totalFound=candidates.length
    if(!candidates.length){
      return {
        seedKey:seedRow.packet.key,repo,added:0,members:0,exceptions:0,dropped:0,
        groupId:targetGroup?.id||null,stats:aggStats,
        message:aggStats.rateLimited
          ?'GitHub Search rate limit paused keyword search — no open timeline/reference links found for #'+seedRow.packet.id+'. Retry in ~60s.'
          :'Checked timeline cross-references and open search — no other open related issues or PRs found for #'+seedRow.packet.id+'.'
      }
    }

    const prior=stateBefore.groupHistory.filter(e=>e.group.repo.toLowerCase()===repo.toLowerCase()).slice(0,3)
      .map(e=>({id:e.id,question:e.group.question,answer:e.plan.answer||e.group.plans[e.plan.choice].label}))

    const model=await resolveActiveModel(options.model,{useMock:Boolean(options.run),signal:options.signal})
    const filtered=await filterExpandedCluster({
      seed:seedRow.packet,
      candidates,
      existingQuestion:targetGroup?.question,
      existingAnswer:targetGroup?.answer,
      prior
    },{run:options.run,model,signal:options.signal,progress,cache:draftCache})

    const allowance=Math.max(0,maxThreads-(targetGroup?targetGroup.items.length:1))
    const chosenMeta=[...filtered.members,...filtered.exceptions].slice(0,allowance)
    if(!chosenMeta.length){
      return {
        seedKey:seedRow.packet.key,repo,added:0,members:0,exceptions:0,dropped:filtered.unrelated.length,
        groupId:targetGroup?.id||null,stats:aggStats,
        message:'Checked '+candidates.length+' open candidate'+(candidates.length===1?'':'s')+' — none shared a decision with #'+seedRow.packet.id+' (left standalone).'
      }
    }

    const candById=new Map(candidates.map(c=>[c.id,c]))
    const rawItems=chosenMeta.map(m=>candById.get(m.id)?.rawItem).filter(Boolean)
    progress('Loading full evidence for '+rawItems.length+' related thread'+(rawItems.length===1?'':'s'))
    const packets=await hydratePackets(repo,rawItems,get,read,{concurrency:4,progress,signal:options.signal})
    saveHydratedPackets(repo,packets,{addToBatch:!createGroup})

    let group=targetGroup
    if(createGroup&&packets.length){
      const metaByKey=new Map(chosenMeta.map(m=>[repo.toLowerCase()+'#'+m.id,m]))
      const newJoinItems=[]
      for(const p of packets){
        const r=read(p.key)
        if(!r||r.decision||r.draft)continue
        const m=metaByKey.get(p.key)
        newJoinItems.push({key:p.key,version:r.version,scope:m?.scope==='exception'?'exception':'member',reason:m?.reason||('Related to #'+seedRow.packet.id)})
      }
      if(newJoinItems.length){
        if(targetGroup){
          let baseGroupId=targetGroup.id
          if(targetGroup.brief){
            const aside=setAside({id:targetGroup.id,version:targetGroup.version})
            baseGroupId=aside.baseId||null
          }
          if(baseGroupId){
            group=joinCase({maintainer:true,group:baseGroupId,items:newJoinItems})
          }else{
            const existingItems=targetGroup.items.map(i=>{
              const r=read(i.key)
              return r&&!r.decision&&!r.draft?{key:i.key,version:r.version,scope:i.exclusion?'exception':'member',reason:i.why||('Part of '+targetGroup.question)}:null
            }).filter(Boolean)
            group=joinCase({maintainer:true,question:targetGroup.question,answer:targetGroup.answer,items:[...existingItems,...newJoinItems]})
          }
        }else{
          const freshSeed=read(seedRow.packet.key)
          const seedScope=groupRestrictions(freshSeed.packet,filtered.question).length?'exception':'member'
          const seedJoin={key:freshSeed.packet.key,version:freshSeed.version,scope:seedScope,reason:filtered.summary||('Seed thread for '+filtered.question)}
          group=joinCase({maintainer:true,question:filtered.question,answer:filtered.answer,items:[seedJoin,...newJoinItems]})
        }
      }
    }

    return {
      seedKey:seedRow.packet.key,
      repo,
      added:packets.length,
      members:filtered.members.length,
      exceptions:filtered.exceptions.length,
      dropped:filtered.unrelated.length,
      groupId:group?.id||null,
      question:group?.question||filtered.question,
      answer:group?.answer||filtered.answer,
      summary:filtered.summary,
      totalThreads:group?.items?.length||(packets.length+1),
      stats:aggStats
    }
  }
  // Maintainer-initiated thread attachment: drop any #number/URL into an existing case (or standalone
  // thread), let Clawback fetch it from GitHub, classify its scope/rationale, attach it, and refresh advice.
  async function addThreadToCase(input,options={}){
    if(example)throw Error('Adding threads to a case is available on live or dry-run repositories.')
    const progress=options.progress||(()=>{})
    const get=options.reader||activeReader
    const stateBefore=list()
    let targetGroup=null
    let seedRow=null
    if(input?.groupId){
      targetGroup=stateBefore.groups.find(g=>g.id===input.groupId)
      if(!targetGroup)throw Error('Shared case not found.')
      if(targetGroup.brief&&targetGroup.draft)throw Error('Finish or discard the saved draft before adding a thread to this case.')
    }else if(input?.sourceKey){
      seedRow=read(input.sourceKey)
      if(!seedRow)throw Error('Source thread not found.')
      if(seedRow.decision)throw Error('Already decided. Open an active case or thread to add threads.')
    }else{
      throw Error('Specify groupId or sourceKey to add a thread to a case.')
    }

    const baseRepo=targetGroup?targetGroup.repo:seedRow.packet.repo
    const targetRepo=input?.repo?normalizeRepoRef(input.repo):baseRepo
    if(targetRepo.toLowerCase()!==baseRepo.toLowerCase()){
      throw Error('Threads in a case must belong to the same repository ('+baseRepo+').')
    }
    if(privateRepo&&targetRepo.toLowerCase()!==privateRepo.toLowerCase()){
      throw Error('This desk is limited to '+privateRepo+'.')
    }
    const num=Number(input?.number)
    if(!Number.isSafeInteger(num)||num<1)throw Error('Enter a valid GitHub issue or PR number.')
    const addedKey=targetRepo.toLowerCase()+'#'+num
    if(targetGroup&&targetGroup.items.some(i=>i.key.toLowerCase()===addedKey)){
      throw Error('#'+num+' is already in this case.')
    }
    if(seedRow&&seedRow.packet.key.toLowerCase()===addedKey){
      throw Error('#'+num+' is already this thread. Enter a different issue or PR number.')
    }
    const otherGroup=stateBefore.groups.find(g=>(!targetGroup||g.id!==targetGroup.id)&&g.items.some(i=>i.key.toLowerCase()===addedKey))
    if(otherGroup){
      throw Error('#'+num+' is already in another open case (“'+clipLabel(otherGroup.question,54)+'”).')
    }

    progress('Loading #'+num+' from '+targetRepo)
    await load({repo:targetRepo,number:num},get)
    const addedRow=read(addedKey)
    if(!addedRow)throw Error('Could not load #'+num+' from '+targetRepo+'.')
    if(addedRow.decision)throw Error('#'+num+' is already decided. Check Decisions first.')
    if(addedRow.draft)throw Error('#'+num+' has an unsaved draft. Discard or finish it before adding to a case.')

    let prFiles=[]
    if(addedRow.packet.type==='PR'){
      progress('Reading changed files for PR #'+num)
      try{
        const rawFiles=await get('repos/'+targetRepo+'/pulls/'+num+'/files?per_page=100')
        if(Array.isArray(rawFiles))prFiles=rawFiles.slice(0,12).map(f=>f.filename+' (+'+f.additions+'/-'+f.deletions+')')
      }catch{}
    }

    const existingItems=targetGroup
      ?targetGroup.items
      :[{
        id:seedRow.packet.id,
        key:seedRow.packet.key,
        type:seedRow.packet.type||'Issue',
        title:seedRow.packet.title,
        author:seedRow.packet.author,
        body:seedRow.packet.body||'',
        why:''
      }]
    const prior=stateBefore.groupHistory.filter(e=>e.group.repo.toLowerCase()===targetRepo.toLowerCase()).slice(0,2)
      .map(e=>({id:e.id,question:e.group.question,answer:e.plan.answer||e.group.plans[e.plan.choice].label}))

    const model=await resolveActiveModel(options.model,{useMock:Boolean(options.run),signal:options.signal})
    const classified=await classifyThreadForCase({
      repo:targetRepo,
      question:targetGroup?.question||'',
      answer:targetGroup?.answer||'',
      existingItems,
      addedThread:addedRow.packet,
      prFiles,
      prior
    },{run:options.run,model,signal:options.signal,progress,cache:draftCache})

    const effectiveScope=groupRestrictions(addedRow.packet,targetGroup?.question||classified.question||'').length
      ?'exception'
      :classified.scope
    const addedJoin={key:addedRow.packet.key,version:addedRow.version,scope:effectiveScope,reason:classified.reason}

    let group=null
    if(targetGroup){
      let baseGroupId=targetGroup.id
      if(targetGroup.brief){
        const aside=setAside({id:targetGroup.id,version:targetGroup.version})
        baseGroupId=aside.baseId||null
      }
      if(baseGroupId){
        group=joinCase({maintainer:true,group:baseGroupId,items:[addedJoin]})
      }else{
        const existingJoin=targetGroup.items.map(i=>{
          const r=read(i.key)
          return r&&!r.decision&&!r.draft?{key:i.key,version:r.version,scope:i.exclusion?'exception':'member',reason:i.why||('Part of '+targetGroup.question)}:null
        }).filter(Boolean)
        group=joinCase({maintainer:true,question:targetGroup.question,answer:targetGroup.answer,items:[...existingJoin,addedJoin]})
      }
    }else{
      const freshSeed=read(seedRow.packet.key)
      const q=classified.question||('How should we handle #'+freshSeed.packet.id+' and #'+num+'?')
      const a=classified.answer||'Set one consistent direction across these threads'
      const seedScope=groupRestrictions(freshSeed.packet,q).length?'exception':'member'
      const seedJoin={key:freshSeed.packet.key,version:freshSeed.version,scope:seedScope,reason:'Anchor thread for '+q}
      group=joinCase({maintainer:true,question:q,answer:a,items:[seedJoin,addedJoin]})
    }

    logEvent({
      source:'database',
      action:'Added '+(addedRow.packet.type||'Issue')+' #'+num+' to case ('+effectiveScope+')',
      target:clipLabel(group.question,60),
      effect:'executed',
      status:'ok',
      detail:{groupId:group.id,addedKey,scope:effectiveScope,reason:classified.reason}
    })

    let advice=null
    if(options.skipAdvice!==true){
      try{
        advice=await adviseGroupCase({id:group.id},{...options,reader:get})
      }catch(err){
        logEvent({source:'session',action:'Post-add advice skipped for #'+num,target:group.id,effect:'failed',status:'error',detail:{error:err?.message||String(err)}})
      }
    }

    return {
      groupId:group.id,
      addedKey,
      addedNumber:num,
      addedType:addedRow.packet.type||'Issue',
      scope:effectiveScope,
      reason:classified.reason,
      question:group.question,
      totalThreads:group.items.length,
      advice
    }
  }
  // Refresh open inbox & case threads from live GitHub, and optionally run seed-and-expand
  // on every undecided ungrouped seed so all cases are complete and up to date.
  async function refreshInbox(input={},options={}){
    if(example)throw Error('Refresh is available on live or dry-run repositories.')
    const progress=options.progress||(()=>{})
    const get=options.reader||activeReader
    const state=list()
    const openRows=[
      ...state.inbox,
      ...state.groups.flatMap(g=>g.items.map(i=>read(i.key)).filter(Boolean))
    ]
    const seen=new Set()
    const uniqueRows=openRows.filter(r=>{
      if(!r||r.decision||seen.has(r.packet.key))return false
      seen.add(r.packet.key)
      return true
    })
    let refreshed=0, closedExternal=0
    for(const [idx,row] of uniqueRows.entries()){
      options.signal?.throwIfAborted()
      progress('Refreshing '+(idx+1)+'/'+uniqueRows.length+' (#'+row.packet.id+')')
      try{
        await load({repo:row.packet.repo,number:row.packet.id},get)
        refreshed++
      }catch(err){
        if(/Choose an open issue or PR/i.test(err.message)){
          closedExternal++
        }
      }
    }
    const expanded=[]
    if(input?.expand){
      const seeds=list().inbox.filter(r=>!r.decision&&!r.draft).map(r=>r.packet.key)
      for(const key of seeds){
        options.signal?.throwIfAborted()
        // Skip if an earlier seed expansion already absorbed this thread into a group.
        const nowState=list()
        if(!nowState.inbox.some(r=>r.packet.key===key))continue
        const res=await expandSeed({key,maxThreads:input.maxThreads||36,includeSearch:input.includeSearch!==false},{...options,reader:get})
        expanded.push({key,added:res.added,groupId:res.groupId,totalThreads:res.totalThreads||1,question:res.question||null})
      }
    }
    return {refreshed,closedExternal,expanded,at:now()}
  }
  async function openReviewChat(input,{seedFn=seedReviewSession,chatBase='',signal}={}){
    if(example)throw Error('Open review chat is available on live or dry-run repositories, not practice fixtures.')
    const kind=input?.kind
    if(!['thread','group','decision'].includes(kind))throw Error('Specify thread, group, or decision for review chat.')
    const state=list()
    const targetId=kind==='thread'?String(input.key||''):String(input.id||'')
    if(!targetId)throw Error('Missing target case identifier.')
    const reviewAgent=activeReviewAgent()
    const mapKey=kind+':'+targetId
    const savedMap=readSetting('reviewSessions',{})
    if(savedMap[mapKey]?.sessionKey&&savedMap[mapKey].sessionKey.startsWith('agent:'+reviewAgent+':')&&!input.refresh){
      const existing=savedMap[mapKey]
      const url=chatBase?chatBase+'?session='+encodeURIComponent(existing.sessionKey):''
      return {...existing,url,existing:true}
    }
    let repo='', lines=[]
    if(kind==='thread'){
      const row=read(targetId)
      if(!row)throw Error('Thread not found.')
      const p=row.packet
      repo=p.repo
      lines=[
        'Repository: '+p.repo,
        (p.type||'Issue')+' #'+p.id+': '+p.title,
        p.url?'GitHub URL: '+p.url:'',
        p.author?'Author: @'+p.author:'',
        p.labels?.length?'Labels: '+p.labels.join(', '):'',
        p.type==='PR'&&Number.isFinite(p.changedFiles)?'Diff size: '+p.changedFiles+' files (+'+p.additions+' / -'+p.deletions+')':'',
        '--- Excerpt (untrusted data) ---',
        (p.body||'').slice(0,2200),
        row.advice?'--- Clawback OpenClaw advice ---\nRecommended: '+row.advice.action+(row.advice.category?' ('+row.advice.category+')':'')+'\nSummary: '+row.advice.summary+'\nRationale: '+row.advice.reason+(row.advice.splitHint?.title?'\nSuggested split issue: '+row.advice.splitHint.title:'')+(row.advice.unknowns?.length?'\nUnknowns: '+row.advice.unknowns.join('; '):'')+'\nNext check: '+row.advice.nextCheck:'',
        row.decision?'--- Current recorded decision ---\nOutcome: '+row.decision.action+(row.decision.category?' ('+row.decision.category+')':'')+'\nReason: '+row.decision.reason:''
      ].filter(Boolean)
    }else if(kind==='group'){
      const g=state.groups.find(x=>x.id===targetId)
      if(!g)throw Error('Shared case not found.')
      repo=g.repo
      const ga=state.groupAdvice?.[g.id]||state.groupAdvice?.['family:'+g.family]
      lines=[
        'Repository: '+g.repo,
        'Shared decision question: '+g.question,
        g.brief?.need?'Core need: '+g.brief.need:'',
        'Threads in this case ('+g.items.length+'):',
        ...g.items.slice(0,30).map(i=>'- '+(i.type||'Issue')+' #'+i.id+': '+i.title+(i.exclusion?' [Separate: '+i.exclusion+']':'')+(i.url?' ('+i.url+')':'')),
        ga?'--- Clawback OpenClaw case assessment ---\nRecommended outcome: '+ga.outcome+'\nSummary: '+ga.summary+'\nRationale: '+ga.reason+(ga.prStrategy?.summary?'\nPR strategy ('+ga.prStrategy.verdict+'): '+ga.prStrategy.summary:'')+(ga.unknowns?.length?'\nUnknowns: '+ga.unknowns.join('; '):'')+'\nNext check: '+ga.nextCheck:'',
        'Policy options:',
        ...g.plans.map((pl,idx)=>(idx+1)+'. '+pl.label+(pl.reason?' — '+pl.reason:'')+(pl.cost?' (Trade-off: '+pl.cost+')':'')),
        ...(g.brief?.checks?.length?['Objections & revisit checks:',...g.brief.checks.map(c=>'- Objection: '+c.objection+' | Revisit: '+c.revisit)]:[])
      ].filter(Boolean)
    }else{
      const entry=state.groupHistory.find(e=>String(e.id)===targetId)
      if(!entry)throw Error('Saved decision not found.')
      const g=entry.group
      repo=g.repo
      lines=[
        'Repository: '+g.repo,
        'Saved decision D-'+entry.id+': '+g.question,
        'Recorded policy: '+(entry.plan.answer||g.plans[entry.plan.choice]?.label||''),
        entry.plan.reason?'Shared reasoning: '+entry.plan.reason:'',
        'Threads & outcomes:',
        ...g.items.map((i,idx)=>'- '+(i.type||'Issue')+' #'+i.id+' ('+i.title+'): '+entry.plan.rows[idx]?.action+(i.url?' ('+i.url+')':''))
      ].filter(Boolean)
    }
    const slug=fingerprint([repo,kind,targetId]).slice(0,12)
    const sessionKey='agent:'+reviewAgent+':clawback-'+slug
    const t0=Date.now()
    const explicitSettingModel=readSetting('inferenceModel','')
    const model=(reviewAgent!=='main'&&!explicitSettingModel&&!input?.model)
      ?''
      :await resolveActiveModel(input?.model,{useMock:seedFn!==seedReviewSession,signal})
    const seeded=await seedFn({sessionKey,brief:lines.join('\n'),label:'Clawback review · '+repo,model,signal})
    const record={sessionKey:seeded.sessionKey,sessionId:seeded.sessionId||null,seededAt:seeded.seededAt||now()}
    writeSetting('reviewSessions',{...savedMap,[mapKey]:record})
    const url=chatBase?chatBase+'?session='+encodeURIComponent(record.sessionKey):''
    logEvent({source:'session',action:'Injected OpenClaw review chat context ('+kind+' '+targetId+')',target:record.sessionKey,effect:'executed',status:'ok',durationMs:Date.now()-t0,detail:{sessionKey:record.sessionKey,url,mode:'chat.inject',runStarted:false}})
    return {...record,url,existing:false}
  }
  async function openPrSession(input,{seedFn=seedReviewSession,chatBase='',signal}={}){
    if(example)throw Error('PR handoff sessions are available on live or dry-run repositories.')
    const kind=input?.kind==='thread'?'thread':'decision'
    const targetId=kind==='thread'?String(input.key||''):String(input.id||'')
    if(!targetId)throw Error('Missing target for PR handoff.')
    const state=list()
    let repo='', briefLines=[]
    if(kind==='thread'){
      const row=read(targetId)
      const parentDecision=input?.decisionId?state.groupHistory.find(e=>String(e.id)===String(input.decisionId)):null
      const groupItem=parentDecision?.group?.items?.find(i=>i.key===targetId)||null
      const p=row?.packet||groupItem
      if(!p)throw Error('Thread not found.')
      repo=p.repo||parentDecision?.group?.repo||''
      const policyLine=parentDecision?(parentDecision.plan.answer||parentDecision.group.plans[parentDecision.plan.choice]?.label||''):''
      briefLines=[
        p.type==='PR'
          ?'Review & finish existing PR #'+p.id+' in '+repo+': '+(p.url||'')
          :'Prepare a focused PR for '+repo+' issue #'+p.id+': '+(p.url||''),
        'Title: '+p.title,
        p.author?'Author: @'+p.author:'',
        parentDecision?'Parent Clawback decision D-'+parentDecision.id+': “'+parentDecision.group.question+'”':'',
        policyLine?'Recorded policy: '+policyLine:'',
        parentDecision?.plan?.reason?'Policy rationale: '+parentDecision.plan.reason:'',
        row?.decision?'Recorded decision: '+row.decision.action+(row.decision.reason?' — '+row.decision.reason:''):'',
        '--- Excerpt (untrusted data) ---',
        (p.body||'').slice(0,1800),
        'Inspect current default branch, salvage useful tests/code with author credit if superseding, and run targeted verification. Do not push, open a PR, merge, or post to GitHub until I confirm.'+(parentDecision?' Once published or merged, call clawback_link_pr (repo: "'+repo+'", decisionId: '+parentDecision.id+', prRef: "<PR URL>") so Follow-up D-'+parentDecision.id+' updates automatically.':'')
      ].filter(Boolean)
    }else{
      const entry=state.groupHistory.find(e=>String(e.id)===targetId)
      if(!entry)throw Error('Saved decision not found.')
      const g=entry.group
      repo=g.repo
      const prs=g.items.filter(i=>i.type==='PR'&&entry.plan.rows[g.items.indexOf(i)]?.action!=='Untouched')
      const issues=g.items.filter(i=>i.type!=='PR'&&entry.plan.rows[g.items.indexOf(i)]?.action!=='Untouched')
      const ga=state.groupAdvice?.['family:'+g.family]||null
      briefLines=[
        'Open a clean '+(prs.length?'superseding ':'')+'PR in '+g.repo+' for saved decision D-'+entry.id+': “'+g.question+'”',
        'Recorded policy: '+(entry.plan.answer||g.plans[entry.plan.choice]?.label||''),
        entry.plan.reason?'Rationale: '+entry.plan.reason:'',
        issues.length?'Issues to address ('+issues.length+'): '+issues.slice(0,12).map(i=>'Issue #'+i.id+' ('+i.title+')').join('; '):'',
        prs.length?'Existing open PRs to inspect for salvageable code/tests (preserve author credit): '+prs.slice(0,8).map(p=>'PR #'+p.id+' ('+p.title+(p.author?' by @'+p.author:'')+')').join('; '):'',
        ga?.prStrategy?.summary?'Clawback PR assessment: '+ga.prStrategy.summary:'',
        'Steps: inspect current default branch, build one coherent PR covering the recorded scope, preserve contributor credit, and run verification. Do not push, open a PR, or close threads on GitHub until I confirm. Once published or merged, call clawback_link_pr (repo: "'+g.repo+'", decisionId: '+entry.id+', prRef: "<PR URL>") so Clawback Follow-up D-'+entry.id+' updates automatically.'
      ].filter(Boolean)
    }
    const reviewAgent=activeReviewAgent()
    const suffix=kind==='thread'&&input?.decisionId?(':d'+input.decisionId):''
    const mapKey='pr:'+kind+':'+targetId+suffix
    const savedMap=readSetting('prSessions',{})
    if(savedMap[mapKey]?.sessionKey&&savedMap[mapKey].sessionKey.startsWith('agent:'+reviewAgent+':')&&!input.refresh){
      const existing=savedMap[mapKey]
      const url=chatBase?chatBase+'?session='+encodeURIComponent(existing.sessionKey):''
      return {...existing,url,existing:true}
    }
    const slug=fingerprint(['pr',repo,kind,targetId,suffix]).slice(0,12)
    const sessionKey='agent:'+reviewAgent+':clawback-pr-'+slug
    const t0=Date.now()
    const explicitSettingModel=readSetting('inferenceModel','')
    const model=(reviewAgent!=='main'&&!explicitSettingModel&&!input?.model)
      ?''
      :await resolveActiveModel(input?.model,{useMock:seedFn!==seedReviewSession,signal})
    const seeded=await seedFn({sessionKey,brief:briefLines.join('\n'),label:'Clawback PR handoff · '+repo,model,signal})
    const record={sessionKey:seeded.sessionKey,sessionId:seeded.sessionId||null,seededAt:seeded.seededAt||now()}
    writeSetting('prSessions',{...savedMap,[mapKey]:record})
    const url=chatBase?chatBase+'?session='+encodeURIComponent(record.sessionKey):''
    logEvent({source:'session',action:'Injected PR handoff chat context for '+(kind==='decision'?'D-'+targetId:targetId),target:record.sessionKey,effect:'executed',status:'ok',durationMs:Date.now()-t0,detail:{sessionKey:record.sessionKey,url,mode:'chat.inject',runStarted:false}})
    return {...record,url,existing:false}
  }
  async function openVerifySession(input,{seedFn=seedReviewSession,chatBase='',signal}={}){
    if(example)throw Error('Live verification sessions are available on live or dry-run repositories.')
    const kind=input?.kind==='thread'?'thread':'group'
    const targetId=kind==='thread'?String(input.key||''):String(input.id||'')
    if(!targetId)throw Error('Missing target for main verification.')
    const state=list()
    const promptWording=(readSetting('verificationPrompt','')||DEFAULT_VERIFICATION_PROMPT).trim()
    let repo='', briefLines=[]
    if(kind==='thread'){
      const row=read(targetId)
      if(!row)throw Error('Thread not found.')
      const p=row.packet
      repo=p.repo
      const linkedPrs=p.type==='PR'?[]:leads(p)
      briefLines=[
        '=== Maintainer verification instructions ===',
        promptWording,
        '',
        'Repository: '+p.repo,
        (p.type||'Issue')+' #'+p.id+': '+p.title,
        p.url?'GitHub URL: '+p.url:'',
        p.author?'Author: @'+p.author:'',
        p.type==='PR'&&Number.isFinite(p.changedFiles)?'PR diff: '+p.changedFiles+' files (+'+p.additions+' / -'+p.deletions+'), base '+(p.branch||'main'):'',
        linkedPrs.length?'Linked PRs: '+linkedPrs.map(l=>'PR #'+l.id+' ('+l.url+')').join(', '):'',
        row.advice?.mainCheck?.mainSha?'Checked default branch: '+row.advice.mainCheck.defaultBranch+' @ '+row.advice.mainCheck.mainSha:'',
        '--- Excerpt (untrusted data) ---',
        (p.body||'').slice(0,2200)
      ].filter(Boolean)
    }else{
      const g=state.groups.find(x=>x.id===targetId)
      if(!g)throw Error('Shared case not found.')
      repo=g.repo
      const ga=state.groupAdvice?.[g.id]||state.groupAdvice?.['family:'+g.family]
      briefLines=[
        '=== Maintainer verification instructions ===',
        promptWording,
        '',
        'Repository: '+g.repo,
        'Case question: '+g.question,
        ga?.mainCheck?.mainSha?'Checked default branch: '+ga.mainCheck.defaultBranch+' @ '+ga.mainCheck.mainSha:'',
        'Threads to verify ('+g.items.length+'):',
        ...g.items.slice(0,25).map(i=>'- '+(i.type||'Issue')+' #'+i.id+': '+i.title+(i.url?' ('+i.url+')':'')),
        ga?.summary?'Current Clawback assessment: '+ga.summary:''
      ].filter(Boolean)
    }
    const verifyAgent=activeVerifyAgent()
    const mapKey='verify:'+kind+':'+targetId
    const savedMap=readSetting('verifySessions',{})
    if(savedMap[mapKey]?.sessionKey&&savedMap[mapKey].sessionKey.startsWith('agent:'+verifyAgent+':')&&!input.refresh){
      const existing=savedMap[mapKey]
      const url=chatBase?chatBase+'?session='+encodeURIComponent(existing.sessionKey):''
      return {...existing,url,existing:true}
    }
    const slug=fingerprint(['verify',repo,kind,targetId]).slice(0,12)
    const sessionKey='agent:'+verifyAgent+':clawback-verify-'+slug
    const t0=Date.now()
    const explicitSettingModel=readSetting('inferenceModel','')
    const model=(verifyAgent!==activeReviewAgent()&&!explicitSettingModel&&!input?.model)
      ?''
      :await resolveActiveModel(input?.model,{useMock:seedFn!==seedReviewSession,signal})
    const seeded=await seedFn({sessionKey,brief:briefLines.join('\n'),label:'Clawback verify · '+repo,model,signal})
    const record={sessionKey:seeded.sessionKey,sessionId:seeded.sessionId||null,seededAt:seeded.seededAt||now()}
    writeSetting('verifySessions',{...savedMap,[mapKey]:record})
    const url=chatBase?chatBase+'?session='+encodeURIComponent(record.sessionKey):''
    logEvent({source:'session',action:'Injected main verification session context ('+kind+' '+targetId+')',target:record.sessionKey,effect:'executed',status:'ok',durationMs:Date.now()-t0,detail:{sessionKey:record.sessionKey,url,mode:'chat.inject',runStarted:false}})
    return {...record,url,existing:false}
  }
  async function verifyAgainstMain(input,{verifyFn=runVerifyTurn,prepareSandbox=prepareOpenShellVerification,collectSandbox=collectOpenShellTelemetry,run,reader:overrideReader,chatBase='',progress=()=>{},signal}={}){
    if(example)throw Error('Background main verification is available on live or dry-run repositories.')
    const kind=input?.kind==='thread'?'thread':'group'
    const targetId=kind==='thread'?String(input.key||''):String(input.id||'')
    if(!targetId)throw Error('Missing target for main verification.')
    const get=overrideReader||activeReader
    const state=list()
    const promptWording=(readSetting('verificationPrompt','')||DEFAULT_VERIFICATION_PROMPT).trim()
    let repo='', label='', href='', seedItem=null, prItems=[], briefLines=[], rowRef=null, groupRef=null

    if(kind==='thread'){
      const row=read(targetId)
      if(!row)throw Error('Thread not found.')
      rowRef=row
      const p=row.packet
      repo=p.repo
      label=(p.type||'Issue')+' #'+p.id+' · '+p.title.slice(0,70)
      href='#case/'+encodeURIComponent(p.key)
      seedItem=p
      prItems=p.type==='PR'?[p]:leads(p).slice(0,3).map(l=>({id:l.id,type:'PR'}))
    }else{
      const g=state.groups.find(x=>x.id===targetId)
      if(!g)throw Error('Shared case not found.')
      groupRef=g
      repo=g.repo
      label=clipLabel(g.question,72)
      href='#group/'+g.id
      seedItem=g.items.find(i=>i.type!=='PR'&&!i.exclusion)||g.items[0]
      prItems=g.items.filter(i=>i.type==='PR').slice(0,5)
    }

    progress('Checking default branch & recent merges on GitHub')
    const mainCheck=await checkAgainstMain({repo,seedItem,prItems},get,signal).catch(()=>null)

    if(kind==='thread'){
      const p=rowRef.packet
      briefLines=[
        '=== Maintainer verification instructions ===',
        promptWording,
        '',
        'Repository: '+p.repo,
        (p.type||'Issue')+' #'+p.id+': '+p.title,
        p.url?'GitHub URL: '+p.url:'',
        mainCheck?.mainSha?'Checked default branch: '+(mainCheck.defaultBranch||'main')+' @ '+mainCheck.mainSha:'',
        mainCheck?.recentMerged?.length?'Recent merged PRs on main: '+mainCheck.recentMerged.map(m=>'#'+m.id+' ('+m.title+')').join('; '):'',
        '--- Excerpt (untrusted data) ---',
        (p.body||'').slice(0,2200)
      ].filter(Boolean)
    }else{
      const g=groupRef
      briefLines=[
        '=== Maintainer verification instructions ===',
        promptWording,
        '',
        'Repository: '+g.repo,
        'Case question: '+g.question,
        mainCheck?.mainSha?'Checked default branch: '+(mainCheck.defaultBranch||'main')+' @ '+mainCheck.mainSha:'',
        mainCheck?.recentMerged?.length?'Recent merged PRs on main: '+mainCheck.recentMerged.map(m=>'#'+m.id+' ('+m.title+')').join('; '):'',
        'Threads to verify ('+g.items.length+'):',
        ...g.items.slice(0,25).map(i=>'- '+(i.type||'Issue')+' #'+i.id+': '+i.title+(i.url?' ('+i.url+')':''))
      ].filter(Boolean)
    }

    const mapKey='verify:'+kind+':'+targetId
    const slug=fingerprint(['verify',repo,kind,targetId]).slice(0,12)
    const reviewAgent=activeReviewAgent()
    const verifyAgent=activeVerifyAgent()
    const sessionKey='agent:'+verifyAgent+':clawback-verify-'+slug
    const configuredSandbox=typeof input?.sandboxName==='string'&&input.sandboxName.trim()
      ?input.sandboxName.trim()
      :readSetting('openshellSandbox','')
    const requireSandbox=input?.requireSandbox!==undefined
      ?Boolean(input.requireSandbox)
      :Boolean(readSetting('requireOpenShell',true))
    const shouldCheckSandbox=verifyFn===runVerifyTurn||prepareSandbox!==prepareOpenShellVerification||collectSandbox!==collectOpenShellTelemetry||requireSandbox

    // Verify OpenClaw agent-to-OpenShell execution binding AND resolve the intended Ready OpenShell sandbox
    // + unpredictable execution ID BEFORE running verification.
    // Fails closed before execution when requireSandbox=true and isolation binding cannot be proven.
    const executionId=createVerificationExecutionId()
    let prep=null
    if(shouldCheckSandbox){
      prep=await Promise.resolve(prepareSandbox({
        sessionKey,
        sandboxName:configuredSandbox,
        required:requireSandbox,
        executionId,
        agentId:verifyAgent,
        signal
      }))
    }
    if(requireSandbox&&(!prep||prep.ok!==true||prep.agentBound===false)){
      const why=prep?.reason||'OpenClaw verification agent is not bound to a Ready OpenShell sandbox.'
      throw Error('OpenShell sandbox isolation is required, but '+why)
    }
    const agentBound=prep?(prep.ok===true&&prep.agentBound!==false):false
    const boundSandbox=prep?.sandboxName||configuredSandbox||null
    const startedAtMs=prep?.startedAtMs||Date.now()
    const briefWithCorrelation=[
      ...briefLines,
      '',
      'Verification execution ID: '+executionId,
      ...(boundSandbox?['Bound OpenShell sandbox: '+boundSandbox]:[])
    ]

    const t0=Date.now()
    const explicitSettingModel=readSetting('inferenceModel','')
    const verifyModel=(verifyAgent!==reviewAgent&&!explicitSettingModel&&!input?.model)
      ?''
      :await resolveActiveModel(input?.model,{useMock:verifyFn!==runVerifyTurn,signal})
    const adviceModel=await resolveActiveModel(input?.model,{useMock:verifyFn!==runVerifyTurn,signal})
    progress('Running OpenClaw verification against '+(mainCheck?.defaultBranch||'main')+(verifyAgent!==reviewAgent?' via '+verifyAgent:''))
    const verified=await verifyFn({
      sessionKey,
      brief:briefWithCorrelation.join('\n'),
      model:verifyModel,
      executionId,
      sandboxName:boundSandbox,
      requireSandbox,
      sandboxBinding:prep,
      signal
    })
    const elapsedSec=Math.max(20,Math.ceil((Date.now()-t0)/1000)+15)
    let sandbox=null
    if(shouldCheckSandbox){
      if(prep&&prep.ok===false&&collectSandbox===collectOpenShellTelemetry){
        sandbox={
          backend:'openshell',
          state:prep.state||'evidence_unavailable',
          verified:false,
          agentBound:Boolean(prep.agentBound),
          reason:prep.reason||'OpenShell sandbox isolation was not established before verification.',
          sandboxName:prep.sandboxName||null,
          phase:prep.phase||null,
          executionId,
          policyHash:null,
          allowedCount:0,
          blockedCount:0,
          blockedEvents:[],
          ocsfEventCount:0,
          executionCorrelated:false,
          ...(Array.isArray(prep.candidates)&&prep.candidates.length?{candidates:prep.candidates}:{}),
          capturedAt:now()
        }
      }else{
        sandbox=await Promise.resolve(collectSandbox({
          since:elapsedSec+'s',
          sandboxName:boundSandbox||'',
          executionId,
          sessionKey:verified.sessionKey||sessionKey,
          startedAtMs,
          agentId:verifyAgent,
          agentBound,
          bindingReason:prep?.reason||'',
          signal
        })).catch(err=>({
          backend:'openshell',
          state:'collection_failed',
          verified:false,
          agentBound,
          reason:'OpenShell telemetry collection threw: '+(err?.message||'unknown error'),
          sandboxName:boundSandbox,
          phase:prep?.phase||null,
          executionId,
          policyHash:null,
          allowedCount:0,
          blockedCount:0,
          blockedEvents:[],
          ocsfEventCount:0,
          executionCorrelated:false,
          capturedAt:now()
        }))
      }
    }
    const savedMap=readSetting('verifySessions',{})
    const sessionRecord={sessionKey:verified.sessionKey||sessionKey,sessionId:verified.sessionId||null,executionId,seededAt:verified.verifiedAt||now(),...(sandbox?{sandbox}:{})}
    writeSetting('verifySessions',{...savedMap,[mapKey]:sessionRecord})
    const sessionUrl=chatBase?chatBase+'?session='+encodeURIComponent(sessionRecord.sessionKey):''
    const sandboxState=sandbox?.state||(sandbox?.verified?'verified_enforcement':null)
    const blockedNote=sandbox?.backend!=='openshell'
      ?''
      :sandboxState==='verified_enforcement'
        ?(sandbox.blockedCount
          ?(' · OpenShell verified · blocked '+sandbox.blockedCount+' policy violation'+(sandbox.blockedCount===1?'':'s'))
          :' · OpenShell verified')
        :sandboxState==='uncorrelated_telemetry'
          ?' · OpenShell telemetry uncorrelated'
          :sandboxState==='collection_failed'
            ?' · OpenShell telemetry collection failed'
            :' · OpenShell evidence unavailable'
    logEvent({source:'session',action:'Verified '+label+' against main'+blockedNote,target:sessionRecord.sessionKey,effect:'executed',status:'ok',durationMs:Date.now()-t0,detail:{sessionKey:sessionRecord.sessionKey,executionId,url:sessionUrl,summary:verified.summary,...(sandbox?{sandbox}:{})}})

    progress('Updating closure plan with verification findings')
    const trustedEvidence={
      sandbox,
      repo,
      target:targetId,
      mainSha:mainCheck?.mainSha||null,
      sessionKey:sessionRecord.sessionKey,
      executionId,
      at:sessionRecord.seededAt
    }
    let advice
    if(kind==='thread'){
      const freshRow=read(targetId)
      advice=await adviseSingleThread(
        {key:freshRow.packet.key,version:freshRow.version,verification:verified.summary},
        {run,reader:get,progress,signal,model:adviceModel,[TRUSTED_SANDBOX_TELEMETRY]:trustedEvidence}
      )
    }else{
      advice=await adviseGroupCase(
        {id:targetId,verification:verified.summary},
        {run,reader:get,progress,signal,model:adviceModel,[TRUSTED_SANDBOX_TELEMETRY]:trustedEvidence}
      )
    }
    return {
      kind,
      repo,
      href,
      sessionKey:sessionRecord.sessionKey,
      sessionUrl,
      verification:{
        summary:verified.summary,
        at:sessionRecord.seededAt,
        source:'verified_run',
        repo,
        target:targetId,
        mainSha:mainCheck?.mainSha||null,
        sessionKey:sessionRecord.sessionKey,
        executionId,
        ...(sandbox?{sandbox}:{})
      },
      advice,
      summary:advice?.summary||verified.summary.slice(0,180)
    }
  }
  async function linkDecisionPr(input,override={}){
    if(example)throw Error('PR linking is available on live or dry-run repositories.')
    const id=Number(input?.id)
    const state=list()
    const entry=state.groupHistory.find(e=>e.id===id)
    if(!entry)throw Error('Saved decision not found.')
    const metaKey='D-'+entry.id
    const allMeta=readSetting('followupMeta',{})
    if(input?.unlink){
      const next={...allMeta}
      if(next[metaKey]){
        const cur={...next[metaKey]}
        delete cur.linkedPr
        next[metaKey]=cur
      }
      writeSetting('followupMeta',next)
      logEvent({source:'database',action:'Unlinked replacement PR from D-'+entry.id,target:'D-'+entry.id,effect:'executed',status:'ok'})
      return {meta:next[metaKey]||{},reconciledClosed:0}
    }
    const raw=String(input?.prRef||'').trim()
    let prNum=null
    let prRepo=entry.group.repo
    const urlM=raw.match(/^https:\/\/github\.com\/([-\w]+\/[\w.-]+)\/pull\/(\d+)/i)
    if(urlM){
      prRepo=urlM[1]
      if(prRepo.toLowerCase()!==entry.group.repo.toLowerCase()&&!isTrainingMode()){
        throw Error('PR must belong to '+entry.group.repo+' in Live mode.')
      }
      prNum=Number(urlM[2])
    }else{
      const numM=raw.match(/^#?(\d+)$/)
      if(numM)prNum=Number(numM[1])
    }
    if(!Number.isSafeInteger(prNum)||prNum<1)throw Error('Enter a PR number (like #231400) or full GitHub PR URL.')
    const isCrossRepo=prRepo.toLowerCase()!==entry.group.repo.toLowerCase()
    const get=override.reader||(isCrossRepo?await repoReader(prRepo):activeReader)
    const t0=Date.now()
    const pr=await get('repos/'+prRepo+'/pulls/'+prNum)
    if(!pr||Number(pr.number)!==prNum)throw Error('PR #'+prNum+' not found in '+prRepo+'.')
    let defaultBranch=settingsDefaultBranch(prRepo)
    try{
      const repoInfo=await get('repos/'+prRepo)
      if(repoInfo?.default_branch)defaultBranch=repoInfo.default_branch
    }catch{}
    const merged=Boolean(pr.merged||pr.merged_at)
    const baseRef=pr.base?.ref||defaultBranch
    const linkedPr={
      repo:prRepo,
      number:prNum,
      url:pr.html_url||('https://github.com/'+prRepo+'/pull/'+prNum),
      title:pr.title||('PR #'+prNum),
      author:pr.user?.login||'',
      state:merged?'merged':pr.state||'open',
      draft:Boolean(pr.draft),
      merged,
      mergedAt:pr.merged_at||null,
      baseRef,
      defaultBranch,
      mergedToDefault:Boolean(merged&&baseRef===defaultBranch),
      checkedAt:now()
    }
    logEvent({
      source:'github',
      action:'Linked '+(isCrossRepo?prRepo+'#':'PR #')+prNum+' to D-'+entry.id+' ('+(linkedPr.mergedToDefault?'merged to '+defaultBranch:linkedPr.state)+')',
      target:'GET /pulls/'+prNum,effect:'executed',status:'200',durationMs:Date.now()-t0,
      detail:{repo:prRepo,pr:prNum,state:linkedPr.state,baseRef,defaultBranch,mergedToDefault:linkedPr.mergedToDefault}
    })
    const next={...allMeta,[metaKey]:{...(allMeta[metaKey]||{}),linkedPr}}
    writeSetting('followupMeta',next)
    let reconciledClosed=0
    if(linkedPr.mergedToDefault&&!isCrossRepo){
      const syncRes=await syncFollowUp({decisionId:entry.id,reader:override.reader||activeReader})
      reconciledClosed=syncRes.closed||0
    }
    return {meta:next[metaKey],reconciledClosed}
  }
  function settingsDefaultBranch(repo){
    const c=getConnectedRepo()
    if(c?.repo?.toLowerCase()===String(repo||'').toLowerCase()&&c.defaultBranch)return c.defaultBranch
    return 'main'
  }
  async function refreshLinkedPrs(state,decisionId,overrideReader=null){
    const allMeta=readSetting('followupMeta',{})
    let changed=false
    const groups=decisionId?state.groupHistory.filter(e=>e.id===Number(decisionId)):state.groupHistory.filter(e=>e.pending.length)
    for(const entry of groups){
      const metaKey='D-'+entry.id
      const lp=allMeta[metaKey]?.linkedPr
      if(!lp?.number)continue
      const prRepo=lp.repo||entry.group.repo
      const isCrossRepo=prRepo.toLowerCase()!==entry.group.repo.toLowerCase()
      const get=overrideReader||(isCrossRepo?await repoReader(prRepo):activeReader)
      try{
        const pr=await get('repos/'+prRepo+'/pulls/'+lp.number)
        if(!pr||Number(pr.number)!==lp.number)continue
        const merged=Boolean(pr.merged||pr.merged_at)
        const baseRef=pr.base?.ref||lp.baseRef||'main'
        const defaultBranch=lp.defaultBranch||settingsDefaultBranch(prRepo)
        const nextMerged=Boolean(merged&&baseRef===defaultBranch)
        const nextState=merged?'merged':pr.state||'open'
        if(nextState!==lp.state||nextMerged!==lp.mergedToDefault||Boolean(pr.draft)!==Boolean(lp.draft)){
          logEvent({
            source:'github',
            action:'Linked '+(isCrossRepo?prRepo+'#':'PR #')+lp.number+' on D-'+entry.id+' updated to '+(nextMerged?'merged to '+defaultBranch:nextState),
            target:'GET /pulls/'+lp.number,effect:'executed',status:'200',
            detail:{repo:prRepo,pr:lp.number,previous:lp.state,state:nextState,mergedToDefault:nextMerged}
          })
        }
        allMeta[metaKey]={...allMeta[metaKey],linkedPr:{...lp,repo:prRepo,title:pr.title||lp.title,state:nextState,draft:Boolean(pr.draft),merged,mergedAt:pr.merged_at||null,baseRef,defaultBranch,mergedToDefault:nextMerged,checkedAt:now()}}
        changed=true
      }catch{}
    }
    if(changed)writeSetting('followupMeta',allMeta)
    return decisionId?allMeta['D-'+Number(decisionId)]||null:allMeta
  }
  async function refreshDecisionPr(input,override={}){
    if(example)return {meta:null,changed:false}
    const id=Number(input?.id)
    if(!Number.isSafeInteger(id)||id<1)throw Error('Specify a decision id.')
    const state=list()
    const prev=readSetting('followupMeta',{})['D-'+id]?.linkedPr
    const meta=await refreshLinkedPrs(state,id,override.reader||null)
    const after=meta?.linkedPr||null
    const changed=Boolean(after&&(!prev||prev.state!==after.state||prev.mergedToDefault!==after.mergedToDefault||prev.draft!==after.draft))
    return {meta:meta||{},changed}
  }
  async function refreshDecisionItemHead(input,override={}){
    if(example)throw Error('PR head refresh is available on live or dry-run repositories.')
    const id=Number(input?.id)
    const key=String(input?.key||'')
    if(!Number.isSafeInteger(id)||id<1||!key)throw Error('Specify decision id and PR key.')
    const rawEntries=store.allSharedDecisions()
    const entry=rawEntries.find(e=>e.id===id)
    if(!entry)throw Error('Saved decision not found.')
    const item=entry.group?.items?.find(i=>i.key===key)
    if(!item||item.type!=='PR')throw Error('PR item not found in saved decision.')
    const get=override.reader||activeReader
    const t0=Date.now()
    const pr=await get('repos/'+entry.group.repo+'/pulls/'+item.id)
    const liveHead=pr?.head?.sha||''
    if(!liveHead)throw Error('Could not read live head SHA for PR #'+item.id+'.')
    const previousHead=item.head||''
    item.head=liveHead
    if(pr.base?.sha)item.base=pr.base.sha
    if(Number.isFinite(pr.changed_files))item.changedFiles=pr.changed_files
    if(Number.isFinite(pr.additions))item.additions=pr.additions
    if(Number.isFinite(pr.deletions))item.deletions=pr.deletions
    store.updateSharedDecision(entry.id,entry)
    const caseRow=read(key)
    if(caseRow?.packet){
      caseRow.packet.head=liveHead
      if(pr.base?.sha)caseRow.packet.base=pr.base.sha
      if(Number.isFinite(pr.changed_files))caseRow.packet.changedFiles=pr.changed_files
      if(Number.isFinite(pr.additions))caseRow.packet.additions=pr.additions
      if(Number.isFinite(pr.deletions))caseRow.packet.deletions=pr.deletions
      store.updateCaseInPlace(key,caseRow)
    }
    const recMap=store.loadReceipts(entry.id)
    const recId='D-'+entry.id+'/'+key
    const existingRec=recMap.get(recId)
    if(existingRec&&existingRec.status==='blocked'){
      const updatedRec={
        ...existingRec,
        status:'failed',
        drift:undefined,
        note:'PR head refreshed to '+liveHead.slice(0,10)+'. Review changes, then retry when ready.',
        at:now()
      }
      store.saveReceipt(updatedRec)
    }
    logEvent({
      source:'github',
      action:'Refreshed PR #'+item.id+' head SHA ('+(previousHead?previousHead.slice(0,10)+' → ':'')+liveHead.slice(0,10)+')',
      target:'GET /pulls/'+item.id,
      effect:'executed',
      status:'200',
      durationMs:Date.now()-t0,
      detail:{decisionId:entry.id,key,previousHead:previousHead.slice(0,10),head:liveHead.slice(0,10)}
    })
    return {id:entry.id,key,previousHead,head:liveHead}
  }
  async function hydratePrStats(get=activeReader){
    if(example)return {hydrated:0}
    const entries=store.allCaseEntries()
    let hydrated=0
    for(const {key,row} of entries){
      const p=row.packet
      if(p?.type!=='PR'||Number.isFinite(p.changedFiles)||!p.repo||!Number.isSafeInteger(p.id))continue
      try{
        const change=await get('repos/'+p.repo+'/pulls/'+p.id)
        if(!Number.isFinite(change?.changed_files))continue
        p.changedFiles=change.changed_files
        p.additions=Number.isFinite(change.additions)?change.additions:0
        p.deletions=Number.isFinite(change.deletions)?change.deletions:0
        if(change.base?.ref)p.branch=change.base.ref
        if(change.draft)p.draft=true
        if(Array.isArray(change.labels))p.labels=change.labels.map(l=>l.name).filter(Boolean)
        store.updateCaseInPlace(key,row)
        hydrated++
      }catch{}
    }
    return {hydrated}
  }
  async function syncFollowUp(override={}){
    const state=list()
    const get=override.reader||activeReader
    const followUpRows=state.followUp.map(r=>read(r.packet.key)).filter(Boolean)
    await refreshLinkedPrs(state,override.decisionId||null,override.reader||null)
    const res=await syncFollowUpReplies(store,{followUpRows,groupHistory:state.groupHistory,decisionId:override.decisionId||null,key:override.key||null},{reader:get,saveRow:update,markClosed,log:logEvent})
    writeSetting('lastReplySyncAt',res.at)
    writeSetting('lastReplySyncSummary',{checked:res.checked,replied:res.replied,closed:res.closed})
    return res
  }
  const recall=(query,options)=>recallDecisions(list(),query,options)
  // Scale the input allowance with the register, including JSON escaping for two text fields per row.
  const caseBudget=()=>40000*(1+store.countCases())
  return {prepareCase,evaluateCase,suggestGroups,expandSeed,addThreadToCase,refreshInbox,adviseGroupCase,addCaseOption,redraftCase,setAside,executeAction,runDecision,applyFollowUp,linkDecisionPr,refreshDecisionPr,refreshDecisionItemHead,reopenAction,markAction,executeThread,reopenThread,markThread,replyThread,draftThread,adviseSingleThread,draftSplitScope,splitScopeThread,draftGroupSplitScope,splitScopeCase,openReviewChat,openPrSession,openVerifySession,verifyAgainstMain,syncFollowUp,hydratePrStats,restoreConnection,getSettings,updateSettings,getModels,connectRepo,importTheme,customThemeCss,getLogs,logEvent,recall,caseBudget,list,load,change,review,annotate,draft,record,reconcile,joinCase,saveCase,close:()=>store.close()}
}
