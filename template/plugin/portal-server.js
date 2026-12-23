import {spawn} from 'node:child_process'
import {createHash,createHmac,randomBytes,timingSafeEqual} from 'node:crypto'
import {chmodSync,existsSync,mkdirSync,readFileSync,writeFileSync} from 'node:fs'
import {createServer} from 'node:http'
import {homedir} from 'node:os'
import {join} from 'node:path'
import {detectInstalledAgent,resolveDefaultReviewAgent} from './consult.js'
import {createJobManager} from './jobs.js'
import {privateReader,privateWriter} from './private.js'
import {desk} from './queue.js'
import {createRepoManager} from './repos.js'

const PORTAL_TOKEN_FILE='portal-token'
const UNLOCK_CODES_FILE='unlock-codes.json'
const UNLOCK_CODE_TTL_MS=120_000
const UNLOCK_CODE_MAX_ACTIVE=5
const UNLOCK_CODE_ALPHABET='ABCDEFGHJKLMNPQRSTUVWXYZ23456789'
const UNLOCK_CODE_RAW_RE=/^[ABCDEFGHJKLMNPQRSTUVWXYZ23456789]{8}$/
const SESSION_COOKIE_NAME='clawback_sid'
const TOKEN_RE=/^[a-f0-9]{32,128}$/i

function safeEqualText(a,b){
  const sa=String(a||'')
  const sb=String(b||'')
  if(!sa||!sb)return false
  const ba=Buffer.from(sa,'utf8')
  const bb=Buffer.from(sb,'utf8')
  if(ba.length!==bb.length)return false
  return timingSafeEqual(ba,bb)
}

export function readPortalToken(dir){
  try{
    const p=join(dir,PORTAL_TOKEN_FILE)
    if(!existsSync(p))return ''
    const raw=readFileSync(p,'utf8').trim()
    return TOKEN_RE.test(raw)?raw:''
  }catch{
    return ''
  }
}

export function ensurePortalToken({explicitToken='',dir='',env=process.env}={}){
  const override=String(explicitToken||env?.CLAWBACK_PORTAL_TOKEN||'').trim()
  if(override){
    if(override.length<24)throw Error('Portal auth token must be at least 24 characters.')
    return override
  }
  if(dir){
    const existing=readPortalToken(dir)
    if(existing)return existing
    mkdirSync(dir,{recursive:true,mode:0o700})
    const generated=randomBytes(32).toString('hex')
    const tokenPath=join(dir,PORTAL_TOKEN_FILE)
    writeFileSync(tokenPath,generated+'\n',{encoding:'utf8',mode:0o600})
    try{chmodSync(tokenPath,0o600)}catch{}
    return generated
  }
  return randomBytes(32).toString('hex')
}

function normalizeUnlockCode(raw){
  const clean=String(raw||'').trim().toUpperCase().replace(/[\s-]+/g,'')
  return UNLOCK_CODE_RAW_RE.test(clean)?clean:''
}

function hashUnlockCode(raw8){
  return createHash('sha256').update('clawback-unlock-v1:'+raw8).digest('hex')
}

function readUnlockEntries(dir,nowMs){
  if(!dir)return []
  try{
    const p=join(dir,UNLOCK_CODES_FILE)
    if(!existsSync(p))return []
    const parsed=JSON.parse(readFileSync(p,'utf8'))
    if(!Array.isArray(parsed))return []
    return parsed.filter(e=>typeof e?.hash==='string'&&/^[a-f0-9]{64}$/.test(e.hash)&&Number.isFinite(e?.expiresAt)&&e.expiresAt>nowMs)
  }catch{
    return []
  }
}

function writeUnlockEntries(dir,entries){
  if(!dir)return
  mkdirSync(dir,{recursive:true,mode:0o700})
  const p=join(dir,UNLOCK_CODES_FILE)
  writeFileSync(p,JSON.stringify(entries)+'\n',{encoding:'utf8',mode:0o600})
  try{chmodSync(p,0o600)}catch{}
}

// Single-use, short-lived (2-minute) pairing code stored only as SHA-256 hash in mode-0600 storage.
// Lets remote/UI users sign into the Portal from OpenClaw chat without exposing the persistent master token.
export function mintUnlockCode({dir='',nowMs=Date.now(),ttlMs=UNLOCK_CODE_TTL_MS}={}){
  if(!dir)throw Error('Data directory is required to mint an unlock code.')
  const bytes=randomBytes(8)
  let raw=''
  for(let i=0;i<8;i++)raw+=UNLOCK_CODE_ALPHABET[bytes[i]&31]
  const code=raw.slice(0,4)+'-'+raw.slice(4)
  const effectiveTtl=Math.max(10_000,Math.min(300_000,Number(ttlMs)||UNLOCK_CODE_TTL_MS))
  const expiresAt=nowMs+effectiveTtl
  const active=readUnlockEntries(dir,nowMs)
  active.push({hash:hashUnlockCode(raw),expiresAt})
  writeUnlockEntries(dir,active.slice(-UNLOCK_CODE_MAX_ACTIVE))
  return {
    code,
    expiresAt:new Date(expiresAt).toISOString(),
    expiresInSeconds:Math.round(effectiveTtl/1000),
    singleUse:true
  }
}

export function consumeUnlockCode({dir='',code='',nowMs=Date.now()}={}){
  const raw=normalizeUnlockCode(code)
  if(!dir||!raw)return false
  const targetHash=hashUnlockCode(raw)
  const p=join(dir,UNLOCK_CODES_FILE)
  if(!existsSync(p))return false
  let originalLen=0
  let entries=[]
  try{
    const parsed=JSON.parse(readFileSync(p,'utf8'))
    if(Array.isArray(parsed)){
      originalLen=parsed.length
      entries=parsed.filter(e=>typeof e?.hash==='string'&&/^[a-f0-9]{64}$/.test(e.hash)&&Number.isFinite(e?.expiresAt)&&e.expiresAt>nowMs)
    }
  }catch{
    return false
  }
  let matchedIdx=-1
  for(let i=0;i<entries.length;i++){
    if(safeEqualText(entries[i].hash,targetHash)&&matchedIdx<0)matchedIdx=i
  }
  if(matchedIdx>=0){
    entries.splice(matchedIdx,1)
    writeUnlockEntries(dir,entries)
    return true
  }
  if(entries.length!==originalLen)writeUnlockEntries(dir,entries)
  return false
}

function parseCookies(header){
  const out={}
  for(const part of String(header||'').split(';')){
    const eq=part.indexOf('=')
    if(eq<=0)continue
    const k=part.slice(0,eq).trim()
    const v=part.slice(eq+1).trim()
    if(k&&v)out[k]=v
  }
  return out
}

function extractBearer(authHeader){
  const raw=String(authHeader||'').trim()
  const m=raw.match(/^Bearer\s+([^\s]+)$/i)
  return m?m[1]:''
}

export function resolveDefaultDataDir({explicitDir='',env=process.env,cwd=process.cwd(),stateDir=''}={}){
  const explicit=String(explicitDir||'').trim()
  if(explicit)return explicit
  const envDir=typeof env?.CLAWBACK_DIR==='string'?env.CLAWBACK_DIR.trim():''
  if(envDir)return envDir
  const resolvedState=String(stateDir||'').trim()
  if(resolvedState)return join(resolvedState,'clawback')
  const legacyLocal=join(cwd,'.data','clawback')
  if(existsSync(legacyLocal))return legacyLocal
  const envState=typeof env?.OPENCLAW_STATE_DIR==='string'?env.OPENCLAW_STATE_DIR.trim():''
  return join(envState||join(homedir(),'.openclaw'),'clawback')
}

export function readOpenClawGatewayMeta({config=null,env=process.env}={}){
  let cfg=config
  if(!cfg){
    try{
      const stateDir=(typeof env?.OPENCLAW_STATE_DIR==='string'&&env.OPENCLAW_STATE_DIR.trim())||join(homedir(),'.openclaw')
      const cfgPath=(typeof env?.OPENCLAW_CONFIG_PATH==='string'&&env.OPENCLAW_CONFIG_PATH.trim())||join(stateDir,'openclaw.json')
      if(existsSync(cfgPath))cfg=JSON.parse(readFileSync(cfgPath,'utf8'))
    }catch{
      cfg=null
    }
  }
  const portRaw=Number(cfg?.gateway?.port)
  const gatewayPort=Number.isInteger(portRaw)&&portRaw>=1&&portRaw<=65535?portRaw:18789
  const rawOrigins=Array.isArray(cfg?.gateway?.controlUi?.allowedOrigins)?cfg.gateway.controlUi.allowedOrigins:[]
  const allowedOrigins=[]
  for(const item of rawOrigins){
    try{
      const u=new URL(String(item||''))
      if((u.protocol==='https:'||u.protocol==='http:')&&!u.username&&!u.password){
        allowedOrigins.push(u)
      }
    }catch{}
  }
  const tailscaleMode=typeof cfg?.gateway?.tailscale?.mode==='string'?cfg.gateway.tailscale.mode:''
  return {gatewayPort,allowedOrigins,tailscaleMode}
}

function checkGhAuth({timeoutMs=2500}={}){
  return new Promise(resolve=>{
    let child
    try{
      child=spawn('gh',['auth','status'],{timeout:timeoutMs,env:{...process.env,GH_PROMPT_DISABLED:'1'}})
    }catch(err){
      return resolve({installed:false,authenticated:false,account:'',message:'GitHub CLI (gh) not found. Install gh and run `gh auth login`.'})
    }
    let out=''
    const append=c=>{if(out.length<8000)out+=String(c)}
    child.stdout?.setEncoding('utf8')
    child.stderr?.setEncoding('utf8')
    child.stdout?.on('data',append)
    child.stderr?.on('data',append)
    child.on('error',err=>{
      if(err?.code==='ENOENT'){
        return resolve({installed:false,authenticated:false,account:'',message:'GitHub CLI (gh) is not installed. Install gh and run `gh auth login`.'})
      }
      resolve({installed:true,authenticated:false,account:'',message:'Could not verify gh status. Run `gh auth status` to check.'})
    })
    child.on('close',code=>{
      const match=out.match(/Logged in to [^\s]+ account ([^\s(]+)/i)
      if(code===0||match){
        const account=match?match[1].trim():''
        return resolve({installed:true,authenticated:true,account,message:account?'Signed in as @'+account:'Authenticated via gh'})
      }
      resolve({installed:true,authenticated:false,account:'',message:'GitHub CLI is not signed in. Run `gh auth login` (public repos still work in Dry run mode).'})
    })
  })
}

export async function probeReadiness({db=null,env=process.env,gatewayConfig=null,stateDir='',managedByGateway=false,port=4318,dir='',controlUrl='',publicUrl='',reposCount=0,activeRepo='',refresh=false}={}){
  const [gh,modelCatalog]=await Promise.all([
    checkGhAuth(),
    db?.getModels?db.getModels({refresh}).catch(()=>null):Promise.resolve(null)
  ])
  const settings=db?.list?.()?.settings||{}
  const clawbackInstalled=detectInstalledAgent('clawback',{env,config:gatewayConfig,stateDir})
  const defaultAgent=resolveDefaultReviewAgent({env,config:gatewayConfig,stateDir})
  const reviewAgent=settings.reviewAgent||(clawbackInstalled?'clawback':settings.defaultReviewAgent||defaultAgent)
  const verifyAgent=settings.verificationAgent||settings.defaultVerifyAgent||reviewAgent
  const models=Array.isArray(modelCatalog?.models)?modelCatalog.models:[]
  const selected=settings.model||modelCatalog?.selected||''
  const autoResolved=modelCatalog?.autoResolved||''
  const activeLabel=selected||(autoResolved?autoResolved:'')
  const modelReady=Boolean(selected||autoResolved||models.length>0)
  return {
    checkedAt:new Date().toISOString(),
    gh,
    model:{
      ready:modelReady,
      count:models.length,
      selected,
      autoResolved,
      activeLabel,
      message:modelReady
        ?(selected?'Using '+selected:autoResolved?'Automatic ('+autoResolved+')':models.length+' model'+(models.length===1?'':'s')+' ready')
        :'No runnable OpenClaw model detected yet. Configure a provider in OpenClaw (`openclaw configure`).'
    },
    agent:{
      clawbackInstalled,
      reviewAgent,
      verifyAgent
    },
    portal:{
      managedByGateway:Boolean(managedByGateway),
      port,
      url:'http://127.0.0.1:'+port,
      dataDir:dir,
      controlUrl,
      publicUrl:publicUrl||null
    },
    reposCount,
    activeRepo
  }
}

const STATIC_FILES=new Map([
  ['/',['desk.html','text/html']],
  ['/openclaw-theme.css',['openclaw-theme.css','text/css']],
  ['/desk.css',['desk.css','text/css']],
  ['/dashboard.css',['dashboard.css','text/css']],
  ['/theme.js',['theme.js','text/javascript']],
  ['/mobile.js',['mobile.js','text/javascript']],
  ['/workflow.js',['workflow.js','text/javascript']],
  ['/editor.js',['editor.js','text/javascript']],
  ['/view.js',['view.js','text/javascript']]
])
for(const name of ['choices','impact','dashboard','brief','recall','followup','advice-ui','log','model-picker','jobs-ui','help','welcome']){
  STATIC_FILES.set('/'+name+'.js',[name+'.js','text/javascript'])
}

const GUIDE_IMAGES=new Set([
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

function queryGatewayPortalOrigins({port,env=process.env,timeoutMs=2500}={}){
  return new Promise(resolve=>{
    let child
    try{
      child=spawn(env?.OPENCLAW_BIN||'openclaw',['gateway','call','portal.list','--params','{}','--json'],{env,timeout:timeoutMs})
    }catch{
      return resolve([])
    }
    let out=''
    child.stdout?.setEncoding('utf8')
    child.stdout?.on('data',c=>{if(out.length<65536)out+=String(c)})
    child.on('error',()=>resolve([]))
    child.on('close',code=>{
      if(code!==0)return resolve([])
      const start=out.indexOf('{')
      const end=out.lastIndexOf('}')
      if(start<0||end<=start)return resolve([])
      try{
        const parsed=JSON.parse(out.slice(start,end+1))
        const list=Array.isArray(parsed?.portals)?parsed.portals:[]
        const origins=[]
        const seen=new Set()
        for(const p of list){
          if(Number(p?.port)!==Number(port))continue
          const rawUrl=typeof p?.publicUrl==='string'&&p.publicUrl.trim()?p.publicUrl.trim():(typeof p?.url==='string'?p.url.trim():'')
          if(!rawUrl)continue
          try{
            const u=new URL(rawUrl)
            if((u.protocol!=='https:'&&u.protocol!=='http:')||u.username||u.password)continue
            const key=u.origin.toLowerCase()
            if(seen.has(key))continue
            seen.add(key)
            origins.push(u.origin)
          }catch{}
        }
        resolve(origins)
      }catch{
        resolve([])
      }
    })
  })
}

export async function startPortalServer(opts={}){
  const env=opts.env||process.env
  const port=Number(opts.port||env.PORT||4318)
  if(!Number.isInteger(port)||port<1||port>65535)throw Error('Invalid portal port: '+port)
  const local='http://127.0.0.1:'+port
  const localOrigins=new Set([local,'http://localhost:'+port])
  const gwMeta=readOpenClawGatewayMeta({config:opts.gatewayConfig||null,env})

  const explicitPublicRaw=opts.publicUrl!==undefined?String(opts.publicUrl||'').trim():String(env.PUBLIC_URL||'').trim()
  const publicUrl=explicitPublicRaw?new URL(explicitPublicRaw):null
  const extraOriginsRaw=Array.isArray(opts.allowedOrigins)
    ?opts.allowedOrigins
    :String(env.CLAWBACK_ALLOWED_ORIGINS||'').split(',').map(s=>s.trim()).filter(Boolean)
  // Compare complete normalized origins including exact ports (no wildcard-port matching).
  const trustedOrigins=[]
  const seenOriginKeys=new Set()
  const pushTrusted=u=>{
    if(!u)return
    let parsed=u
    if(typeof parsed==='string'){
      try{parsed=new URL(parsed)}catch{return}
    }
    if((parsed.protocol!=='https:'&&parsed.protocol!=='http:')||parsed.username||parsed.password)return
    const k=parsed.origin.toLowerCase()
    if(seenOriginKeys.has(k))return
    seenOriginKeys.add(k)
    trustedOrigins.push(parsed)
  }
  pushTrusted(publicUrl)
  for(const raw of extraOriginsRaw)pushTrusted(raw)
  for(const u of gwMeta.allowedOrigins)pushTrusted(u)

  const allowedHosts=new Set(['127.0.0.1:'+port,'localhost:'+port,...trustedOrigins.map(u=>u.host.toLowerCase())])
  const allowedOriginSet=new Set([...[...localOrigins].map(o=>o.toLowerCase()),...trustedOrigins.map(u=>u.origin.toLowerCase())])
  // Authoritative active OpenClaw Gateway Portals targeting this exact loopback port (exact normalized origin+port, never client-supplied headers or wildcard ports).
  const listPortalsFn=typeof opts.listGatewayPortals==='function'
    ?opts.listGatewayPortals
    :(opts.managedByGateway||gwMeta.tailscaleMode==='serve'||gwMeta.tailscaleMode==='funnel'
      ?()=>queryGatewayPortalOrigins({port,env})
      :null)
  let gwPortalOrigins=[]
  let gwPortalSet=new Set()
  let gwPortalAt=0
  const GW_PORTAL_TTL_MS=15_000
  const GW_PORTAL_MISS_COOLDOWN_MS=2_000
  async function refreshGatewayPortals(forceOnMiss=false){
    if(!listPortalsFn)return
    const age=Date.now()-gwPortalAt
    if(!forceOnMiss&&gwPortalAt&&age<GW_PORTAL_TTL_MS)return
    if(forceOnMiss&&gwPortalAt&&age<GW_PORTAL_MISS_COOLDOWN_MS)return
    gwPortalAt=Date.now()
    try{
      const raw=await Promise.resolve(listPortalsFn({port}))
      const clean=[]
      const nextSet=new Set()
      for(const item of Array.isArray(raw)?raw:[]){
        const str=typeof item==='string'?item:(Number(item?.port)===port?(item?.publicUrl||item?.url||''):'')
        if(!str)continue
        try{
          const u=new URL(str)
          if((u.protocol!=='https:'&&u.protocol!=='http:')||u.username||u.password)continue
          const k=u.origin.toLowerCase()
          if(nextSet.has(k))continue
          nextSet.add(k)
          clean.push(u.origin)
        }catch{}
      }
      gwPortalOrigins=clean
      gwPortalSet=nextSet
    }catch{}
  }
  function isAllowedHost(rawHost){
    if(!rawHost)return false
    const clean=String(rawHost).trim().toLowerCase()
    if(allowedHosts.has(clean))return true
    for(const orig of gwPortalOrigins){
      try{if(new URL(orig).host.toLowerCase()===clean)return true}catch{}
    }
    return false
  }
  async function isAllowedOrigin(rawOrigin){
    if(!rawOrigin)return false
    let parsed
    try{parsed=new URL(String(rawOrigin).trim())}catch{return false}
    const key=parsed.origin.toLowerCase()
    if(allowedOriginSet.has(key))return true
    if(gwPortalSet.has(key))return true
    if(listPortalsFn){
      await refreshGatewayPortals(true)
      if(gwPortalSet.has(key))return true
    }
    return false
  }
  const currentFrameAncestors=()=>["'self'",...trustedOrigins.map(u=>u.origin),...gwPortalOrigins].join(' ')

  const dir=resolveDefaultDataDir({explicitDir:opts.dir,env,stateDir:opts.stateDir})
  const authToken=ensurePortalToken({explicitToken:opts.authToken,dir,env})
  const DEFAULT_SESSION_TTL_MS=12*60*60*1000
  const MAX_ACTIVE_SESSIONS=128
  const sessionTtlMs=Number.isFinite(Number(opts.sessionTtlMs))&&Number(opts.sessionTtlMs)>0
    ?Number(opts.sessionTtlMs)
    :DEFAULT_SESSION_TTL_MS
  const activeSessions=new Map()
  const pruneSessions=(nowMs=Date.now())=>{
    for(const [k,entry] of activeSessions){
      if(!entry||entry.expiresAt<=nowMs)activeSessions.delete(k)
    }
    while(activeSessions.size>MAX_ACTIVE_SESSIONS){
      const oldest=activeSessions.keys().next().value
      if(oldest===undefined)break
      activeSessions.delete(oldest)
    }
  }
  const sessionSecret=randomBytes(32)
  const csrfSecret=randomBytes(32)
  const signSession=sid=>createHmac('sha256',sessionSecret).update(sid).digest('hex')
  const deriveCsrf=sid=>createHmac('sha256',csrfSecret).update(sid).digest('hex')
  const parseSignedSession=req=>{
    const raw=parseCookies(req.headers.cookie)[SESSION_COOKIE_NAME]||''
    const dot=raw.indexOf('.')
    if(dot<=0)return null
    const sid=raw.slice(0,dot)
    const sig=raw.slice(dot+1)
    if(!/^[a-f0-9]{32,96}$/i.test(sid))return null
    if(!safeEqualText(sig,signSession(sid)))return null
    return sid
  }
  const verifySessionCookie=req=>{
    const sid=parseSignedSession(req)
    if(!sid)return null
    const entry=activeSessions.get(sid)
    const nowMs=Date.now()
    if(!entry||entry.expiresAt<=nowMs){
      if(entry)activeSessions.delete(sid)
      return null
    }
    entry.lastSeenAt=nowMs
    return {kind:'session',sid,csrf:deriveCsrf(sid)}
  }
  const authenticateRequest=req=>{
    const bearer=extractBearer(req.headers.authorization)
    if(bearer&&safeEqualText(bearer,authToken))return {kind:'bearer',sid:null,csrf:null}
    return verifySessionCookie(req)
  }
  const authorizeWriteRequest=req=>{
    const auth=authenticateRequest(req)
    if(!auth)return {ok:false,status:401,error:'Authentication required. Sign in with your Clawback Portal token.'}
    if(auth.kind==='bearer')return {ok:true,auth}
    const suppliedCsrf=String(req.headers['x-clawback-csrf']||'').trim()
    if(!safeEqualText(suppliedCsrf,auth.csrf)){
      return {ok:false,status:403,error:'Missing or invalid CSRF token. Reload Clawback to refresh your session.'}
    }
    return {ok:true,auth}
  }
  const authFailures=[]
  const AUTH_RATE_WINDOW_MS=60_000
  const AUTH_RATE_MAX_FAILURES=8
  const isAuthRateLimited=()=>{
    const cutoff=Date.now()-AUTH_RATE_WINDOW_MS
    while(authFailures.length&&authFailures[0]<=cutoff)authFailures.shift()
    return authFailures.length>=AUTH_RATE_MAX_FAILURES
  }
  const recordAuthFailure=()=>{
    const nowMs=Date.now()
    const cutoff=nowMs-AUTH_RATE_WINDOW_MS
    while(authFailures.length&&authFailures[0]<=cutoff)authFailures.shift()
    authFailures.push(nowMs)
  }
  const clearAuthFailures=()=>{authFailures.length=0}

  const privateRepo=opts.privateRepo!==undefined?opts.privateRepo:env.CLAWBACK_PRIVATE_REPO
  const sandboxWriteEnabled=opts.sandboxWrite!==undefined?Boolean(opts.sandboxWrite):env.CLAWBACK_SANDBOX_WRITE==='1'
  const tailscaleHttpsControl=(gwMeta.tailscaleMode==='serve'||gwMeta.tailscaleMode==='funnel')
    ?gwMeta.allowedOrigins.find(u=>u.protocol==='https:')
    :null
  const controlRaw=opts.controlUrl!==undefined&&String(opts.controlUrl||'').trim()
    ?String(opts.controlUrl).trim()
    :(typeof env.CLAWBACK_CONTROL_URL==='string'&&env.CLAWBACK_CONTROL_URL.trim())||(tailscaleHttpsControl?(tailscaleHttpsControl.origin+'/'):('http://127.0.0.1:'+gwMeta.gatewayPort+'/'))
  // Operator configuration only. No Gateway credentials or commands in the desk.
  const control=new URL(controlRaw)
  if(control.protocol!=='https:'&&!(control.protocol==='http:'&&['127.0.0.1','localhost','[::1]'].includes(control.hostname))
    ||control.username||control.password||control.search||control.hash)throw Error('Use a token-free HTTPS or loopback Control UI URL.')
  const controlBase=control.pathname.replace(/\/?$/,'')
  control.pathname=controlBase+'/new'
  const newSession=control.href
  const chatControl=new URL(control.href)
  chatControl.pathname=controlBase+'/chat'
  const chatBase=chatControl.href

  const reader=privateRepo?await privateReader(privateRepo):undefined
  const writer=privateRepo&&sandboxWriteEnabled?await privateWriter(privateRepo):null
  const actor=opts.actor||{id:env.CLAWBACK_ACTOR_ID||'local-maintainer',role:'maintainer',mode:opts.managedByGateway?'gateway':'standalone'}
  const managedByGateway=Boolean(opts.managedByGateway)

  const repoMgr=await createRepoManager(dir,{actor,privateRepo,allowLiveWrites:privateRepo?sandboxWriteEnabled:true,adapters:privateRepo?{reader,writer}:null})
  const jobs=createJobManager({maxConcurrent:2})
  let sandbox,practice,running,draftRunning
  let readinessCache=null
  let readinessAt=0
  const READINESS_TTL_MS=25_000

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

  function queueAutoAdviceForGroup(db,groupId,{force=false}={}){
    if(!groupId)return null
    const st=db.list()
    const g=st.groups.find(x=>x.id===groupId)
    if(!g)return null
    if(!force&&g.advice)return null
    return startBackgroundJob(db,{kind:'advise',targetKind:'group',id:groupId})
  }
  function queueAutoAdviceForThread(db,key,{force=false}={}){
    if(!key)return null
    const st=db.list()
    const row=st.inbox.find(r=>r.packet.key.toLowerCase()===String(key).toLowerCase())
    if(!row||row.decision)return null
    if(!force&&row.advice)return null
    return startBackgroundJob(db,{kind:'advise',targetKind:'thread',key:row.packet.key,version:row.version})
  }
  async function runClusterAndAdvisePipeline(db,seedKeys,{progress,signal}={}){
    const keys=[...new Set((Array.isArray(seedKeys)?seedKeys:[]).map(k=>String(k||'').trim()).filter(Boolean))]
    let clustered=0, standalone=0, pulled=0
    const touchedGroups=new Set()
    const touchedThreads=new Set()
    for(const [idx,key] of keys.entries()){
      signal?.throwIfAborted()
      const nowState=db.list()
      const inGroup=nowState.groups.find(g=>g.items.some(i=>i.key.toLowerCase()===key.toLowerCase()))
      if(inGroup){
        if(!touchedGroups.has(inGroup.id)){
          touchedGroups.add(inGroup.id)
          queueAutoAdviceForGroup(db,inGroup.id)
        }
        continue
      }
      const row=nowState.inbox.find(r=>r.packet.key.toLowerCase()===key.toLowerCase())
      if(!row||row.decision||row.draft)continue
      progress?.('Clustering case '+(idx+1)+'/'+keys.length+' (#'+row.packet.id+')…')
      try{
        const res=await db.expandSeed({key:row.packet.key,maxThreads:36,includeSearch:true,createGroup:true},{progress,signal})
        if(res?.groupId){
          clustered++
          pulled+=Number(res.added||0)
          if(!touchedGroups.has(res.groupId)){
            touchedGroups.add(res.groupId)
            queueAutoAdviceForGroup(db,res.groupId)
          }
        }else{
          standalone++
          if(!touchedThreads.has(row.packet.key)){
            touchedThreads.add(row.packet.key)
            queueAutoAdviceForThread(db,row.packet.key)
          }
        }
      }catch(err){
        if(signal?.aborted)throw err
        standalone++
        if(!touchedThreads.has(row.packet.key)){
          touchedThreads.add(row.packet.key)
          queueAutoAdviceForThread(db,row.packet.key)
        }
      }
    }
    return {clustered,standalone,pulled,groups:touchedGroups.size,threads:touchedThreads.size}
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
        {dedupeKey:'verify:'+repo+':'+targetKind+':'+targetId,repo,kind:'verify',title:'Verify against main · '+label,stage:'Checking default branch & PRs…',queuedStage:'Queued for verification…',pooled:true,href,retryPayload},
        async({progress,signal})=>{
          const res=await db.verifyAgainstMain({kind:targetKind,id:input?.id,key:input?.key},{chatBase,progress,signal})
          return {href:res.href||href,summary:res.summary||'Verified against main and updated closure plan.'}
        }
      )
    }

    if(kind==='advise'){
      if(input&&Object.prototype.hasOwnProperty.call(input,'sandbox')){
        throw Error('Client advice requests cannot supply sandbox enforcement evidence.')
      }
      const targetKind=input?.targetKind==='thread'?'thread':'group'
      if(targetKind==='group'){
        const g=state.groups.find(x=>x.id===input?.id)
        const href=g?'#group/'+g.id:'#home'
        return jobs.start(
          {dedupeKey:'advise:'+repo+':group:'+(input?.id||''),repo,kind:'advise',title:'OpenClaw closure plan · '+(g?clipTitle(g.question):'case'),stage:'Assessing threads & open PRs…',queuedStage:'Queued for OpenClaw advice…',pooled:true,href,retryPayload},
          async({progress,signal})=>{
            const adv=await db.adviseGroupCase({id:input?.id,verification:input?.verification},{progress,signal})
            return {href,summary:adv?.outcome?(adv.outcome+(adv.summary?' — '+adv.summary:'')):(adv?.summary||'Closure plan updated.')}
          }
        )
      }
      const href=input?.key?'#case/'+encodeURIComponent(input.key):'#home'
      return jobs.start(
        {dedupeKey:'advise:'+repo+':thread:'+(input?.key||''),repo,kind:'advise',title:'OpenClaw advice · #'+(String(input?.key||'').split('#').pop()||'thread'),stage:'Checking thread & main branch…',queuedStage:'Queued for OpenClaw advice…',pooled:true,href,retryPayload},
        async({progress,signal})=>{
          const curRow=db.list().inbox.find(r=>r.packet.key===input?.key)
          const version=Number.isInteger(input?.version)?input.version:curRow?.version
          const adv=await db.adviseSingleThread({key:input?.key,version,verification:input?.verification},{progress,signal})
          return {href,summary:adv?.action?(adv.action+(adv.summary?' — '+adv.summary:'')):(adv?.summary||'Advice updated.')}
        }
      )
    }

    if(kind==='expand'){
      return jobs.start(
        {dedupeKey:'expand:'+repo+':'+(input?.groupId||input?.key||input?.number||''),repo,kind:'expand',title:'Expand related threads',stage:'Scanning cross-references & PRs…',queuedStage:'Queued for expansion…',pooled:true,href:'#home',retryPayload},
        async({progress,signal})=>{
          const res=await db.expandSeed(input,{progress,signal})
          if(res?.groupId)queueAutoAdviceForGroup(db,res.groupId,{force:Boolean(res.added)})
          else if(res?.seedKey)queueAutoAdviceForThread(db,res.seedKey)
          return {
            href:res.groupId?'#group/'+res.groupId:(res.seedKey?'#case/'+encodeURIComponent(res.seedKey):'#home'),
            sourceKey:input?.key||res.seedKey||'',
            summary:res.added?'Pulled '+res.added+' related thread(s) ('+res.totalThreads+' total) — generating advice…':(res.message||'No additional related threads found.')
          }
        }
      )
    }

    if(kind==='add-thread'){
      const targetId=String(input?.groupId||input?.sourceKey||'')
      const numLabel=input?.number?'#'+input.number:'thread'
      return jobs.start(
        {dedupeKey:'add-thread:'+repo+':'+targetId+':'+(input?.number||''),repo,kind:'add-thread',title:'Add '+numLabel+' to case & investigate',stage:'Fetching '+numLabel+' from GitHub…',queuedStage:'Queued to add '+numLabel+'…',pooled:true,href:input?.groupId?'#group/'+input.groupId:'#home',retryPayload},
        async({progress,signal})=>{
          const res=await db.addThreadToCase(input,{progress,signal})
          return {
            href:'#group/'+res.groupId,
            sourceKey:input?.sourceKey||'',
            summary:'Added '+res.addedType+' #'+res.addedNumber+' ('+res.scope+') and updated closure plan ('+res.totalThreads+' threads).'
          }
        }
      )
    }

    if(kind==='intake'){
      const seedKeys=Array.isArray(input?.keys)&&input.keys.length
        ?input.keys
        :state.inbox.filter(r=>!r.decision&&!r.draft).map(r=>r.packet.key)
      return jobs.start(
        {dedupeKey:'intake:'+repo,repo,kind:'intake',title:'Cluster & advise cases',stage:'Clustering '+seedKeys.length+' scanned thread(s)…',href:'#home',retryPayload},
        async({progress,signal})=>{
          const res=await runClusterAndAdvisePipeline(db,seedKeys,{progress,signal})
          const parts=[]
          if(res.clustered)parts.push(res.clustered+' clustered case'+(res.clustered===1?'':'s')+(res.pulled?' (+'+res.pulled+' related)':''))
          if(res.standalone)parts.push(res.standalone+' standalone thread'+(res.standalone===1?'':'s'))
          return {
            href:'#home',
            summary:parts.length?('Prepared '+parts.join(' · ')+' — OpenClaw advice queued.'):'Inbox cases are ready.'
          }
        }
      )
    }

    if(kind==='load-next'){
      const b=state.batch||{}
      const targetRepo=input?.repo||b.repo||repo
      const limit=Math.max(1,Math.min(10,Number(input?.limit)||b.limit||5))
      const order=input?.order||b.order||'oldest'
      const includePRs=input?.includePRs!==undefined?Boolean(input.includePRs):(b.includePRs!==false)
      return jobs.start(
        {dedupeKey:'load-next:'+targetRepo,repo:targetRepo,kind:'load-next',title:'Load next '+limit+' case'+(limit===1?'':'s'),stage:'Fetching next '+limit+' open threads from GitHub…',href:'#home',retryPayload},
        async({progress,signal})=>{
          if(!targetRepo)throw Error('Connect a repository first.')
          const loaded=await db.load({repo:targetRepo,order,limit,includePRs,append:true})
          const addedKeys=Array.isArray(loaded?.addedKeys)?loaded.addedKeys:[]
          if(!addedKeys.length){
            return {href:'#home',summary:'No more unread open threads found in '+targetRepo+'.'}
          }
          const res=await runClusterAndAdvisePipeline(db,addedKeys,{progress,signal})
          const parts=['Loaded '+addedKeys.length+' new thread'+(addedKeys.length===1?'':'s')]
          if(res.clustered)parts.push(res.clustered+' clustered case'+(res.clustered===1?'':'s')+(res.pulled?' (+'+res.pulled+' related)':''))
          return {href:'#home',summary:parts.join(' · ')+' — OpenClaw advice running.'}
        }
      )
    }

    if(kind==='refresh'){
      return jobs.start(
        {dedupeKey:'refresh:'+repo,repo,kind:'refresh',title:'Refresh & expand inbox',stage:'Refreshing open threads from GitHub…',href:'#home',retryPayload},
        async({progress,signal})=>{
          const res=await db.refreshInbox({expand:input?.expand!==false},{progress,signal})
          const added=(res.expanded||[]).reduce((sum,x)=>sum+(x.added||0),0)
          const nowState=db.list()
          for(const g of nowState.groups)queueAutoAdviceForGroup(db,g.id)
          for(const r of nowState.inbox)queueAutoAdviceForThread(db,r.packet.key)
          return {href:'#home',summary:'Refreshed '+res.refreshed+' thread(s)'+(added?' · pulled '+added+' related':'')+'.'}
        }
      )
    }

    if(kind==='suggest'){
      return jobs.start(
        {dedupeKey:'suggest:'+repo,repo,kind:'suggest',title:'Cluster loaded threads',stage:'Scanning ungrouped threads…',href:'#threads',retryPayload},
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
        {dedupeKey:'evaluate:'+repo+':'+(input?.id||''),repo,kind:'evaluate',title:'Evaluate policy · '+clipTitle(input?.policy||g?.question||'case',48),stage:'Evaluating trade-offs & drafting replies…',queuedStage:'Queued for policy evaluation…',pooled:true,href,retryPayload},
        async({progress,signal})=>{
          const res=await db.evaluateCase({id:input?.id,version:input?.version,policy:input?.policy},{progress,signal})
          return {href,summary:'Policy evaluated and added to options.',selectChoice:Number.isInteger(res?.choice)?res.choice:undefined}
        }
      )
    }

    if(kind==='prepare'){
      const keys=(input?.items||[]).map(i=>i.key).sort().join(',')
      return jobs.start(
        {dedupeKey:'prepare:'+repo+':'+keys,repo,kind:'prepare',title:'Compare options · '+clipTitle(input?.focus||'selected threads',48),stage:'Comparing policy options & drafting replies…',queuedStage:'Queued for comparison…',pooled:true,href:'#home',retryPayload},
        async({progress,signal})=>{
          const res=await db.prepareCase(input,{progress,signal})
          return {href:res?.id?'#group/'+res.id:'#home',summary:'Prepared options for '+(input?.items?.length||0)+' threads.'}
        }
      )
    }

    throw Error('Unsupported background job kind: '+kind)
  }

  const enableFixtureRoutes=Boolean(opts.enableFixtureRoutes||env.CLAWBACK_ENABLE_FIXTURE_ROUTES==='1')
  const server=createServer(async(req,res)=>{
    res.setHeader('Cache-Control','no-store')
    res.setHeader('Content-Security-Policy',"default-src 'self'; base-uri 'none'; form-action 'none'; frame-ancestors "+currentFrameAncestors())
    res.setHeader('X-Content-Type-Options','nosniff')
    if(!isAllowedHost(req.headers.host))return res.writeHead(403).end()
    const [url,qs='']=req.url.split('?')
    const params=new URLSearchParams(qs)
    if(!enableFixtureRoutes&&(url==='/practice'||url.startsWith('/practice/')||url==='/example'||url.startsWith('/example/'))){
      return res.writeHead(404).end()
    }
    const training=enableFixtureRoutes&&url.startsWith('/practice/')
    const example=enableFixtureRoutes&&url.startsWith('/example/')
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
        // Public minimal liveness check (exposes no repository, config, path, or user data)
        if(path==='/health')return send({ok:true})
        // Auth handshake status check (exposes only boolean authentication state + CSRF token for an already-authenticated session)
        if(path==='/auth/status'){
          const auth=authenticateRequest(req)
          if(!auth)return send({authenticated:false})
          return send({authenticated:true,csrf:auth.csrf||null})
        }
        if(path.startsWith('/guide/')){
          const imgName=path.slice('/guide/'.length)
          if(!GUIDE_IMAGES.has(imgName))return res.writeHead(404).end()
          return res.writeHead(200,{'Content-Type':'image/png'}).end(readFileSync(new URL('guide/'+imgName,import.meta.url)))
        }
        if(path==='/custom-theme.css'){
          const auth=authenticateRequest(req)
          if(!auth)return res.writeHead(200,{'Content-Type':'text/css; charset=utf-8'}).end('')
          const db=activeDb()
          return res.writeHead(200,{'Content-Type':'text/css; charset=utf-8'}).end(db.customThemeCss())
        }
        const file=STATIC_FILES.get(path)
        if(file){
          return res.writeHead(200,{'Content-Type':file[1]+'; charset=utf-8'}).end(readFileSync(new URL(file[0],import.meta.url)))
        }

        // Application-layer authentication gate on EVERY sensitive GET endpoint.
        const auth=authenticateRequest(req)
        if(!auth){
          return res.writeHead(401,{'Content-Type':'application/json'}).end(JSON.stringify({error:'Authentication required. Sign in with your Clawback Portal token.'}))
        }
        if(repoMgr.pinned&&reqRepo&&reqRepo.toLowerCase()!==String(privateRepo||'').toLowerCase()){
          return res.writeHead(403,{'Content-Type':'application/json'}).end(JSON.stringify({error:'Repository access is pinned to '+privateRepo+'.'}))
        }

        if(path==='/queue'){
          const db=activeDb()
          if(training)return send({...db.list(),privateRepo})
          return send({
            ...db.list(),
            privateRepo,
            activeRepo:example?'':repoMgr.activeRepo(),
            repos:example?[]:repoMgr.listRepos(),
            pinned:repoMgr.pinned,
            managedByGateway,
            newSession:example?undefined:newSession,
            chatBase:example?undefined:chatBase
          })
        }
        if(path==='/repos'){
          return send({active:repoMgr.activeRepo(),repos:repoMgr.listRepos(),pinned:repoMgr.pinned})
        }
        if(path==='/readiness'){
          const refresh=params.get('refresh')==='1'
          if(!refresh&&readinessCache&&Date.now()-readinessAt<READINESS_TTL_MS){
            return send({...readinessCache,reposCount:repoMgr.listRepos().length,activeRepo:repoMgr.activeRepo()})
          }
          const db=activeDb()
          const ready=await probeReadiness({
            db,
            env,
            gatewayConfig:opts.gatewayConfig||null,
            stateDir:opts.stateDir||'',
            managedByGateway,
            port,
            dir,
            controlUrl:controlRaw,
            publicUrl:publicUrl?.origin||trustedOrigins[0]?.origin||'',
            reposCount:repoMgr.listRepos().length,
            activeRepo:repoMgr.activeRepo(),
            refresh
          })
          readinessCache=ready
          readinessAt=Date.now()
          return send(ready)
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
        return res.writeHead(404).end()
      }

      if(req.method!=='POST'||!(await isAllowedOrigin(req.headers.origin))||req.headers['content-type']!=='application/json')return res.writeHead(403).end()

      // Session sign-in / sign-out endpoints (validate master portal token OR single-use 2-minute unlock code).
      if(path==='/auth/session'){
        if(isAuthRateLimited()){
          return res.writeHead(429,{'Content-Type':'application/json'}).end(JSON.stringify({error:'Too many failed sign-in attempts. Wait a minute and request a fresh unlock code in OpenClaw chat.'}))
        }
        let authRaw=''
        req.setEncoding('utf8')
        for await(const chunk of req){authRaw+=chunk;if(authRaw.length>4096)return res.writeHead(413).end()}
        let parsedBody={}
        try{parsedBody=authRaw?JSON.parse(authRaw):{}}catch{return res.writeHead(400).end()}
        const supplied=String(parsedBody?.token||parsedBody?.code||extractBearer(req.headers.authorization)||'').trim()
        const validMaster=safeEqualText(supplied,authToken)
        const validCode=!validMaster&&consumeUnlockCode({dir,code:supplied})
        if(!validMaster&&!validCode){
          recordAuthFailure()
          return res.writeHead(401,{'Content-Type':'application/json'}).end(JSON.stringify({error:'Invalid or expired unlock code / Portal token. Ask Clawback in chat for a fresh unlock code.'}))
        }
        clearAuthFailures()
        const nowMs=Date.now()
        pruneSessions(nowMs)
        const sid=randomBytes(24).toString('hex')
        const sig=signSession(sid)
        const csrf=deriveCsrf(sid)
        activeSessions.set(sid,{createdAt:nowMs,lastSeenAt:nowMs,expiresAt:nowMs+sessionTtlMs})
        const maxAgeSec=Math.max(1,Math.floor(sessionTtlMs/1000))
        const isHttps=String(req.headers.origin||'').startsWith('https://')
        const cookie=SESSION_COOKIE_NAME+'='+sid+'.'+sig+'; HttpOnly; SameSite=Strict; Path=/; Max-Age='+maxAgeSec+(isHttps?'; Secure':'')
        res.setHeader('Set-Cookie',cookie)
        return send({ok:true,authenticated:true,csrf,expiresAt:new Date(nowMs+sessionTtlMs).toISOString(),method:validCode?'unlock_code':'token'})
      }
      if(path==='/auth/logout'){
        const sid=parseSignedSession(req)
        if(sid)activeSessions.delete(sid)
        const isHttps=String(req.headers.origin||'').startsWith('https://')
        res.setHeader('Set-Cookie',SESSION_COOKIE_NAME+'=; HttpOnly; SameSite=Strict; Path=/; Max-Age=0'+(isHttps?'; Secure':''))
        return send({ok:true,authenticated:false})
      }

      // Enforce application-layer authentication + CSRF protection on EVERY privileged POST endpoint.
      const authGate=authorizeWriteRequest(req)
      if(!authGate.ok){
        return res.writeHead(authGate.status,{'Content-Type':'application/json'}).end(JSON.stringify({error:authGate.error}))
      }
      if(repoMgr.pinned&&reqRepo&&reqRepo.toLowerCase()!==String(privateRepo||'').toLowerCase()){
        return res.writeHead(403,{'Content-Type':'application/json'}).end(JSON.stringify({error:'Repository access is pinned to '+privateRepo+'.'}))
      }
      if(training&&!['/case/draft','/case/record','/case/evaluate','/case/redraft','/case/option','/decision/mark','/decision/apply-followup','/recall','/settings','/theme/import'].includes(path))return res.writeHead(404).end()
      const db=training?practice:example?sandbox:(repoMgr.deskForRepo(reqRepo)||repoMgr.activeDesk())
      if(!db)throw Error('Open the example before saving.')
      const budget=path.startsWith('/case/')?db.caseBudget():16000
      let raw=''
      req.setEncoding('utf8')
      for await(const chunk of req){raw+=chunk;if(raw.length>budget)throw Error('Too large')}
      const input=JSON.parse(raw)

      if((path==='/thread/advise'||path==='/case/advise'||path==='/jobs/run')&&input&&Object.prototype.hasOwnProperty.call(input,'sandbox')){
        return res.writeHead(400,{'Content-Type':'application/json'}).end(JSON.stringify({error:'Client requests cannot supply sandbox enforcement evidence.'}))
      }
      if(repoMgr.pinned&&['/repos/add','/repos/switch','/repos/remove'].includes(path)){
        return res.writeHead(403,{'Content-Type':'application/json'}).end(JSON.stringify({error:'Repository switching is disabled in pinned mode.'}))
      }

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
        readinessCache=null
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
        const connectedRes=!repoMgr.pinned
          ?await repoMgr.addRepo(input?.repo)
          :await db.connectRepo(input)
        if(input?.dryRun===true){
          const targetDesk=repoMgr.deskForRepo(connectedRes?.connected?.repo||input?.repo)||repoMgr.activeDesk()
          const updatedSettings=targetDesk.updateSettings({dryRun:true})
          connectedRes.settings=updatedSettings
          connectedRes.trainingMode=true
          connectedRes.sandboxWrite=false
          if(!repoMgr.pinned)connectedRes.repos=repoMgr.listRepos()
        }
        readinessCache=null
        return send(connectedRes)
      }
      if(path==='/followup/sync')return send(await db.syncFollowUp({decisionId:input?.decisionId||null,key:input?.key||null}))
      if(path==='/decision/refresh-pr')return send(await db.refreshDecisionPr(input))
      if(path==='/decision/refresh-head')return send(await db.refreshDecisionItemHead(input))
      if(path==='/decision/execute')return send(await db.executeAction(input))
      if(path==='/decision/run')return send(await db.runDecision(input))
      if(path==='/decision/link-pr')return send(await db.linkDecisionPr(input))
      if(path==='/decision/reopen')return send(await db.reopenAction(input))
      if(path==='/case/join')return send(db.joinCase(input))
      if(path==='/case/add-thread')return send(await db.addThreadToCase(input))
      if(path==='/scan'){
        const scanned=await db.load(input)
        if(!example&&!training&&input?.autoPrepare!==false){
          const addedKeys=Array.isArray(scanned?.addedKeys)?scanned.addedKeys:[]
          if(input?.number&&addedKeys.length){
            queueAutoAdviceForThread(db,addedKeys[0])
          }else if(addedKeys.length){
            startBackgroundJob(db,{kind:'intake',keys:addedKeys})
          }
        }
        return send(scanned)
      }
      if(path==='/review')return send(await db.review(input))
      if(path==='/draft')return send(db.draft(input))
      if(path==='/decision')return send(await db.record(input))
      if(path==='/reconcile')return send(await db.reconcile(input))
      res.writeHead(404).end()
    }catch(e){res.writeHead(409).end(e.message)}
  })

  await new Promise((resolve,reject)=>{
    server.once('error',reject)
    server.listen(port,'127.0.0.1',()=>{
      server.off('error',reject)
      resolve()
    })
  })

  const first=repoMgr.activeDesk()
  first.hydratePrStats?.().catch(()=>{})
  first.getModels?.().catch(()=>{})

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

  let closed=false
  async function close(){
    if(closed)return
    closed=true
    clearInterval(syncTimer)
    activeSessions.clear()
    await new Promise(resolve=>server.close(()=>resolve()))
    try{practice?.close?.()}catch{}
    try{sandbox?.close?.()}catch{}
    repoMgr.close()
  }

  return {server,port,url:local,authUrl:local+'/#token='+authToken,authToken,dir,close}
}
