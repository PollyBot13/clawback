// Cross-session decision recall:
// - recallDecisions(): permissive manual search for the Decisions tab search box.
// - recallForThread() / recallForGroup(): high-precision automatic recall for Inbox & AI prompts.
import {summary} from './impact.js'

const synonyms=[
  ['tab','keyboard','focus','accessibility','a11y','navigation','place','outline','screen','reader'],
  ['color','colour','blue','pink','theme','contrast','style','styling','appearance','cosmetic','button','override','shape','radius','corner','corners','round','rounder'],
  ['retry','retries','timeout','timed','duplicate','duplicates','idempotent','idempotency','receipt','receipts','acknowledgment','acknowledgement','job','jobs','overnight','cron'],
  ['csv','json','spreadsheet','excel','export','exports','download','downloads','invoice','invoices','format','zero','zeroes','zeros','leading','importer'],
  ['reaction','reactions','emoji','feedback','activation'],
  ['secret','secrets','credential','credentials','redact','redaction','redacted','mask','masked','masking','egress','vault','broker','plaintext','apikey','token']
]
const stop=new Set([
  'on','in','to','of','is','it','as','at','by','or','no','so','an','be','we','my','up','if','do',
  'the','and','for','with','that','this','from','when','what','where','which','does','have','been',
  'into','about','their','there','would','could','should','cant','cannot','dont','doesnt','after',
  'before','more','than','only','just','your','they','them','will','were','also','not','but','can',
  'has','had','are','was','all','any','our','out','one','two','now','how','why','who','its','per',
  'via','yet','still','even','both','each','some','such','like','same','other','then','here','while'
])
// Boilerplate words common across GitHub issues/PRs that must never trigger automatic cross-topic recall.
const autoBoilerplate=new Set([
  ...stop,
  'fix','fixes','fixed','feat','feature','bug','bugs','issue','issues','pull','pr','prs','request','requests',
  'add','adds','added','adding','update','updates','updated','change','changes','changed','support','supports',
  'allow','allows','allowed','enable','enabled','disable','disabled','error','errors','fail','fails','failed',
  'failure','test','tests','testing','config','configured','configuration','option','options','default','defaults',
  'value','values','mode','file','files','line','lines','code','path','paths','user','users','impact','problem',
  'solves','behavior','expected','actual','steps','reproduce','regression','version','core','runtime','model',
  'models','agent','agents','provider','providers','review','reviewer','check','checks','status','state','data',
  'list','type','name','text','body','message','messages','session','sessions','tool','tools','command','commands',
  'run','running','exec','execute','execution','server','client','api','url','link','http','https','log','logs',
  'output','outputs','input','inputs','result','results','response','return','returns','call','calls','handle',
  'handling','process','task','tasks','system','app','apps','control','ui','web','view','page','click','use',
  'uses','used','using','work','works','working','make','makes','made','need','needs','want','wants','keep',
  'open','close','closed','never','always','every','without','instead','through','across','already','current',
  'currently','different','github','main','branch','commit','patch','diff','merge','merged','build','docker',
  'linux','macos','windows','ios','android','telegram','discord','slack','channel','channels','plugin','plugins',
  'new','get','set','read','write','load','save','start','stop','send','show','create','delete','remove',
  '2024','2025','2026','2027'
])

function tokenize(text,drop=stop){
  return [...new Set((text||'').toLowerCase().match(/[a-z0-9#_-]{2,}/g)||[])]
    .filter(t=>!drop.has(t)&&!/^\d+$/.test(t))
}
function repoTokens(repo){
  return new Set((repo||'').toLowerCase().split(/[^a-z0-9]+/).filter(Boolean))
}
function tokenizeAuto(text,repo=''){
  const skip=repoTokens(repo)
  return tokenize(text,autoBoilerplate).filter(t=>!skip.has(t)&&t.length>=3)
}
function expand(tokens){
  const out=new Set(tokens)
  for(const group of synonyms){
    if(tokens.some(t=>group.includes(t))){
      for(const word of group)out.add(word)
    }
  }
  return out
}

function decisionSummary(entry){
  const {id,group:g,plan,at,buckets}=entry
  const answer=plan.answer||g.plans[plan.choice].label
  const exceptions=g.items.filter((i,n)=>plan.rows[n]?.action==='Untouched'||i.exclusion)
    .map(i=>({id:i.id,type:i.type,title:i.title,why:i.why||i.exclusion||'Kept separate'}))
  const completed=buckets?.completed?.length||0
  const activeTotal=g.items.length-(buckets?.separate?.length||0)
  const waiting=(buckets?.waiting?.length||0)+(buckets?.actionNeeded?.length||0)
  const executionStatus=activeTotal===0?'Policy only':waiting===0?'Complete ('+completed+' of '+activeTotal+')':completed+' of '+activeTotal+' complete · '+waiting+' open'
  return {
    id:'D-'+id,numericId:id,at,repo:g.repo,question:g.question,answer,reason:plan.reason,
    effect:summary(plan.rows,g.items)||'Policy only',
    executionStatus,
    exceptions,
    threads:g.items.map((i,n)=>({id:i.id,type:i.type,title:i.title,action:plan.rows[n]?.action||'Untouched'}))
  }
}

// Manual Decisions tab search (high recall for short user-typed queries).
export function recallDecisions(state,query,{limit=6}={}){
  const q=(query||'').trim()
  if(!q)return []
  const rawTokens=tokenize(q)
  if(!rawTokens.length)return []
  const expanded=expand(rawTokens)
  const exactId=q.match(/\bD-(\d+)\b/i)?.[1]
  const issueNum=q.match(/#(\d+)\b/)?.[1]
  const results=[]

  for(const entry of state.groupHistory||[]){
    const card=decisionSummary(entry)
    const coreText=[card.id,card.repo,card.question,card.answer,card.reason,
      ...entry.group.items.filter((_,n)=>entry.plan.rows[n]?.action!=='Untouched').map(i=>'#'+i.id+' '+i.title+' '+(i.why||''))].join(' ')
    const excText=card.exceptions.map(e=>'#'+e.id+' '+e.title+' '+e.why).join(' ')
    const coreTokens=new Set(tokenize(coreText))
    const excTokens=new Set(tokenize(excText))

    let coreScore=0, excScore=0
    const matchedCore=[], matchedExc=[]
    if(exactId&&String(entry.id)===exactId){coreScore+=20;matchedCore.push('D-'+exactId)}
    if(issueNum){
      if(card.exceptions.some(e=>String(e.id)===issueNum)){excScore+=16;matchedExc.push('#'+issueNum)}
      else if(entry.group.items.some(i=>String(i.id)===issueNum)){coreScore+=16;matchedCore.push('#'+issueNum)}
    }
    for(const t of rawTokens){
      if(excTokens.has(t)){excScore+=5;matchedExc.push(t)}
      if(coreTokens.has(t)){coreScore+=4;matchedCore.push(t)}
    }
    for(const t of expanded){
      if(rawTokens.includes(t))continue
      if(excTokens.has(t)){excScore+=2;matchedExc.push(t)}
      if(coreTokens.has(t)){coreScore+=1.5;matchedCore.push(t)}
    }
    const score=Math.max(coreScore,excScore)+Math.min(coreScore,excScore)*0.25
    if(score<3)continue
    const isException=excScore>0&&excScore>=coreScore
    const matched=[...new Set(isException?matchedExc:matchedCore)].slice(0,5)
    results.push({
      kind:'shared',
      score,
      matchType:isException?'exception':'decision',
      guidance:isException
        ?'Matches an explicit exception kept outside '+card.id+'. Investigate separately; do not close under this ruling.'
        :'Matches recorded policy '+card.id+'. Check whether its scope and exceptions apply before acting.',
      matched,
      decision:card
    })
  }

  for(const row of state.history||[]){
    if(row.superseded)continue
    const p=row.packet, d=row.decision
    const text=[p.key,'#'+p.id,p.title,d.action,d.category,d.verdict,d.reason,d.next].filter(Boolean).join(' ')
    const tokens=new Set(tokenize(text))
    let score=0
    const matched=[]
    if(issueNum&&String(p.id)===issueNum){score+=16;matched.push('#'+issueNum)}
    for(const t of rawTokens){if(tokens.has(t)){score+=4;matched.push(t)}}
    for(const t of expanded){if(!rawTokens.includes(t)&&tokens.has(t)){score+=1.5;matched.push(t)}}
    if(score<3)continue
    results.push({
      kind:'single',
      score,
      matchType:'decision',
      guidance:'Matches prior individual decision on '+p.repo+' #'+p.id+'.',
      matched:[...new Set(matched)].slice(0,5),
      decision:{
        id:p.key,at:d.at,repo:p.repo,question:p.title,
        answer:d.category?'Close · '+d.category:d.verdict?'PR #'+d.pr+' · '+d.verdict:d.action,
        reason:d.reason,effect:d.action,
        executionStatus:row.receipt?'Closed on GitHub':'In follow-up',
        exceptions:[],threads:[{id:p.id,type:p.type||'Issue',title:p.title,action:d.action}]
      }
    })
  }

  return results.sort((a,b)=>b.score-a.score||b.decision.at.localeCompare(a.decision.at)).slice(0,limit)
}

function extractRefs(text){
  const decisionIds=new Set()
  const issueIds=new Set()
  for(const m of (text||'').matchAll(/\bD-(\d+)\b/gi))decisionIds.add(String(m[1]))
  for(const m of (text||'').matchAll(/#(\d+)\b/g))issueIds.add(String(m[1]))
  return {decisionIds,issueIds}
}

// High-precision automatic recall for an individual thread (Inbox banner + AI prompt context).
// Never unions all member threads into a bag-of-words; scores policy spine or best single exception/member.
export function recallForThread(state,packet,{limit=2}={}){
  if(!packet?.repo||!state?.groupHistory?.length)return []
  const repoLow=packet.repo.toLowerCase()
  const selfId=packet.id!=null?String(packet.id):''
  const titleTokens=tokenizeAuto(packet.title||'',packet.repo)
  const bodyTokens=tokenizeAuto((packet.body||'').slice(0,2000),packet.repo)
  const titleSet=new Set(titleTokens)
  const bodyOnly=bodyTokens.filter(t=>!titleSet.has(t))
  const refs=extractRefs((packet.title||'')+' '+(packet.body||''))
  const results=[]

  for(const entry of state.groupHistory){
    if(entry.group?.repo?.toLowerCase()!==repoLow)continue
    const card=decisionSummary(entry)

    // 1. Direct membership / explicit reference check (highest precision).
    const excExact=card.exceptions.find(e=>(selfId&&String(e.id)===selfId)||refs.issueIds.has(String(e.id)))
    if(excExact){
      results.push({
        kind:'shared',score:30,matchType:'exception',
        guidance:'Matches explicit exception #'+excExact.id+' kept outside '+card.id+'. Investigate separately; do not close under this ruling.',
        matched:['#'+excExact.id],decision:card
      })
      continue
    }
    const directDec=refs.decisionIds.has(String(entry.id))
    const directMember=entry.group.items.find(i=>!i.exclusion&&((selfId&&String(i.id)===selfId)||refs.issueIds.has(String(i.id))))
    if(directDec||directMember){
      results.push({
        kind:'shared',score:26,matchType:'decision',
        guidance:'Directly references recorded policy '+card.id+'. Check whether its scope and exceptions apply.',
        matched:[directDec?'D-'+entry.id:'#'+directMember.id],decision:card
      })
      continue
    }

    if(!titleTokens.length)continue

    // 2. Score each explicit exception individually (never unioned).
    let bestExc=null
    for(const exc of card.exceptions){
      const excTokens=new Set(tokenizeAuto(exc.title+' '+(exc.why||''),packet.repo))
      if(!excTokens.size)continue
      const titleHits=titleTokens.filter(t=>excTokens.has(t))
      const bodyHits=bodyOnly.filter(t=>excTokens.has(t))
      if(titleHits.length>=2||(titleHits.length===1&&bodyHits.length>=2)){
        const score=titleHits.length*5+Math.min(bodyHits.length,3)*2
        if(!bestExc||score>bestExc.score){
          bestExc={score,exc,matched:[...titleHits,...bodyHits].slice(0,4)}
        }
      }
    }

    // 3. Score the policy spine (question + answer + reason) — NEVER the union of 21 member threads.
    const spineTokens=new Set(tokenizeAuto([card.question,card.answer,card.reason].join(' '),packet.repo))
    const spineTitleHits=titleTokens.filter(t=>spineTokens.has(t))
    const spineBodyHits=bodyOnly.filter(t=>spineTokens.has(t))
    let spineScore=0
    let spineMatched=[]
    // Require a title anchor AND at least 2 distinct literal matches against the policy spine.
    if(spineTitleHits.length>=2||(spineTitleHits.length===1&&spineBodyHits.length>=2)){
      spineScore=spineTitleHits.length*5+Math.min(spineBodyHits.length,4)*1.5
      spineMatched=[...spineTitleHits,...spineBodyHits].slice(0,4)
    }

    if(bestExc&&bestExc.score>=spineScore){
      results.push({
        kind:'shared',score:bestExc.score,matchType:'exception',
        guidance:'Matches explicit exception #'+bestExc.exc.id+' outside '+card.id+'. Investigate separately; do not close under this ruling.',
        matched:bestExc.matched,decision:card
      })
    }else if(spineScore>=8){
      results.push({
        kind:'shared',score:spineScore,matchType:'decision',
        guidance:'Matches recorded policy '+card.id+'. Check whether its scope and exceptions apply before acting.',
        matched:spineMatched,decision:card
      })
    }
  }

  return results.sort((a,b)=>b.score-a.score||b.decision.at.localeCompare(a.decision.at)).slice(0,limit)
}

// High-precision automatic recall for a multi-thread case (used in OpenClaw case advice/split prompts).
export function recallForGroup(state,group,{limit=2}={}){
  if(!group?.repo||!state?.groupHistory?.length)return []
  const synthetic={
    repo:group.repo,
    title:group.question||'',
    body:(group.items||[]).slice(0,6).map(i=>i.title||'').join(' ')
  }
  return recallForThread(state,synthetic,{limit})
}
