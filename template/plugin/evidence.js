import {leads,protections} from './workflow.js'

export const orders={oldest:'created:asc',newest:'created:desc',quiet:'updated:asc',active:'updated:desc'}
export async function github(path) {
  const res=await fetch('https://api.github.com/'+path,{redirect:'error',signal:AbortSignal.timeout(15000)})
  if(!res.ok){
    if(res.headers.get('x-ratelimit-remaining')==='0'){
      const reset=Number(res.headers.get('x-ratelimit-reset'))
      throw Error('GitHub read limit reached. Retry '+(reset?'after '+new Date(reset*1000).toUTCString():'later')+'.')
    }
    throw Error('GitHub returned '+res.status+'. Check the public repository and reference.')
  }
  return res.json()
}

async function buildPacket(repo,item,get,lookup){
  const pr=!!item.pull_request
  const id=item.number,url='https://github.com/'+repo+(pr?'/pull/':'/issues/')+id,key=repo.toLowerCase()+'#'+id
  const prev=lookup(key)
  const needsPrMeta=pr&&!Number.isFinite(prev?.packet?.changedFiles)
  if(prev && prev.packet.updated>=item.updated_at && !needsPrMeta){
    return {packet:prev.packet,reused:true,decided:!!prev.decision}
  }
  const comments=item.comments?await get('repos/'+repo+'/issues/'+id+'/comments?per_page=100&page='+Math.ceil(item.comments/100)):[]
  const packet={key,repo,id,url,type:pr?'PR':'Issue',title:item.title,created:item.created_at,updated:item.updated_at,
    body:(item.body||'').slice(0,4500),locked:item.locked,labels:(item.labels||[]).map(l=>typeof l==='string'?l:l.name).filter(Boolean),
    author:item.user?.login,bot:item.user?.type==='Bot',
    comments:(Array.isArray(comments)?comments:[]).slice(-6).map(c=>({id:c.id,url:url+'#issuecomment-'+c.id,text:(c.body||'').slice(0,1500),author:c.user?.login,bot:c.user?.type==='Bot',created:c.created_at}))}
  packet.protected=protections({...packet,body:item.body}).length>0
  if(pr){
    const change=await get('repos/'+repo+'/pulls/'+id)
    if(change.number!==id||change.state!=='open'||change.base.repo.full_name.toLowerCase()!==repo.toLowerCase()||
      ![change.head.sha,change.base.sha].every(sha=>/^[a-f0-9]{40}$/.test(sha)))throw Error('PR changed. Scan again.')
    packet.head=change.head.sha
    packet.base=change.base.sha
    if(Number.isFinite(change.changed_files))packet.changedFiles=change.changed_files
    if(Number.isFinite(change.additions))packet.additions=change.additions
    if(Number.isFinite(change.deletions))packet.deletions=change.deletions
    if(change.base?.ref)packet.branch=change.base.ref
    if(change.draft)packet.draft=true
  }else{
    // Best-effort 1-page timeline check so PRs that reference this issue ("Fixes #N") surface as leads.
    try{
      const xrefs=await fetchTimelineXrefs(repo,id,1,get)
      const linkedPrs=[]
      const seenPr=new Set()
      for(const src of xrefs){
        if(!src?.pull_request||seenPr.has(src.number))continue
        seenPr.add(src.number)
        linkedPrs.push({id:src.number,url:'https://github.com/'+repo+'/pull/'+src.number,source:url})
      }
      if(linkedPrs.length)packet.linkedPrs=linkedPrs.slice(0,8)
    }catch{}
  }
  return {packet,reused:false,decided:!!prev?.decision}
}

// Decide which items need evidence before spending requests on comments.
export async function scan({repo,order='oldest',limit=2,includePRs=false,number,startPage=1,excludeKeys=null},get=github,lookup=()=>null){
  if(typeof repo!=='string'||!/^[-\w]+\/[\w][\w.-]*$/.test(repo)||!Object.hasOwn(orders,order)||!Number.isInteger(limit)||limit<1||limit>10)throw Error('Use owner/repo and 1–10 issues.')
  const [sort,direction]=orders[order].split(':')
  const seen=new Set(), packets=[]
  const excluded=new Set(
    excludeKeys
      ?[...excludeKeys].map(k=>String(k||'').trim().toLowerCase()).filter(Boolean)
      :[]
  )
  const repoLower=repo.toLowerCase()
  const maxPages=excluded.size?25:10
  if(!Number.isSafeInteger(startPage)||startPage<1)throw Error('Choose a valid search page.')
  if(number!==undefined&&(!Number.isSafeInteger(number)||number<1))throw Error('Enter a positive thread number.')
  for(let page=startPage; page<startPage+maxPages;page++){
    const query='repo:'+repo+' is:open'+(includePRs===true?'':' is:issue')
    const result=number?{items:[await get('repos/'+repo+'/issues/'+number)],total_count:1}:
      await get('search/issues?'+new URLSearchParams({q:query,sort,order:direction,per_page:limit,page}))
    if(result.incomplete_results&&!(Array.isArray(result.items)&&result.items.length))throw Error('Partial GitHub search. Retry later.')
    for(const item of result.items){
      const pr=!!item.pull_request
      if(number&&(item.state!=='open'||item.number!==number))throw Error('Choose an open issue or PR in this repository.')
      if((!number&&pr&&includePRs!==true)||item.state!=='open'||seen.has(item.number))continue
      seen.add(item.number)
      if(!number&&excluded.has(repoLower+'#'+item.number))continue
      const built=await buildPacket(repo,item,get,lookup)
      if(!built.reused||!built.decided)packets.push(built.packet)
      if(packets.length===limit)return packets
    }
    if(result.items.length<limit||page*limit>=result.total_count)break
    if(page===startPage+maxPages-1){
      if(packets.length)return packets
      throw Error('Search window exhausted. Continue from page '+(page+1)+' or look up a thread by number.')
    }
  }
  return packets
}

const STOPWORDS=new Set([
  'the','and','for','with','from','that','this','into','when','after','before','over','under','about','should',
  'allow','add','support','feature','request','feat','fix','bug','chore','docs','refactor','perf','test','update',
  'option','config','configurable','configure','enable','disable','prevent','make','use','using','only','more',
  'openclaw','issue','pull','plugin','message','agent','beyond','instead','without','during','still','does','dont',
  'cant','cannot','fail','fails','failing','broken','error','errors','work','working','works','needs','need','want'
])

export function extractExplicitRefs(packet){
  const text=[packet.title||'',packet.body||'',...(packet.comments||[]).filter(c=>!c.bot).map(c=>c.text||'')].join('\n')
  const ids=new Set()
  const repoEsc=(packet.repo||'').replace(/[.*+?^${}()|[\]\\]/g,'\\$&')
  for(const m of text.matchAll(/(?:^|[\s([,;:])#(\d+)\b/g)){
    const n=Number(m[1])
    if(Number.isSafeInteger(n)&&n>0&&n!==packet.id)ids.add(n)
  }
  if(repoEsc){
    const re=new RegExp('https?:\\/\\/github\\.com\\/'+repoEsc+'\\/(?:issues|pull)\\/(\\d+)\\b','gi')
    for(const m of text.matchAll(re)){
      const n=Number(m[1])
      if(Number.isSafeInteger(n)&&n>0&&n!==packet.id)ids.add(n)
    }
  }
  return [...ids]
}

export function buildRelatedQueries(packet){
  const raw=(packet.title||'')
    .replace(/^\[[^\]]+\]\s*/g,'')
    .replace(/^(?:feat|fix|bug|chore|docs|refactor|perf|feature\s*request|feature|rfc)(?:\(([^)]+)\))?\s*[:\-–—]\s*/i,(_,scope)=>scope?scope+' ':'')
  const tokens=(raw.toLowerCase().match(/[a-z0-9][a-z0-9_.-]{1,}/g)||[])
    .map(t=>t.replace(/^[-.]+|[-.]+$/g,''))
    .filter(t=>t.length>=3&&!STOPWORDS.has(t)&&!/^\d+$/.test(t))
  const unique=[...new Set(tokens)]
  if(!unique.length)return {titleQuery:'',broadQuery:''}
  const primary=unique.slice(0,3).join(' ')
  const secondary=unique.length>=4?unique.slice(0,2).join(' '):unique.slice(0,3).join(' ')
  return {
    titleQuery:primary,
    broadQuery:secondary!==primary?secondary:unique.length>=2?'"'+unique.slice(0,2).join(' ')+'"':primary
  }
}

const VIA_RANK={'explicit-ref':0,'cross-reference':1,'cross-reference-hop2':2,'title-search':3,'keyword-search':4}

async function fetchTimelineXrefs(repo,issueId,maxPages,get,signal){
  const found=[]
  const repoLower=repo.toLowerCase()
  for(let page=1;page<=maxPages;page++){
    signal?.throwIfAborted()
    let events
    try{
      events=await get('repos/'+repo+'/issues/'+issueId+'/timeline?per_page=100&page='+page)
    }catch{break}
    if(!Array.isArray(events)||!events.length)break
    for(const ev of events){
      if(ev?.event!=='cross-referenced')continue
      const src=ev.source?.issue
      if(!src||src.state!=='open')continue
      const srcRepo=src.repository?.full_name||src.repository_url?.replace('https://api.github.com/repos/','')
      if(srcRepo&&srcRepo.toLowerCase()!==repoLower)continue
      if(src.number&&src.number!==issueId)found.push(src)
    }
    if(events.length<100)break
  }
  return found
}

// Seed-and-expand discovery: pulls open cross-referenced issues/PRs (timeline BFS + explicit refs)
// plus targeted same-repo open search hits so a single seed expands into a complete decision case.
export async function discoverRelated({repo,seedPacket,maxCandidates=48,depth=2,includeSearch=true,progress=()=>{},signal},get=github){
  const candidates=new Map()
  const stats={explicitRefs:0,crossRefs:0,hop2Refs:0,searchHits:0,totalFound:0,rateLimited:false}
  const addCandidate=(item,via,linkedFrom=null)=>{
    if(!item||item.state!=='open'||!Number.isSafeInteger(item.number)||item.number===seedPacket.id)return
    const prev=candidates.get(item.number)
    if(prev){
      if(VIA_RANK[via]<VIA_RANK[prev.via])prev.via=via
      if(linkedFrom&&!prev.linkedFrom.includes(linkedFrom))prev.linkedFrom.push(linkedFrom)
      return
    }
    candidates.set(item.number,{
      id:item.number,
      type:item.pull_request?'PR':'Issue',
      title:item.title||'',
      body:(item.body||'').slice(0,900),
      labels:(item.labels||[]).map(l=>typeof l==='string'?l:l.name).filter(Boolean),
      protected:protections({title:item.title,body:item.body,labels:(item.labels||[]).map(l=>typeof l==='string'?l:l.name)}).length>0,
      via,
      linkedFrom:linkedFrom?[linkedFrom]:[],
      rawItem:item
    })
  }

  // Pass 1: Explicit #N / URL references in seed title, body, and human comments.
  const explicitIds=extractExplicitRefs(seedPacket).slice(0,12)
  if(explicitIds.length){
    progress('Checking '+explicitIds.length+' explicit reference'+(explicitIds.length===1?'':'s')+' on #'+seedPacket.id)
    for(const refId of explicitIds){
      signal?.throwIfAborted()
      try{
        const item=await get('repos/'+repo+'/issues/'+refId)
        if(item?.state==='open'&&item.number===refId){
          addCandidate(item,'explicit-ref',seedPacket.id)
          stats.explicitRefs++
        }
      }catch{}
    }
  }

  // Pass 2: GitHub timeline cross-referenced events (paginated up to 4 pages = 400 events).
  progress('Checking GitHub timeline cross-references for #'+seedPacket.id)
  const hop1=await fetchTimelineXrefs(repo,seedPacket.id,4,get,signal)
  for(const src of hop1){
    if(!candidates.has(src.number))stats.crossRefs++
    addCandidate(src,'cross-reference',seedPacket.id)
  }

  // Hop-2 BFS: expand timeline cross-references on top discovered open links to catch transitive clusters.
  if(depth>=2&&candidates.size){
    const hop1List=[...candidates.values()].slice(0,8)
    progress('Checking linked threads ('+hop1List.length+') for transitive issues & PRs')
    for(const parent of hop1List){
      if(candidates.size>=maxCandidates)break
      const hop2=await fetchTimelineXrefs(repo,parent.id,2,get,signal)
      for(const src of hop2){
        if(src.number===seedPacket.id)continue
        if(!candidates.has(src.number))stats.hop2Refs++
        addCandidate(src,'cross-reference-hop2',parent.id)
      }
    }
  }

  // Pass 3: Targeted same-repo open search (title match first, then phrase/keyword fallback when sparse).
  if(includeSearch&&candidates.size<maxCandidates){
    const {titleQuery,broadQuery}=buildRelatedQueries(seedPacket)
    if(titleQuery){
      progress('Searching open issues & PRs matching “'+titleQuery+'”')
      try{
        const q='repo:'+repo+' is:open in:title '+titleQuery
        const res=await get('search/issues?'+new URLSearchParams({q,per_page:'30',page:'1'}))
        for(const item of res?.items||[]){
          if(item.number!==seedPacket.id&&!candidates.has(item.number))stats.searchHits++
          addCandidate(item,'title-search')
        }
      }catch(err){
        if(err?.rateLimited||/rate limit|429/i.test(String(err?.message||'')))stats.rateLimited=true
      }
      if(!stats.rateLimited&&stats.searchHits<6&&broadQuery&&candidates.size<maxCandidates){
        progress('Broadening search for “'+broadQuery+'”')
        try{
          const q='repo:'+repo+' is:open '+broadQuery
          const res=await get('search/issues?'+new URLSearchParams({q,per_page:'20',page:'1'}))
          for(const item of res?.items||[]){
            if(item.number!==seedPacket.id&&!candidates.has(item.number))stats.searchHits++
            addCandidate(item,'keyword-search')
          }
        }catch(err){
          if(err?.rateLimited||/rate limit|429/i.test(String(err?.message||'')))stats.rateLimited=true
        }
      }
    }
  }

  const ordered=[...candidates.values()]
    .sort((a,b)=>(VIA_RANK[a.via]-VIA_RANK[b.via])||(b.id-a.id))
    .slice(0,maxCandidates)
  stats.totalFound=ordered.length
  return {candidates:ordered,stats}
}

export async function hydratePackets(repo,rawItems,get=github,lookup=()=>null,{concurrency=4,progress=()=>{},signal}={}){
  const results=new Array(rawItems.length)
  let nextIndex=0, done=0
  async function worker(){
    while(nextIndex<rawItems.length){
      signal?.throwIfAborted()
      const idx=nextIndex++
      const item=rawItems[idx]
      try{
        const built=await buildPacket(repo,item,get,lookup)
        results[idx]=built.packet
      }catch{
        results[idx]=null
      }
      done++
      if(done===rawItems.length||done%4===0)progress('Loaded '+done+'/'+rawItems.length+' related threads')
    }
  }
  await Promise.all(Array.from({length:Math.min(concurrency,Math.max(1,rawItems.length))},()=>worker()))
  return results.filter(Boolean)
}

export function checkLead(packet,pr){
  if(packet?.type==='PR'&&packet.id===pr){
    return {id:packet.id,url:packet.url||'https://github.com/'+packet.repo+'/pull/'+packet.id,source:packet.url}
  }
  const found=leads(packet).find(c=>c.id===pr)
  if(!found)throw Error('Choose a pull request referenced by this issue.')
  return found
}
export async function checkPatch(packet,pr,get=github){
  const ref=checkLead(packet,pr)
  const path='repos/'+packet.repo+'/pulls/'+pr
  const p=await get(path)
  if(p.number!==pr || p.base.repo.full_name.toLowerCase()!==packet.repo.toLowerCase()) throw Error('PR repository changed. Refresh the case.')
  return {...ref,title:p.title,body:(p.body||'').slice(0,4500),author:p.user?.login,
    labels:(p.labels||[]).map(l=>l.name),
    state:p.merged_at?'Merged':p.state==='closed'?'Closed without merge':p.draft?'Draft':'Open',
    head:p.head.sha,base:p.base.sha,branch:p.base.ref,count:p.changed_files,added:p.additions,removed:p.deletions}
}
export function samePatch(a,b) {
  return a.head===b.head && a.base===b.base && a.state===b.state && a.branch===b.branch
}
export async function readPatch(packet,pr,get=github){
  const before=await checkPatch(packet,pr,get)
  const path='repos/'+packet.repo+'/pulls/'+pr
  const data=await get(path+'/files?per_page=100')
  const after=await checkPatch(packet,pr,get)
  if(!samePatch(before,after))throw Error('Patch moved while loading. Refresh before reviewing.')
  let budget=450000
  const files=data.map(f=>{
    const patch=(f.patch||'').slice(0,Math.min(20000,budget))
    budget-=patch.length
    return {name:f.filename,added:f.additions,removed:f.deletions,patch,partial:!patch||patch.length<f.patch.length}
  })
  return {...after,at:new Date().toISOString(),files}
}
export async function verifyIssue(packet,get=github){
  const fresh=await get('repos/'+packet.repo+'/issues/'+packet.id)
  if(fresh.state!=='open'||fresh.updated_at!==packet.updated||!!fresh.pull_request!==(packet.type==='PR')||fresh.number!==packet.id){
    throw Error('Issue changed or closed. Scan again before saving this outcome.')
  }
  return fresh
}

// Layer 1 automatic main check (zero local setup, works on any GitHub repository):
// reads default branch tip SHA, PR mergeability/behind status vs default branch,
// and recent merged PRs matching the issue's topic so OpenClaw advice is grounded in current main.
export async function checkAgainstMain({repo,seedItem=null,prItems=[]},get=github,signal){
  if(!repo||typeof get!=='function')return null
  let defaultBranch='main', mainSha=null
  try{
    const info=await get('repos/'+repo)
    if(info?.default_branch)defaultBranch=info.default_branch
  }catch{}
  try{
    signal?.throwIfAborted()
    const tip=await get('repos/'+repo+'/commits/'+encodeURIComponent(defaultBranch))
    if(typeof tip?.sha==='string')mainSha=tip.sha
    else if(typeof tip?.commit?.sha==='string')mainSha=tip.commit.sha
  }catch{}

  const prChecks=[]
  for(const pr of (prItems||[]).slice(0,5)){
    signal?.throwIfAborted()
    try{
      const live=await get('repos/'+repo+'/pulls/'+pr.id)
      let behindBy=null, aheadBy=null, compareStatus=null
      if(live?.head?.sha&&defaultBranch){
        try{
          const cmp=await get('repos/'+repo+'/compare/'+encodeURIComponent(defaultBranch)+'...'+encodeURIComponent(live.head.sha)+'?per_page=1')
          if(typeof cmp?.behind_by==='number')behindBy=cmp.behind_by
          if(typeof cmp?.ahead_by==='number')aheadBy=cmp.ahead_by
          if(typeof cmp?.status==='string')compareStatus=cmp.status
        }catch{}
      }
      prChecks.push({
        id:pr.id,
        state:live?.merged?'merged':live?.state||'open',
        draft:Boolean(live?.draft),
        mergeable:typeof live?.mergeable==='boolean'?live.mergeable:null,
        mergeableState:typeof live?.mergeable_state==='string'?live.mergeable_state:null,
        baseRef:live?.base?.ref||defaultBranch,
        behindBy,
        aheadBy,
        compareStatus
      })
    }catch{}
  }

  const recentMerged=[]
  if(seedItem){
    const {titleQuery}=buildRelatedQueries(seedItem)
    if(titleQuery){
      signal?.throwIfAborted()
      try{
        const q='repo:'+repo+' is:pr is:merged '+titleQuery
        const res=await get('search/issues?'+new URLSearchParams({q,sort:'updated',order:'desc',per_page:'5',page:'1'}))
        for(const hit of (res?.items||[]).slice(0,5)){
          if(hit?.number&&hit.number!==seedItem.id){
            recentMerged.push({
              id:hit.number,
              title:String(hit.title||'').slice(0,140),
              closedAt:hit.closed_at||hit.updated_at||null,
              url:hit.html_url||('https://github.com/'+repo+'/pull/'+hit.number)
            })
          }
        }
      }catch{}
    }
  }

  if(!mainSha&&!prChecks.length&&!recentMerged.length)return null
  return {
    defaultBranch,
    mainSha:mainSha?mainSha.slice(0,10):null,
    prChecks,
    recentMerged,
    checkedAt:new Date().toISOString()
  }
}
