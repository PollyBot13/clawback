// Durable per-action receipts and guarded idempotent execution (Workflow 2.1 steps 5-6).
import {createHash,randomBytes} from 'node:crypto'
import {automated} from './workflow.js'
const now=()=>new Date().toISOString()

export const actionId=(decisionId,key)=>'D-'+decisionId+'/'+key
export const wantsClose=action=>action==='Close'||action==='Decline'

export function canonicalReply(text){
  return String(text||'').replace(/\r\n/g,'\n').trim()
}

export function replyDigest(text){
  return createHash('sha256').update(canonicalReply(text)).digest('hex').slice(0,24)
}

export function bindingDigest({repo,threadKey,decisionId,replyHash,nonce}){
  const payload=[
    String(repo||'').trim().toLowerCase(),
    String(threadKey||'').trim(),
    String(decisionId||'').trim(),
    String(replyHash||'').trim().toLowerCase(),
    String(nonce||'').trim().toLowerCase()
  ].join('|')
  return createHash('sha256').update(payload).digest('hex').slice(0,24)
}

export function createExecutionNonce(){
  return randomBytes(16).toString('hex')
}

export function executionMarker({actionRef,nonce,bind}){
  if(!actionRef||!/^[a-f0-9]{32}$/i.test(String(nonce||''))||!/^[a-f0-9]{24}$/i.test(String(bind||''))){
    throw Error('Execution marker requires a bound unpredictable nonce and digest.')
  }
  return '<!-- clawback:'+actionRef+' exec='+String(nonce).toLowerCase()+' sha='+String(bind).toLowerCase()+' -->'
}

export function marker(decisionId,key,{nonce,bind}={}){
  const ref=actionId(decisionId,key)
  if(!nonce||!bind){
    throw Error('Execution marker requires an unpredictable execution nonce and content binding digest.')
  }
  return executionMarker({actionRef:ref,nonce,bind})
}

function normalizeActor(raw){
  if(!raw)return {login:'',id:null}
  if(typeof raw==='string')return {login:raw.trim().toLowerCase(),id:null}
  const login=typeof raw.login==='string'?raw.login.trim().toLowerCase():''
  const id=Number.isFinite(Number(raw.id))?Number(raw.id):null
  return {login,id}
}

async function resolveExpectedActor(reader,expectedAuthor,writer){
  const explicit=normalizeActor(expectedAuthor)
  if(explicit.login)return explicit
  if(typeof writer?.resolveActor==='function'){
    try{
      const resolved=normalizeActor(await writer.resolveActor())
      if(resolved.login)return resolved
    }catch{}
  }
  if(typeof reader==='function'){
    try{
      const viewer=await reader('user')
      return normalizeActor(viewer)
    }catch{}
  }
  return {login:'',id:null}
}

function buildCommentIntent({existingIntent,repo,threadKey,decisionId,actionRef,replyText,actor}){
  const cleanRepo=String(repo||'').trim()
  const cleanThread=String(threadKey||'').trim()
  const cleanDecision=String(decisionId||'').trim()
  const cleanRef=String(actionRef||'').trim()
  const hash=replyDigest(replyText)
  const prev=existingIntent&&typeof existingIntent==='object'?existingIntent:null
  const canReuse=Boolean(
    prev
    &&String(prev.repo||'').toLowerCase()===cleanRepo.toLowerCase()
    &&prev.threadKey===cleanThread
    &&String(prev.decisionId||'')===cleanDecision
    &&prev.actionRef===cleanRef
    &&prev.replyHash===hash
    &&/^[a-f0-9]{32}$/i.test(String(prev.nonce||''))
    &&prev.bind===bindingDigest({repo:cleanRepo,threadKey:cleanThread,decisionId:cleanDecision,replyHash:hash,nonce:prev.nonce})
    &&prev.tag===executionMarker({actionRef:cleanRef,nonce:prev.nonce,bind:prev.bind})
  )
  if(canReuse){
    return {
      ...prev,
      expectedAuthor:actor?.login||prev.expectedAuthor||'',
      expectedAuthorId:actor?.id??prev.expectedAuthorId??null
    }
  }
  const nonce=createExecutionNonce()
  const bind=bindingDigest({repo:cleanRepo,threadKey:cleanThread,decisionId:cleanDecision,replyHash:hash,nonce})
  const tag=executionMarker({actionRef:cleanRef,nonce,bind})
  return {
    actionRef:cleanRef,
    repo:cleanRepo,
    threadKey:cleanThread,
    decisionId:cleanDecision,
    replyHash:hash,
    nonce,
    bind,
    tag,
    expectedAuthor:actor?.login||'',
    expectedAuthorId:actor?.id??null,
    createdAt:now()
  }
}

export function extractReceiptMarkers(text){
  const body=String(text||'')
  const out=[]
  const re=/<!--\s*clawback:([^\s>]+)(?:\s+([^]*?))?-->/gi
  let m
  while((m=re.exec(body))!==null){
    out.push({raw:m[0],actionRef:m[1],tail:(m[2]||'').trim()})
  }
  return out
}

export function hasExactActionRefMarker(text,actionRef){
  const target=String(actionRef||'').trim()
  if(!target)return false
  return extractReceiptMarkers(text).some(m=>m.actionRef===target)
}

function isExpectedCommentAuthor(comment,expectedLogin,expectedId){
  if(!expectedLogin)return false
  const authorLogin=String(comment?.user?.login||'').trim().toLowerCase()
  if(!authorLogin||authorLogin!==expectedLogin)return false
  if(expectedId!==null&&comment?.user?.id!=null&&Number(comment.user.id)!==Number(expectedId))return false
  return true
}

function matchesCommentThreadIdentity(comment,repo,issueNumber){
  const repoLow=String(repo||'').toLowerCase()
  const expectedApiSuffix='/repos/'+repoLow+'/issues/'+issueNumber
  if(typeof comment?.issue_url==='string'&&comment.issue_url.trim()){
    if(!comment.issue_url.trim().toLowerCase().endsWith(expectedApiSuffix))return false
  }
  if(typeof comment?.html_url==='string'&&comment.html_url.trim()){
    const low=comment.html_url.trim().toLowerCase()
    const issuePart='/'+repoLow+'/issues/'+issueNumber
    const prPart='/'+repoLow+'/pull/'+issueNumber
    if(!low.includes(issuePart)&&!low.includes(prPart))return false
  }
  return true
}

export function validateReceiptComment({comment,repo,issueNumber,intent,actor}){
  if(!comment||typeof comment!=='object'||typeof comment.body!=='string'){
    return {ok:false,code:'invalid_comment',reason:'Candidate GitHub comment payload is missing a body.'}
  }
  const expectedLogin=(actor?.login||intent?.expectedAuthor||'').trim().toLowerCase()
  const expectedId=actor?.id??intent?.expectedAuthorId??null
  if(!expectedLogin){
    return {ok:false,code:'unauthenticated_actor',reason:'Expected GitHub author identity could not be authenticated; refusing to trust unauthenticated comment marker.'}
  }
  const authorLogin=String(comment.user?.login||'').trim().toLowerCase()
  if(!authorLogin||authorLogin!==expectedLogin){
    return {
      ok:false,
      code:'author_mismatch',
      reason:'Marker comment author @'+(authorLogin||'unknown')+' does not match authenticated actor @'+expectedLogin+'.'
    }
  }
  if(expectedId!==null&&comment.user?.id!=null&&Number(comment.user.id)!==Number(expectedId)){
    return {
      ok:false,
      code:'author_id_mismatch',
      reason:'Marker comment author ID does not match authenticated actor @'+expectedLogin+'.'
    }
  }
  if(!matchesCommentThreadIdentity(comment,repo,issueNumber)){
    return {
      ok:false,
      code:'thread_mismatch',
      reason:'Retrieved comment repository or thread identity does not match '+repo+'#'+issueNumber+'.'
    }
  }

  const normBody=canonicalReply(comment.body)
  const suffix='\n\n'+intent.tag
  if(!normBody.endsWith(suffix)){
    return {
      ok:false,
      code:'quoted_or_forged_marker',
      reason:'Execution marker on comment #'+(comment.id||'?')+' is quoted, embedded, or has a mismatched execution token.'
    }
  }
  const prefix=normBody.slice(0,normBody.length-suffix.length)
  if(prefix.includes(intent.tag)||hasExactActionRefMarker(prefix,intent.actionRef)){
    return {
      ok:false,
      code:'quoted_or_forged_marker',
      reason:'Execution marker appears inside quoted or duplicated comment body text.'
    }
  }
  const parsedTag=intent.tag.match(/^<!-- clawback:([^\s]+)\s+exec=([a-f0-9]{32})\s+sha=([a-f0-9]{24})\s+-->$/i)
  if(!parsedTag){
    return {ok:false,code:'invalid_marker',reason:'Invalid execution marker structure.'}
  }
  const [,tagRef,tagNonce,tagBind]=parsedTag
  const expectedBind=bindingDigest({
    repo:intent.repo,
    threadKey:intent.threadKey,
    decisionId:intent.decisionId,
    replyHash:intent.replyHash,
    nonce:tagNonce
  })
  if(tagRef!==intent.actionRef||tagNonce.toLowerCase()!==intent.nonce.toLowerCase()||tagBind.toLowerCase()!==expectedBind){
    return {ok:false,code:'binding_mismatch',reason:'Execution marker binding digest does not match this approved action.'}
  }

  const actualHash=replyDigest(prefix)
  if(actualHash!==intent.replyHash){
    return {
      ok:false,
      code:'content_mismatch',
      reason:'Retrieved comment body does not match the approved reply content digest.'
    }
  }

  return {
    ok:true,
    commentId:comment.id,
    url:comment.html_url,
    author:authorLogin,
    replyHash:actualHash,
    nonce:intent.nonce,
    bind:intent.bind,
    at:comment.created_at||now()
  }
}

async function verifyCommentReceipt({reader,repo,issueNumber,intent,actor,persistedCommentId,log,operationId,mode}){
  // Step A: On retry with a persisted GitHub comment ID, fetch and validate that exact comment first.
  // Always fail closed if a real recorded receipt changed, is unreachable, or fails validation.
  if(persistedCommentId!=null&&String(persistedCommentId).trim()){
    let fetched=null
    try{
      fetched=await reader('repos/'+repo+'/issues/comments/'+encodeURIComponent(String(persistedCommentId)))
    }catch(err){
      return {
        status:'conflict',
        error:{
          code:'persisted_comment_unreachable',
          reason:'Previously recorded comment #'+persistedCommentId+' could not be retrieved for verification: '+(err?.message||'read failed')
        },
        comment:null
      }
    }
    const check=validateReceiptComment({comment:fetched,repo,issueNumber,intent,actor})
    if(check.ok)return {status:'verified',verified:check,comment:fetched}
    return {status:'conflict',error:check,comment:fetched}
  }

  // Step B: Fallback discovery across thread comments.
  // Match ONLY complete delimited receipt markers with exact actionRef equality (no substring prefix collisions),
  // and filter by the authenticated expected GitHub actor so untrusted third-party marker comments can NEVER
  // forge a receipt OR veto/block an approved maintainer action.
  const expectedLogin=(actor?.login||intent?.expectedAuthor||'').trim().toLowerCase()
  const expectedId=actor?.id??intent?.expectedAuthorId??null
  const validHits=[]
  const conflicts=[]
  const ignoredSpoofs=[]
  for(let page=1;page<=5;page++){
    const comments=await reader('repos/'+repo+'/issues/'+issueNumber+'/comments?per_page=100&page='+page)
    if(!Array.isArray(comments)||!comments.length)break
    for(const c of comments){
      if(typeof c?.body!=='string')continue
      if(!hasExactActionRefMarker(c.body,intent.actionRef))continue
      if(!expectedLogin){
        // Cannot authenticate expected actor -> fail closed rather than blindly posting or trusting markers.
        const check=validateReceiptComment({comment:c,repo,issueNumber,intent,actor})
        conflicts.push({comment:c,error:check})
        continue
      }
      if(!isExpectedCommentAuthor(c,expectedLogin,expectedId)){
        // Third-party spoofed marker: log as suspicious evidence, never trust as receipt and never veto execution.
        ignoredSpoofs.push({
          commentId:c.id??null,
          author:String(c.user?.login||'unknown'),
          url:c.html_url||null
        })
        continue
      }
      const check=validateReceiptComment({comment:c,repo,issueNumber,intent,actor})
      if(check.ok)validHits.push({comment:c,verified:check})
      else conflicts.push({comment:c,error:check})
    }
    if(comments.length<100)break
  }

  if(ignoredSpoofs.length){
    log?.({
      operationId,
      mode,
      source:'github',
      action:'Ignored '+ignoredSpoofs.length+' third-party receipt marker comment'+(ignoredSpoofs.length===1?'':'s')+' on #'+issueNumber,
      target:'#'+issueNumber,
      effect:'ignored',
      status:'warn',
      detail:{actionRef:intent.actionRef,expectedAuthor:expectedLogin,ignoredSpoofs:ignoredSpoofs.slice(0,5)}
    })
  }

  if(conflicts.length>0){
    const first=conflicts[0]
    return {status:'conflict',error:first.error,comment:first.comment,ignoredSpoofs}
  }
  if(validHits.length>1){
    return {
      status:'conflict',
      error:{code:'multiple_markers',reason:'Multiple matching receipt comments were found on #'+issueNumber+'; review required.'},
      comment:validHits[0].comment,
      ignoredSpoofs
    }
  }
  if(validHits.length===1){
    return {status:'verified',verified:validHits[0].verified,comment:validHits[0].comment,ignoredSpoofs}
  }
  return {status:'none',ignoredSpoofs}
}

export function loadReceipts(store,decisionId){
  return store.loadReceipts(decisionId)
}

export function saveReceipt(store,receipt){
  return store.saveReceipt(receipt)
}

const doneStep=s=>['done','already_done','manual','dry_run'].includes(s)

// Classify every row of a saved shared decision into concrete operational buckets:
// - actionNeeded: unsent approved reply or unexecuted close/decline, or failed/blocked retry
// - waiting: reply sent (or Keep with no reply) genuinely awaiting an author answer, review or check
// - separate: excluded/untouched threads (kept visible for separate work, not pending follow-up)
// - completed: closed on GitHub, observed closed, or explicitly resolved by maintainer
export function classifyRow(row,item,receipt,caseReceipt){
  if(row.action==='Untouched')return {bucket:'separate',status:'separate'}
  if(caseReceipt||receipt?.status==='closed'||receipt?.status==='resolved'){
    return {bucket:'completed',status:caseReceipt?'closed':receipt.status}
  }
  if(receipt?.status==='failed'||receipt?.status==='blocked'){
    return {bucket:'actionNeeded',status:receipt.status}
  }
  const hasReply=!!row.reply?.trim()
  const commentDone=doneStep(receipt?.steps?.comment?.status)
  const closeDone=doneStep(receipt?.steps?.close?.status)
  if(wantsClose(row.action)){
    if(closeDone)return {bucket:'completed',status:'closed'}
    if(commentDone&&receipt?.status==='sent')return {bucket:'waiting',status:'sent'}
    return {bucket:'actionNeeded',status:'pending'}
  }
  if(hasReply&&!commentDone)return {bucket:'actionNeeded',status:'pending'}
  return {bucket:'waiting',status:commentDone?'sent':'pending'}
}

export function summarizeDecision(entry,receipts,indexed){
  const buckets={actionNeeded:[],waiting:[],separate:[],completed:[]}
  const rowReceipts={}
  const progress={closed:0,closedExternal:0,stoppedTracking:0,awaitingPr:0,waiting:0,separate:0,failed:0,replied:0,total:0}
  for(const [index,item] of entry.group.items.entries()){
    const row=entry.plan.rows[index]
    const id=actionId(entry.id,item.key)
    const rec=receipts.get(id)||null
    const current=indexed.get(item.key)
    const closedExternally=current?.decision?.groupId===entry.id?current.receipt:null
    if(rec)rowReceipts[item.key]=rec
    const state=classifyRow(row,item,rec,closedExternally)
    buckets[state.bucket].push({index,key:item.key,id:item.id,type:item.type,title:item.title,action:row.action,status:state.status})
    if(state.bucket==='separate'){
      progress.separate++
      continue
    }
    progress.total++
    if(state.bucket==='completed'){
      const stopped=rec?.status==='resolved'&&rec?.mode==='stopped'&&!closedExternally
      if(stopped)progress.stoppedTracking++
      else{
        progress.closed++
        if(closedExternally?.external||rec?.external)progress.closedExternal++
      }
    }else{
      if(rec?.status==='failed'||rec?.status==='blocked')progress.failed++
      if(rec?.latestReply)progress.replied++
      if(row.holdReason==='await_pr'||row.holdReason==='track_pr'||row.action==='Review')progress.awaitingPr++
      else progress.waiting++
    }
  }
  return {buckets,rowReceipts,progress}
}

function isVerifiedCommentStep(step){
  return Boolean(step&&['done','already_done'].includes(step.status)&&step.verified===true&&step.id!=null)
}

function buildVerifiedCommentStep(verified,intent){
  return {
    status:'already_done',
    verified:true,
    id:verified.commentId,
    url:verified.url,
    author:verified.author,
    replyHash:verified.replyHash,
    nonce:verified.nonce,
    bind:verified.bind,
    intent,
    at:verified.at
  }
}

// Centralized fail-closed PR head-SHA drift preflight shared across all primary execution,
// Follow-up reply/closure, and scope-split PR write paths. Blocks when saved head is missing,
// PR lookup fails, live head is unavailable, or live head differs from the reviewed head.
export async function verifyPrRevisionPreflight({repo,prNumber,expectedHead,reader,operationId=null,mode='live',log}){
  const savedHead=typeof expectedHead==='string'?expectedHead.trim():''
  if(!savedHead){
    log?.({operationId,mode,source:'github',action:'Blocked write: PR #'+prNumber+' missing saved reviewed head SHA',target:'#'+prNumber,effect:'failed',status:'blocked'})
    return {
      ok:false,
      code:'missing_saved_head',
      expected:null,
      live:null,
      note:'PR #'+prNumber+' has no saved reviewed head SHA. Refresh and re-review before replying or closing.'
    }
  }
  const tPr=Date.now()
  let pr
  try{
    pr=await reader('repos/'+repo+'/pulls/'+prNumber)
  }catch(err){
    const msg=String(err?.message||err||'unknown error')
    log?.({operationId,mode,source:'github',action:'Blocked write: could not verify PR #'+prNumber+' head SHA',target:'GET /pulls/'+prNumber,effect:'failed',status:'blocked',durationMs:Date.now()-tPr,detail:{error:msg.slice(0,180),expected:savedHead.slice(0,10)}})
    return {
      ok:false,
      code:'pr_lookup_failed',
      expected:savedHead,
      live:null,
      note:'Could not fetch live PR #'+prNumber+' head SHA ('+msg.slice(0,120)+'). Blocked until the current revision is verified.'
    }
  }
  const liveHead=typeof pr?.head?.sha==='string'?pr.head.sha.trim():''
  if(!liveHead){
    log?.({operationId,mode,source:'github',action:'Blocked write: PR #'+prNumber+' live head SHA unavailable',target:'GET /pulls/'+prNumber,effect:'failed',status:'blocked',durationMs:Date.now()-tPr,detail:{expected:savedHead.slice(0,10)}})
    return {
      ok:false,
      code:'missing_live_head',
      expected:savedHead,
      live:null,
      note:'GitHub returned no live head SHA for PR #'+prNumber+'. Blocked until the current revision can be verified.'
    }
  }
  log?.({operationId,mode,source:'github',action:'Verified PR #'+prNumber+' head SHA',target:'GET /pulls/'+prNumber,effect:'executed',status:'200',durationMs:Date.now()-tPr,detail:{head:liveHead.slice(0,10),expected:savedHead.slice(0,10)}})
  if(liveHead!==savedHead){
    log?.({operationId,mode,source:'github',action:'Blocked write: PR #'+prNumber+' head SHA drifted',target:'#'+prNumber,effect:'failed',status:'blocked',detail:{head:liveHead.slice(0,10),expected:savedHead.slice(0,10)}})
    return {
      ok:false,
      code:'head_drifted',
      expected:savedHead,
      live:liveHead,
      note:'PR head changed on GitHub ('+liveHead.slice(0,10)+' ≠ '+savedHead.slice(0,10)+'). Re-review before acting.'
    }
  }
  return {ok:true,code:'verified',expected:savedHead,live:liveHead,note:''}
}

// Preflight gate + durable idempotent execution for one thread in a saved shared decision.
export async function executeDecisionRow(store,{entry,key,close,closeReason,body,dryRun=false,simulate=false,operationId=null},{reader,writer,markClosed,log,expectedAuthor=null}){
  const index=entry.group.items.findIndex(i=>i.key===key)
  if(index<0)throw Error('Thread not found in this decision.')
  const item=entry.group.items[index]
  const row=entry.plan.rows[index]
  if(row.action==='Untouched')throw Error('Separate threads cannot be executed from this decision.')
  if(!dryRun&&!simulate&&!writer)throw Error('GitHub sandbox writes are disabled. Enable CLAWBACK_SANDBOX_WRITE=1 on a private sandbox or use Dry run mode.')

  const repo=entry.group.repo
  const id=actionId(entry.id,item.key)
  const existing=loadReceipts(store,entry.id).get(id)
  const steps=structuredClone(existing?.steps||{})
  const customBody=typeof body==='string'&&body.trim()?body.trim():null
  const replyText=customBody||(row.reply||'').trim()
  const shouldComment=Boolean(replyText)
  const shouldClose=close!==undefined?!!close:wantsClose(row.action)
  const stateReason=(closeReason||row.closeReason)==='completed'?'completed':'not_planned'
  const isFreshFollowUpReply=Boolean(customBody&&doneStep(steps.comment?.status))
  const mode=dryRun||simulate?'dry_run':'live'

  // Step 1: Pre-execution safety gate — recheck live GitHub state before every write or dry run.
  const t0=Date.now()
  const fresh=await reader('repos/'+repo+'/issues/'+item.id)
  log?.({
    operationId,mode,source:'github',
    action:'Preflight check verified '+item.type+' #'+item.id+' ('+fresh.state+(fresh.locked?', locked':'')+')',
    target:'GET /issues/'+item.id,effect:'executed',status:'200',durationMs:Date.now()-t0,
    detail:{method:'GET',path:'repos/'+repo+'/issues/'+item.id,state:fresh.state,locked:Boolean(fresh.locked)}
  })
  if(fresh.number!==item.id||!!fresh.pull_request!==(item.type==='PR')){
    throw Error('GitHub thread identity mismatch for #'+item.id+'.')
  }
  if(fresh.locked){
    const blocked={id,decisionId:entry.id,key:item.key,action:row.action,status:'blocked',mode:dryRun||simulate?'dry_run':'github',
      steps,attempts:(existing?.attempts||0)+1,at:now(),note:'Discussion is locked on GitHub.',
      lastAttempt:{reply:replyText,close:shouldClose,closeReason:stateReason}}
    log?.({operationId,mode,source:'github',action:'Blocked write on locked '+item.type+' #'+item.id,target:'#'+item.id,effect:'failed',status:'blocked',detail:{reason:'locked'}})
    return dryRun?{dryRun:true,blocked:true,receipt:blocked,planned:[]}:{receipt:saveReceipt(store,blocked)}
  }
  if(item.type==='PR'){
    const rev=await verifyPrRevisionPreflight({repo,prNumber:item.id,expectedHead:item.head,reader,operationId,mode,log})
    if(!rev.ok){
      const blocked={id,decisionId:entry.id,key:item.key,action:row.action,status:'blocked',mode:dryRun||simulate?'dry_run':'github',
        steps,attempts:(existing?.attempts||0)+1,at:now(),note:rev.note,
        drift:{expected:rev.expected,live:rev.live,code:rev.code},
        lastAttempt:{reply:replyText,close:shouldClose,closeReason:stateReason}}
      return dryRun?{dryRun:true,blocked:true,receipt:blocked,planned:[]}:{receipt:saveReceipt(store,blocked)}
    }
  }

  // Step 2: Authenticate expected GitHub actor, bind unpredictable execution intent, and verify any prior receipt comment.
  let actor={login:'',id:null}
  let intent=null
  let verification={status:'none'}
  if(shouldComment&&!simulate){
    actor=await resolveExpectedActor(reader,expectedAuthor,writer)
    const actionRef=isFreshFollowUpReply?(id+'/reply'):id
    intent=buildCommentIntent({
      existingIntent:isFreshFollowUpReply?null:steps.comment?.intent,
      repo,
      threadKey:item.key,
      decisionId:entry.id,
      actionRef,
      replyText,
      actor
    })
    if(!isFreshFollowUpReply&&steps.comment?.status!=='dry_run'){
      const persistedId=['done','already_done'].includes(steps.comment?.status)?steps.comment?.id:null
      verification=await verifyCommentReceipt({
        reader,
        repo,
        issueNumber:item.id,
        intent,
        actor,
        persistedCommentId:persistedId,
        log,
        operationId,
        mode
      })
    }
  }

  if(verification.status==='conflict'){
    const errInfo=verification.error
    const blocked={
      id,decisionId:entry.id,key:item.key,action:row.action,status:'blocked',
      mode:dryRun?'dry_run':'github',
      steps,attempts:(existing?.attempts||0)+1,at:now(),
      note:'Receipt verification blocked closure on #'+item.id+': '+errInfo.reason+' Manual review required.',
      receiptVerificationError:{
        code:errInfo.code,
        reason:errInfo.reason,
        commentId:verification.comment?.id??null,
        commentUrl:verification.comment?.html_url??null,
        author:verification.comment?.user?.login??null
      },
      lastAttempt:{reply:replyText,close:shouldClose,closeReason:stateReason}
    }
    log?.({
      operationId,mode,source:'github',
      action:'Blocked execution: unauthenticated or conflicting receipt marker on '+item.type+' #'+item.id,
      target:'#'+item.id,effect:'failed',status:'blocked',
      detail:blocked.receiptVerificationError
    })
    return dryRun?{dryRun:true,blocked:true,receipt:blocked,planned:[]}:{receipt:saveReceipt(store,blocked)}
  }

  if(dryRun){
    const planned=[]
    if(shouldComment){
      if(!isFreshFollowUpReply&&verification.status==='verified'){
        planned.push({step:'comment',status:'already_done',summary:'Approved comment verified on GitHub (authenticated author & content digest matched).',url:verification.verified.url})
      }else{
        planned.push({step:'comment',method:'POST',path:'repos/'+repo+'/issues/'+item.id+'/comments',summary:'Post approved reply to '+item.type+' #'+item.id})
      }
    }
    if(shouldClose){
      if(fresh.state==='closed'||['done','already_done'].includes(steps.close?.status)){
        planned.push({step:'close',status:'already_done',summary:item.type+' #'+item.id+' is already closed on GitHub.'})
      }else{
        planned.push({step:'close',method:'PATCH',path:'repos/'+repo+'/issues/'+item.id,summary:'Close '+item.type+' #'+item.id+(item.type==='PR'?' without merge':' as '+stateReason.replace('_',' '))})
      }
    }
    return {dryRun:true,blocked:false,id,key:item.key,liveState:fresh.state,planned}
  }

  if(simulate){
    const ts=now()
    const replies=[...(existing?.replies||[])]
    if(shouldComment){
      steps.comment={status:'dry_run',at:ts}
      replies.push({text:replyText,at:ts,mode:'dry_run'})
    }
    const patchPayload=item.type==='PR'?{state:'closed'}:{state:'closed',state_reason:stateReason}
    log?.({
      operationId,mode:'dry_run',source:'github',
      action:(shouldComment&&shouldClose?'Post reply & close ':shouldClose?'Close ':'Post reply on ')+item.type+' #'+item.id+(shouldClose&&item.type!=='PR'?' ('+stateReason.replace('_',' ')+')':''),
      target:(shouldComment&&shouldClose?'POST + PATCH':shouldClose?'PATCH':'POST')+' /issues/'+item.id,
      effect:'simulated',status:'dry_run',
      detail:{
        preflight:{state:fresh.state,locked:false},
        ...(shouldComment?{wouldPost:{path:'repos/'+repo+'/issues/'+item.id+'/comments',body:replyText}} :{}),
        ...(shouldClose?{wouldPatch:{path:'repos/'+repo+'/issues/'+item.id,body:patchPayload}}:{})
      }
    })
    if(shouldClose){
      steps.close={status:fresh.state==='closed'?'already_done':'dry_run',state:'closed',reason:item.type==='PR'?undefined:stateReason,at:ts}
      const receipt={id,decisionId:entry.id,key:item.key,action:row.action,closeReason:item.type==='PR'?undefined:stateReason,status:'closed',mode:'dry_run',
        steps,replies,latestReply:null,attempts:(existing?.attempts||0)+1,at:ts,note:'Closed'+(item.type==='PR'?'':' ('+stateReason.replace('_',' ')+')')+'.'}
      markClosed?.(item.key,{state:'Closed',closeReason:item.type==='PR'?undefined:stateReason,mode:'dry_run',at:ts,closedAt:ts})
      const saved=saveReceipt(store,receipt)
      log?.({operationId,mode:'dry_run',source:'database',action:'Stored dry-run close receipt for '+item.type+' #'+item.id,target:'sqlite',effect:'executed',status:'ok'})
      return {receipt:saved}
    }
    const receipt={id,decisionId:entry.id,key:item.key,action:row.action,status:'sent',mode:'dry_run',
      steps,replies,latestReply:null,attempts:(existing?.attempts||0)+1,at:ts,note:'Reply recorded.'}
    const saved=saveReceipt(store,receipt)
    log?.({operationId,mode:'dry_run',source:'database',action:'Stored dry-run reply receipt for '+item.type+' #'+item.id,target:'sqlite',effect:'executed',status:'ok'})
    return {receipt:saved}
  }

  const replies=[...(existing?.replies||[])]
  const receipt={id,decisionId:entry.id,key:item.key,action:row.action,closeReason:shouldClose&&item.type!=='PR'?stateReason:undefined,status:'pending',mode:'github',
    steps,replies,latestReply:null,attempts:(existing?.attempts||0)+1,at:now()}

  // Step 3: Execute comment step with pre-write persisted execution intent and authenticated verification.
  if(shouldComment){
    if(!isFreshFollowUpReply&&verification.status==='verified'){
      steps.comment=buildVerifiedCommentStep(verification.verified,intent)
    }else{
      // Persist unpredictable execution intent BEFORE calling GitHub write API so crash recovery stays bound.
      steps.comment={status:'pending',verified:false,intent,at:now()}
      saveReceipt(store,receipt)
      const tC=Date.now()
      try{
        const posted=await writer('POST','repos/'+repo+'/issues/'+item.id+'/comments',{body:canonicalReply(replyText)+'\n\n'+intent.tag})
        const postedAuthor=String(posted?.user?.login||actor.login||'').trim().toLowerCase()||null
        steps.comment={
          status:'done',
          verified:posted?.id!=null,
          url:posted.html_url,
          id:posted.id,
          author:postedAuthor,
          replyHash:intent.replyHash,
          nonce:intent.nonce,
          bind:intent.bind,
          intent,
          at:posted.created_at||now()
        }
        replies.push({text:replyText,url:posted.html_url,at:steps.comment.at})
        log?.({operationId,mode:'live',source:'github',action:'Posted comment on '+item.type+' #'+item.id,target:'POST /issues/'+item.id+'/comments',effect:'executed',status:'201',durationMs:Date.now()-tC,detail:{url:posted.html_url,commentId:posted.id,replyHash:intent.replyHash,body:replyText}})
      }catch(error){
        steps.comment={status:'failed',verified:false,error:error.message,intent,at:now()}
        receipt.status='failed'
        receipt.note=error.message
        receipt.lastAttempt={reply:replyText,close:shouldClose,closeReason:stateReason}
        log?.({operationId,mode:'live',source:'github',action:'Failed posting comment on '+item.type+' #'+item.id,target:'POST /issues/'+item.id+'/comments',effect:'failed',status:'error',durationMs:Date.now()-tC,detail:{error:error.message}})
        return {receipt:saveReceipt(store,receipt)}
      }
    }
  }

  // Step 4: Execute close step idempotently (ONLY after any required reply is verified).
  if(shouldClose){
    if(shouldComment&&!isVerifiedCommentStep(steps.comment)){
      receipt.status='blocked'
      receipt.note='Closure blocked on #'+item.id+': approved reply comment could not be verified.'
      receipt.lastAttempt={reply:replyText,close:shouldClose,closeReason:stateReason}
      log?.({operationId,mode:'live',source:'github',action:'Blocked closure on '+item.type+' #'+item.id+': unverified reply receipt',target:'#'+item.id,effect:'failed',status:'blocked'})
      return {receipt:saveReceipt(store,receipt)}
    }
    if(['done','already_done'].includes(steps.close?.status)){
      // Already confirmed closed.
    }else if(fresh.state==='closed'){
      steps.close={status:'already_done',state:'closed',at:fresh.closed_at||now()}
    }else{
      const tCl=Date.now()
      const payload=item.type==='PR'?{state:'closed'}:{state:'closed',state_reason:stateReason}
      try{
        const closed=await writer('PATCH','repos/'+repo+'/issues/'+item.id,payload)
        steps.close={status:'done',state:closed.state||'closed',reason:item.type==='PR'?undefined:stateReason,at:closed.closed_at||now()}
        log?.({operationId,mode:'live',source:'github',action:'Closed '+item.type+' #'+item.id+(item.type==='PR'?' without merge':' ('+stateReason.replace('_',' ')+')'),target:'PATCH /issues/'+item.id,effect:'executed',status:'200',durationMs:Date.now()-tCl,detail:{payload}})
      }catch(error){
        steps.close={status:'failed',error:error.message,at:now()}
        receipt.status='failed'
        receipt.note=error.message
        receipt.lastAttempt={reply:replyText,close:shouldClose,closeReason:stateReason}
        log?.({operationId,mode:'live',source:'github',action:'Failed closing '+item.type+' #'+item.id,target:'PATCH /issues/'+item.id,effect:'failed',status:'error',durationMs:Date.now()-tCl,detail:{error:error.message}})
        return {receipt:saveReceipt(store,receipt)}
      }
    }
    receipt.status='closed'
    receipt.note=item.type==='PR'?'Comment posted and PR closed on GitHub.':'Comment posted and issue closed on GitHub.'
    markClosed?.(item.key,{state:'Closed on GitHub',closeReason:item.type==='PR'?undefined:stateReason,mode:'github',at:now(),closedAt:steps.close.at,url:steps.comment?.url})
  }else{
    receipt.status='sent'
    receipt.note='Comment posted on GitHub.'
  }
  const saved=saveReceipt(store,receipt)
  log?.({operationId,mode:'live',source:'database',action:'Saved GitHub receipt for '+item.type+' #'+item.id,target:'sqlite',effect:'executed',status:'ok'})
  return {receipt:saved}
}

// Rollback helper for sandbox or dry-run testing: reopen a closed thread.
export async function reopenDecisionRow(store,{entry,key,simulate=false},{writer,clearClosed}){
  const index=entry.group.items.findIndex(i=>i.key===key)
  if(index<0)throw Error('Thread not found in this decision.')
  const item=entry.group.items[index]
  const row=entry.plan.rows[index]
  const id=actionId(entry.id,item.key)
  const existing=loadReceipts(store,entry.id).get(id)
  const dryOnly=simulate||existing?.mode==='dry_run'
  if(!dryOnly&&!writer)throw Error('GitHub sandbox writes are disabled.')
  if(!dryOnly)await writer('PATCH','repos/'+entry.group.repo+'/issues/'+item.id,{state:'open'})
  const steps=structuredClone(existing?.steps||{})
  steps.close={status:'reopened',state:'open',at:now()}
  const commentDone=doneStep(steps.comment?.status)
  const receipt={id,decisionId:entry.id,key:item.key,action:row.action,status:commentDone?'sent':'pending',mode:dryOnly?'dry_run':'github',
    steps,attempts:(existing?.attempts||0)+1,at:now(),note:dryOnly?'Reopened locally (dry-run).':'Reopened on GitHub sandbox.'}
  clearClosed?.(item.key)
  return {receipt:saveReceipt(store,receipt)}
}

// Local manual receipt transition (works in read-only, practice, example & private modes).
export function markDecisionRow(store,{entry,key,state,note}){
  const index=entry.group.items.findIndex(i=>i.key===key)
  if(index<0)throw Error('Thread not found in this decision.')
  const item=entry.group.items[index]
  const row=entry.plan.rows[index]
  if(row.action==='Untouched')throw Error('Separate threads stay in the inbox.')
  if(!['sent','resolved','stopped','pending'].includes(state))throw Error('Use sent, resolved, stopped or pending.')
  const id=actionId(entry.id,item.key)
  const existing=loadReceipts(store,entry.id).get(id)
  const steps=structuredClone(existing?.steps||{})
  if(state==='sent'){
    if(row.reply?.trim()&&!['done','already_done','dry_run'].includes(steps.comment?.status)){
      steps.comment={status:'manual',at:now()}
    }
    const receipt={id,decisionId:entry.id,key:item.key,action:row.action,status:'sent',mode:existing?.mode||'manual',
      steps,latestReply:null,attempts:(existing?.attempts||0)+1,at:now(),note:note||'Marked sent locally.'}
    return {receipt:saveReceipt(store,receipt)}
  }
  if(state==='stopped'){
    const receipt={id,decisionId:entry.id,key:item.key,action:row.action,status:'resolved',mode:'stopped',
      steps,latestReply:null,attempts:(existing?.attempts||0)+1,at:now(),note:note||'Stopped tracking locally (thread stays open on GitHub).'}
    return {receipt:saveReceipt(store,receipt)}
  }
  if(state==='resolved'){
    if(row.reply?.trim()&&!doneStep(steps.comment?.status)){
      steps.comment={status:'manual',at:now()}
    }
    if(wantsClose(row.action)&&!doneStep(steps.close?.status)){
      steps.close={status:'manual',at:now()}
    }
    const receipt={id,decisionId:entry.id,key:item.key,action:row.action,status:'resolved',mode:existing?.mode||'manual',
      steps,latestReply:null,attempts:(existing?.attempts||0)+1,at:now(),note:note||'Marked resolved locally.'}
    return {receipt:saveReceipt(store,receipt)}
  }
  // Reset back to pending (preserves any confirmed GitHub comment URL!).
  if(['manual','dry_run'].includes(steps.comment?.status))delete steps.comment
  if(['manual','dry_run'].includes(steps.close?.status))delete steps.close
  const receipt={id,decisionId:entry.id,key:item.key,action:row.action,status:'pending',mode:'manual',
    steps,attempts:(existing?.attempts||0)+1,at:now(),note:note||'Returned to pending.'}
  return {receipt:saveReceipt(store,receipt)}
}

// Execute a multi-row Follow-up pass under one operationId (reply, close completed/not planned/PR, retry, stop tracking).
export async function applyDecisionFollowUp(store,{entry,actions=[],simulate=false,operationId=null,progress=null},deps){
  const list=Array.isArray(actions)?actions.filter(a=>a&&a.key&&a.intent&&a.intent!=='hold'&&a.intent!=='hold_pr'):[]
  if(!list.length)return {operationId,results:[],succeeded:0,failed:0,message:'No active actions staged.'}
  const results=[]
  let succeeded=0, failed=0
  for(let idx=0;idx<list.length;idx++){
    const act=list[idx]
    const shortId=String(act.key||'').split('#').pop()||act.key
    progress?.('Applying '+(idx+1)+' of '+list.length+' · #'+shortId)
    const intent=String(act.intent)
    if(intent==='stop_tracking'||intent==='mark_resolved'){
      const res=markDecisionRow(store,{entry,key:act.key,state:intent==='stop_tracking'?'stopped':'resolved'})
      deps.log?.({operationId,mode:simulate?'simulation':'live',source:'database',action:(intent==='stop_tracking'?'Stopped tracking ':'Marked resolved ')+act.key,target:act.key,effect:'executed',status:'ok'})
      results.push({key:act.key,intent,receipt:res.receipt})
      succeeded++
      continue
    }
    if(intent==='mark_sent'){
      const res=markDecisionRow(store,{entry,key:act.key,state:'sent'})
      deps.log?.({operationId,mode:simulate?'simulation':'live',source:'database',action:'Marked sent '+act.key,target:act.key,effect:'executed',status:'ok'})
      results.push({key:act.key,intent,receipt:res.receipt})
      succeeded++
      continue
    }
    const closeIntents=['close_completed','close_fixed','close_solved','close_not_planned','close_superseded','close_duplicate','close_na','close_pr','reply_close']
    const existingRec=intent==='retry'?loadReceipts(store,entry.id).get(actionId(entry.id,act.key)):null
    const close=closeIntents.includes(intent)
      ?true
      :intent==='reply'
        ?false
        :intent==='retry'&&existingRec?.lastAttempt?.close!==undefined
          ?Boolean(existingRec.lastAttempt.close)
          :undefined
    const closeReason=['close_completed','close_fixed','close_solved'].includes(intent)
      ?'completed'
      :['close_not_planned','close_superseded','close_duplicate','close_na'].includes(intent)
        ?'not_planned'
        :act.closeReason||(intent==='retry'?existingRec?.lastAttempt?.closeReason:undefined)
    try{
      const res=await executeDecisionRow(
        store,
        {entry,key:act.key,close,closeReason,body:act.reply,simulate,operationId},
        deps
      )
      results.push({key:act.key,intent,receipt:res.receipt})
      if(['sent','closed','resolved'].includes(res.receipt?.status))succeeded++
      else failed++
    }catch(err){
      failed++
      results.push({key:act.key,intent,error:err.message})
      deps.log?.({operationId,mode:simulate?'simulation':'live',source:'github',action:'Follow-up action failed on '+act.key,target:act.key,effect:'failed',status:'error',detail:{error:err.message}})
    }
  }
  return {operationId,results,succeeded,failed}
}

// Guarded idempotent execution for single-thread decisions (matching shared decision safety gates).
export async function executeSingleThread({row,close,closeReason,dryRun=false,simulate=false,operationId=null},{reader,writer,saveRow,log,expectedAuthor=null}){
  const p=row.packet, d=row.decision
  if(!d||d.groupId)throw Error('No standalone decision to execute.')
  if(!dryRun&&!simulate&&!writer)throw Error('GitHub sandbox writes are disabled. Enable CLAWBACK_SANDBOX_WRITE=1 or use Dry run mode.')

  const existing=row.execution||null
  const steps=structuredClone(existing?.steps||{})
  const replyText=(d.reply||'').trim()
  const shouldComment=Boolean(replyText)
  const shouldClose=close!==undefined?!!close:d.action==='Propose closure'
  if(!shouldComment&&!shouldClose)throw Error('No GitHub comment or close action on this decision.')
  const stateReason=closeReason||(['Fixed on main','Solved differently'].includes(d.category)?'completed':'not_planned')
  const mode=dryRun||simulate?'dry_run':'live'

  // Step 1: Recheck live GitHub state before writing or running dry run.
  const t0=Date.now()
  const fresh=await reader('repos/'+p.repo+'/issues/'+p.id)
  log?.({operationId,mode,source:'github',action:'Preflight check verified '+(p.type||'Issue')+' #'+p.id+' ('+fresh.state+')',target:'GET /issues/'+p.id,effect:'executed',status:'200',durationMs:Date.now()-t0,detail:{state:fresh.state,locked:Boolean(fresh.locked)}})
  if(fresh.number!==p.id||!!fresh.pull_request!==(p.type==='PR')){
    throw Error('GitHub thread identity mismatch for #'+p.id+'.')
  }
  if(fresh.locked){
    row.execution={id:d.id,status:'blocked',mode:dryRun||simulate?'dry_run':'github',steps,attempts:(existing?.attempts||0)+1,at:now(),note:'Discussion is locked on GitHub.'}
    log?.({operationId,mode,source:'github',action:'Blocked write on locked #' +p.id,target:'#'+p.id,effect:'failed',status:'blocked'})
    return dryRun?{dryRun:true,blocked:true,execution:row.execution,planned:[]}:saveRow(row)
  }
  if(p.type==='PR'){
    const rev=await verifyPrRevisionPreflight({repo:p.repo,prNumber:p.id,expectedHead:p.head,reader,operationId,mode,log})
    if(!rev.ok){
      row.execution={id:d.id,status:'blocked',mode:dryRun||simulate?'dry_run':'github',steps,attempts:(existing?.attempts||0)+1,at:now(),note:rev.note,drift:{expected:rev.expected,live:rev.live,code:rev.code}}
      return dryRun?{dryRun:true,blocked:true,execution:row.execution,planned:[]}:saveRow(row)
    }
  }

  // Step 2: Authenticate expected GitHub actor, bind unpredictable execution intent, and verify any prior receipt comment.
  let actor={login:'',id:null}
  let intent=null
  let verification={status:'none'}
  if(shouldComment&&!simulate){
    actor=await resolveExpectedActor(reader,expectedAuthor,writer)
    intent=buildCommentIntent({
      existingIntent:steps.comment?.intent,
      repo:p.repo,
      threadKey:p.key,
      decisionId:d.id,
      actionRef:d.id,
      replyText,
      actor
    })
    if(steps.comment?.status!=='dry_run'){
      const persistedId=['done','already_done'].includes(steps.comment?.status)?steps.comment?.id:null
      verification=await verifyCommentReceipt({
        reader,
        repo:p.repo,
        issueNumber:p.id,
        intent,
        actor,
        persistedCommentId:persistedId,
        log,
        operationId,
        mode
      })
    }
  }

  if(verification.status==='conflict'){
    const errInfo=verification.error
    row.execution={
      id:d.id,status:'blocked',mode:dryRun?'dry_run':'github',steps,attempts:(existing?.attempts||0)+1,at:now(),
      note:'Receipt verification blocked closure on #'+p.id+': '+errInfo.reason+' Manual review required.',
      receiptVerificationError:{
        code:errInfo.code,
        reason:errInfo.reason,
        commentId:verification.comment?.id??null,
        commentUrl:verification.comment?.html_url??null,
        author:verification.comment?.user?.login??null
      }
    }
    log?.({operationId,mode,source:'github',action:'Blocked execution: unauthenticated or conflicting receipt marker on #'+p.id,target:'#'+p.id,effect:'failed',status:'blocked',detail:row.execution.receiptVerificationError})
    return dryRun?{dryRun:true,blocked:true,execution:row.execution,planned:[]}:saveRow(row)
  }

  if(dryRun){
    const planned=[]
    if(shouldComment){
      planned.push(verification.status==='verified'
        ?{step:'comment',status:'already_done',url:verification.verified.url}
        :{step:'comment',method:'POST',path:'repos/'+p.repo+'/issues/'+p.id+'/comments'})
    }
    if(shouldClose){
      planned.push(fresh.state==='closed'||['done','already_done'].includes(steps.close?.status)
        ?{step:'close',status:'already_done'}
        :{step:'close',method:'PATCH',path:'repos/'+p.repo+'/issues/'+p.id})
    }
    return {dryRun:true,blocked:false,liveState:fresh.state,planned}
  }

  if(simulate){
    const ts=now()
    if(shouldComment&&!doneStep(steps.comment?.status))steps.comment={status:'dry_run',at:ts}
    const patchPayload=p.type==='PR'?{state:'closed'}:{state:'closed',state_reason:stateReason}
    log?.({
      operationId,mode:'dry_run',source:'github',
      action:(shouldComment&&shouldClose?'Post reply & close ':shouldClose?'Close ':'Post reply on ')+(p.type||'Issue')+' #'+p.id+(shouldClose&&p.type!=='PR'?' ('+stateReason.replace('_',' ')+')':''),
      target:(shouldComment&&shouldClose?'POST + PATCH':shouldClose?'PATCH':'POST')+' /issues/'+p.id,
      effect:'simulated',status:'dry_run',
      detail:{...(shouldComment?{wouldPost:{path:'repos/'+p.repo+'/issues/'+p.id+'/comments',body:replyText}}:{}),...(shouldClose?{wouldPatch:{path:'repos/'+p.repo+'/issues/'+p.id,body:patchPayload}}:{})}
    })
    if(shouldClose){
      steps.close={status:fresh.state==='closed'?'already_done':'dry_run',state:'closed',reason:p.type==='PR'?undefined:stateReason,at:ts}
      row.execution={id:d.id,status:'closed',mode:'dry_run',steps,attempts:(existing?.attempts||0)+1,at:ts,note:'Closed'+(p.type==='PR'?'':' ('+stateReason.replace('_',' ')+')')+'.'}
      row.receipt={state:'Closed',closeReason:p.type==='PR'?undefined:stateReason,mode:'dry_run',at:ts,closedAt:ts}
      return saveRow(row)
    }
    row.execution={id:d.id,status:'sent',mode:'dry_run',steps,attempts:(existing?.attempts||0)+1,at:ts,note:'Reply recorded.'}
    return saveRow(row)
  }

  const execution={id:d.id,status:'pending',mode:'github',steps,attempts:(existing?.attempts||0)+1,at:now()}

  // Step 3: Post comment idempotently with pre-write persisted execution intent.
  if(shouldComment){
    if(verification.status==='verified'){
      steps.comment=buildVerifiedCommentStep(verification.verified,intent)
    }else{
      steps.comment={status:'pending',verified:false,intent,at:now()}
      row.execution=execution
      saveRow(row)
      const tC=Date.now()
      try{
        const posted=await writer('POST','repos/'+p.repo+'/issues/'+p.id+'/comments',{body:canonicalReply(replyText)+'\n\n'+intent.tag})
        const postedAuthor=String(posted?.user?.login||actor.login||'').trim().toLowerCase()||null
        steps.comment={
          status:'done',
          verified:posted?.id!=null,
          url:posted.html_url,
          id:posted.id,
          author:postedAuthor,
          replyHash:intent.replyHash,
          nonce:intent.nonce,
          bind:intent.bind,
          intent,
          at:posted.created_at||now()
        }
        log?.({operationId,mode:'live',source:'github',action:'Posted comment on '+(p.type||'Issue')+' #'+p.id,target:'POST /issues/'+p.id+'/comments',effect:'executed',status:'201',durationMs:Date.now()-tC,detail:{url:posted.html_url,commentId:posted.id,replyHash:intent.replyHash,body:replyText}})
      }catch(error){
        steps.comment={status:'failed',verified:false,error:error.message,intent,at:now()}
        execution.status='failed'
        execution.note=error.message
        row.execution=execution
        log?.({operationId,mode:'live',source:'github',action:'Failed posting comment on #'+p.id,target:'POST /issues/'+p.id+'/comments',effect:'failed',status:'error',durationMs:Date.now()-tC,detail:{error:error.message}})
        return saveRow(row)
      }
    }
  }

  // Step 4: Close on GitHub idempotently (ONLY after any required reply is verified).
  if(shouldClose){
    if(shouldComment&&!isVerifiedCommentStep(steps.comment)){
      execution.status='blocked'
      execution.note='Closure blocked on #'+p.id+': approved reply comment could not be verified.'
      row.execution=execution
      log?.({operationId,mode:'live',source:'github',action:'Blocked closure on #'+p.id+': unverified reply receipt',target:'#'+p.id,effect:'failed',status:'blocked'})
      return saveRow(row)
    }
    if(['done','already_done'].includes(steps.close?.status)){
      // Already confirmed closed.
    }else if(fresh.state==='closed'){
      steps.close={status:'already_done',state:'closed',at:fresh.closed_at||now()}
    }else{
      const tCl=Date.now()
      const payload=p.type==='PR'?{state:'closed'}:{state:'closed',state_reason:stateReason}
      try{
        const closed=await writer('PATCH','repos/'+p.repo+'/issues/'+p.id,payload)
        steps.close={status:'done',state:closed.state||'closed',reason:p.type==='PR'?undefined:stateReason,at:closed.closed_at||now()}
        log?.({operationId,mode:'live',source:'github',action:'Closed '+(p.type||'Issue')+' #'+p.id+(p.type==='PR'?' without merge':' ('+stateReason.replace('_',' ')+')'),target:'PATCH /issues/'+p.id,effect:'executed',status:'200',durationMs:Date.now()-tCl,detail:{payload}})
      }catch(error){
        steps.close={status:'failed',error:error.message,at:now()}
        execution.status='failed'
        execution.note=error.message
        row.execution=execution
        log?.({operationId,mode:'live',source:'github',action:'Failed closing #'+p.id,target:'PATCH /issues/'+p.id,effect:'failed',status:'error',durationMs:Date.now()-tCl,detail:{error:error.message}})
        return saveRow(row)
      }
    }
    execution.status='closed'
    execution.note=p.type==='PR'?'Comment posted and PR closed on GitHub.':'Comment posted and issue closed on GitHub.'
    row.execution=execution
    row.receipt={state:'Closed on GitHub',closeReason:p.type==='PR'?undefined:stateReason,mode:'github',at:now(),closedAt:steps.close.at,url:steps.comment?.url}
    return saveRow(row)
  }

  execution.status='sent'
  execution.note='Comment posted on GitHub.'
  row.execution=execution
  return saveRow(row)
}

export async function reopenSingleThread({row,simulate=false},{writer,saveRow}){
  const p=row.packet, d=row.decision
  if(!d||d.groupId)throw Error('No standalone decision to reopen.')
  const dryOnly=simulate||row.execution?.mode==='dry_run'||row.receipt?.mode==='dry_run'
  if(!dryOnly&&!writer)throw Error('GitHub sandbox writes are disabled.')
  if(!dryOnly)await writer('PATCH','repos/'+p.repo+'/issues/'+p.id,{state:'open'})
  const steps=structuredClone(row.execution?.steps||{})
  steps.close={status:'reopened',state:'open',at:now()}
  const commentDone=doneStep(steps.comment?.status)
  row.execution={id:d.id,status:commentDone?'sent':'pending',mode:dryOnly?'dry_run':'github',steps,attempts:(row.execution?.attempts||0)+1,at:now(),note:dryOnly?'Reopened locally (dry-run).':'Reopened on GitHub.'}
  delete row.receipt
  return saveRow(row)
}

export function markSingleThread({row,state},{saveRow}){
  const d=row.decision
  if(!d||d.groupId)throw Error('No standalone decision to update.')
  if(!['sent','resolved','stopped','pending'].includes(state))throw Error('Use sent, resolved, stopped or pending.')
  const existing=row.execution||null
  const steps=structuredClone(existing?.steps||{})
  if(state==='sent'){
    if(d.reply?.trim()&&!['done','already_done'].includes(steps.comment?.status)){
      steps.comment={status:'manual',at:now()}
    }
    row.execution={id:d.id,status:'sent',mode:existing?.mode||'manual',steps,latestReply:null,attempts:(existing?.attempts||0)+1,at:now(),note:'Marked sent locally.'}
    return saveRow(row)
  }
  if(state==='stopped'){
    row.execution={id:d.id,status:'resolved',mode:'stopped',steps,latestReply:null,attempts:(existing?.attempts||0)+1,at:now(),note:'Stopped tracking locally (thread stays open on GitHub).'}
    row.receipt={state:'Stopped tracking locally',mode:'stopped',at:now(),url:steps.comment?.url}
    return saveRow(row)
  }
  if(state==='resolved'){
    if(d.reply?.trim()&&!['done','already_done','manual'].includes(steps.comment?.status)){
      steps.comment={status:'manual',at:now()}
    }
    if(d.action==='Propose closure'&&!['done','already_done','manual'].includes(steps.close?.status)){
      steps.close={status:'manual',at:now()}
    }
    row.execution={id:d.id,status:'resolved',mode:existing?.mode||'manual',steps,latestReply:null,attempts:(existing?.attempts||0)+1,at:now(),note:'Marked done.'}
    row.receipt={state:'Marked done',mode:'manual',at:now(),url:steps.comment?.url}
    return saveRow(row)
  }
  if(steps.comment?.status==='manual')delete steps.comment
  if(steps.close?.status==='manual')delete steps.close
  row.execution={id:d.id,status:'pending',mode:'manual',steps,attempts:(existing?.attempts||0)+1,at:now(),note:'Returned to pending.'}
  delete row.receipt
  return saveRow(row)
}

// Post a follow-up comment (and optionally close) directly from the single-thread Follow-up workspace.
export async function replySingleThread({row,body,close=false,closeReason='completed',simulate=false,operationId=null},{reader,writer,saveRow,log,expectedAuthor=null}){
  const p=row.packet, d=row.decision
  if(!d||d.groupId)throw Error('No standalone decision to reply on.')
  if(!simulate&&!writer)throw Error('GitHub sandbox writes are disabled. Enable CLAWBACK_SANDBOX_WRITE=1 or use Dry run mode.')
  const text=typeof body==='string'?body.trim():''
  if(!close&&(!text||text.length>6000))throw Error('Write a follow-up reply (1–6,000 characters).')
  const stateReason=closeReason==='not_planned'?'not_planned':'completed'
  const mode=simulate?'dry_run':'live'
  const t0=Date.now()
  const fresh=await reader('repos/'+p.repo+'/issues/'+p.id)
  log?.({operationId,mode,source:'github',action:'Preflight check verified '+(p.type||'Issue')+' #'+p.id+' ('+fresh.state+')',target:'GET /issues/'+p.id,effect:'executed',status:'200',durationMs:Date.now()-t0,detail:{state:fresh.state,locked:Boolean(fresh.locked)}})
  if(fresh.number!==p.id||!!fresh.pull_request!==(p.type==='PR'))throw Error('GitHub thread identity mismatch for #'+p.id+'.')
  if(fresh.locked)throw Error('Discussion is locked on GitHub.')
  if(p.type==='PR'){
    const rev=await verifyPrRevisionPreflight({repo:p.repo,prNumber:p.id,expectedHead:p.head,reader,operationId,mode,log})
    if(!rev.ok){
      row.execution={
        id:d.id,
        status:'blocked',
        mode:simulate?'dry_run':'github',
        steps:structuredClone(row.execution?.steps||{}),
        replies:[...(row.execution?.replies||[])],
        latestReply:row.execution?.latestReply||null,
        attempts:(row.execution?.attempts||0)+1,
        at:now(),
        note:rev.note,
        drift:{expected:rev.expected,live:rev.live,code:rev.code}
      }
      return saveRow(row)
    }
  }
  if(simulate){
    const ts=now()
    const steps=structuredClone(row.execution?.steps||{})
    if(text)steps.comment={status:'dry_run',at:ts}
    const history=text?[...(row.execution?.replies||[]),{text,at:ts,mode:'dry_run'}]:[...(row.execution?.replies||[])]
    const patchPayload=p.type==='PR'?{state:'closed'}:{state:'closed',state_reason:stateReason}
    log?.({
      operationId,mode:'dry_run',source:'github',
      action:(text&&close?'Post reply & close ':close?'Close ':'Post reply on ')+(p.type||'Issue')+' #'+p.id+(close&&p.type!=='PR'?' ('+stateReason.replace('_',' ')+')':''),
      target:(text&&close?'POST + PATCH':close?'PATCH':'POST')+' /issues/'+p.id,
      effect:'simulated',status:'dry_run',
      detail:{...(text?{wouldPost:{path:'repos/'+p.repo+'/issues/'+p.id+'/comments',body:text}}:{}),...(close?{wouldPatch:{path:'repos/'+p.repo+'/issues/'+p.id,body:patchPayload}}:{})}
    })
    const execution={id:d.id,status:'sent',mode:'dry_run',steps,replies:history,latestReply:null,attempts:(row.execution?.attempts||0)+1,at:ts,note:'Reply recorded.'}
    if(close){
      steps.close={status:fresh.state==='closed'?'already_done':'dry_run',state:'closed',reason:p.type==='PR'?undefined:stateReason,at:ts}
      execution.status='closed'
      execution.note='Closed'+(p.type==='PR'?'':' ('+stateReason.replace('_',' ')+')')+'.'
      row.receipt={state:'Closed',closeReason:p.type==='PR'?undefined:stateReason,mode:'dry_run',at:ts,closedAt:ts}
    }
    row.execution=execution
    return saveRow(row)
  }
  const steps=structuredClone(row.execution?.steps||{})
  const history=[...(row.execution?.replies||[])]
  let commentUrl=steps.comment?.url
  if(text){
    const actor=await resolveExpectedActor(reader,expectedAuthor,writer)
    const intent=buildCommentIntent({
      existingIntent:null,
      repo:p.repo,
      threadKey:p.key,
      decisionId:d.id,
      actionRef:d.id+'/reply',
      replyText:text,
      actor
    })
    steps.comment={status:'pending',verified:false,intent,at:now()}
    row.execution={id:d.id,status:'pending',mode:'github',steps,replies:history,latestReply:null,attempts:(row.execution?.attempts||0)+1,at:now()}
    saveRow(row)
    const tC=Date.now()
    const posted=await writer('POST','repos/'+p.repo+'/issues/'+p.id+'/comments',{body:canonicalReply(text)+'\n\n'+intent.tag})
    const postedAuthor=String(posted?.user?.login||actor.login||'').trim().toLowerCase()||null
    steps.comment={
      status:'done',
      verified:posted?.id!=null,
      url:posted.html_url,
      id:posted.id,
      author:postedAuthor,
      replyHash:intent.replyHash,
      nonce:intent.nonce,
      bind:intent.bind,
      intent,
      at:posted.created_at||now()
    }
    commentUrl=posted.html_url
    history.push({text,url:posted.html_url,at:steps.comment.at})
    log?.({operationId,mode:'live',source:'github',action:'Posted follow-up reply on #' +p.id,target:'POST /issues/'+p.id+'/comments',effect:'executed',status:'201',durationMs:Date.now()-tC,detail:{url:posted.html_url,commentId:posted.id,replyHash:intent.replyHash,body:text}})
  }
  const execution={id:d.id,status:'sent',mode:'github',steps,replies:history,latestReply:null,attempts:(row.execution?.attempts||0)+1,at:now(),note:'Follow-up comment posted on GitHub.'}
  if(close){
    if(fresh.state!=='closed'){
      const tCl=Date.now()
      const payload=p.type==='PR'?{state:'closed'}:{state:'closed',state_reason:stateReason}
      const closed=await writer('PATCH','repos/'+p.repo+'/issues/'+p.id,payload)
      steps.close={status:'done',state:closed.state||'closed',reason:p.type==='PR'?undefined:stateReason,at:closed.closed_at||now()}
      log?.({operationId,mode:'live',source:'github',action:'Closed '+(p.type||'Issue')+' #'+p.id+(p.type==='PR'?' without merge':' ('+stateReason.replace('_',' ')+')'),target:'PATCH /issues/'+p.id,effect:'executed',status:'200',durationMs:Date.now()-tCl,detail:{payload}})
    }else{
      steps.close={status:'already_done',state:'closed',at:fresh.closed_at||now()}
    }
    execution.status='closed'
    execution.note=p.type==='PR'?'PR closed on GitHub.':'Issue closed on GitHub.'
    row.receipt={state:'Closed on GitHub',closeReason:p.type==='PR'?undefined:stateReason,mode:'github',at:now(),closedAt:steps.close.at,url:commentUrl}
  }
  row.execution=execution
  return saveRow(row)
}

async function fetchHumanRepliesAfter(reader,repo,issueNumber,{commentId,sinceAt}){
  const fresh=await reader('repos/'+repo+'/issues/'+issueNumber)
  let comments=[]
  if(fresh.comments){
    const page=Math.max(1,Math.ceil(fresh.comments/100))
    const raw=await reader('repos/'+repo+'/issues/'+issueNumber+'/comments?per_page=100&page='+page)
    if(Array.isArray(raw))comments=raw
  }
  const human=comments.filter(c=>{
    if(!c||typeof c.body!=='string')return false
    if(c.body.includes('<!-- clawback:'))return false
    if(c.user?.type==='Bot'||automated({author:c.user?.login}))return false
    if(commentId)return Number(c.id)>Number(commentId)
    if(sinceAt)return String(c.created_at||'')>String(sinceAt)
    return true
  })
  const last=human.at(-1)
  return {
    closed:fresh.state==='closed',
    closedAt:fresh.closed_at,
    latestReply:last?{count:human.length,author:last.user?.login||'author',body:last.body.trim().slice(0,1200),url:last.html_url,at:last.created_at}:null
  }
}

// Check GitHub for new human replies (or external closures) across open Follow-up threads.
// Supports optional decisionId/key scoping so refreshing one Follow-up stays fast and bounded.
export async function syncFollowUpReplies(store,{followUpRows,groupHistory,decisionId=null,key=null},{reader,saveRow,markClosed,log}){
  let checked=0, replied=0, closed=0, errors=0
  const tStart=Date.now()
  const targetThreads=key?followUpRows.filter(r=>r.packet.key===key):(decisionId?[]:followUpRows)
  for(const row of targetThreads){
    const p=row.packet, d=row.decision
    if(!d||row.receipt)continue
    checked++
    try{
      const commentStep=row.execution?.steps?.comment
      const info=await fetchHumanRepliesAfter(reader,p.repo,p.id,{commentId:commentStep?.id,sinceAt:commentStep?.at||d.at})
      const existing=row.execution||{id:d.id,status:commentStep?'sent':'pending',mode:'github',steps:{},attempts:0,at:d.at}
      row.execution={...existing,latestReply:info.latestReply,checkedAt:now()}
      if(info.latestReply)replied++
      if(info.closed){
        row.receipt={state:'Closed on GitHub',external:true,mode:'github',at:now(),closedAt:info.closedAt||now(),url:commentStep?.url}
        closed++
      }
      saveRow(row)
    }catch{errors++}
  }
  const receipts=loadReceipts(store)
  const targetGroups=decisionId?groupHistory.filter(e=>e.id===Number(decisionId)):(key?[]:groupHistory)
  const jobs=[]
  for(const entry of targetGroups){
    for(const itemEntry of [...(entry.buckets?.waiting||[]),...(entry.buckets?.actionNeeded||[])]){
      jobs.push({entry,itemEntry})
    }
  }
  let idx=0
  async function worker(){
    while(idx<jobs.length){
      const {entry,itemEntry}=jobs[idx++]
      const item=entry.group.items[itemEntry.index]
      const row=entry.plan.rows[itemEntry.index]
      const id=actionId(entry.id,item.key)
      const existing=receipts.get(id)
      const commentStep=existing?.steps?.comment
      checked++
      try{
        const info=await fetchHumanRepliesAfter(reader,entry.group.repo,item.id,{commentId:commentStep?.id,sinceAt:commentStep?.at||entry.at})
        const base=existing||{id,decisionId:entry.id,key:item.key,action:row.action,status:commentStep?'sent':'pending',mode:'github',steps:{},attempts:0,at:entry.at}
        const updated={...base,latestReply:info.latestReply,checkedAt:now()}
        if(info.latestReply)replied++
        if(info.closed){
          updated.status='closed'
          updated.external=true
          updated.steps={...(updated.steps||{}),close:{status:'already_done',state:'closed',at:info.closedAt||now()}}
          markClosed?.(item.key,{state:'Closed on GitHub',external:true,mode:'github',at:now(),closedAt:info.closedAt||now(),url:commentStep?.url})
          closed++
        }
        saveReceipt(store,updated)
      }catch{errors++}
    }
  }
  await Promise.all(Array.from({length:Math.min(4,jobs.length)},()=>worker()))
  if(checked){
    log?.({
      source:'github',
      action:'Synced '+checked+' Follow-up thread'+(checked===1?'':'s')+(replied?' · '+replied+' repl'+(replied===1?'y':'ies'):'')+(closed?' · '+closed+' closed on GitHub':''),
      target:decisionId?'D-'+decisionId:key||'Follow-up sync',
      effect:errors===checked?'failed':'executed',
      status:errors?'partial':'200',
      durationMs:Date.now()-tStart,
      detail:{checked,replied,closed,errors}
    })
  }
  return {checked,replied,closed,errors,at:now()}
}

// Stage 5 Consolidate / Split remaining scope: create a focused narrow follow-up issue,
// verify it exists, post a reciprocal link on the broad parent, and optionally close parent
// as superseded ONLY after creation + backlink verification succeed.
// In Training / dry-run mode (simulate=true), performs live read-only preflight check and
// records the full copy-ready split locally with zero GitHub writes.
export async function executeSplitScope({row,title,body,parentReply,closeParent=false,prId=null,simulate=false,actor=null},{reader,writer,saveRow,expectedAuthor=null}){
  const p=row.packet
  const cleanTitle=typeof title==='string'?title.trim():''
  const cleanBody=typeof body==='string'?body.trim():''
  const cleanReply=typeof parentReply==='string'?parentReply.trim():''
  if(!cleanTitle||cleanTitle.length>256)throw Error('Provide a narrow follow-up issue title (1–256 characters).')
  if(!cleanBody||cleanBody.length>12000)throw Error('Provide a follow-up issue body (1–12,000 characters).')
  if(!cleanReply||cleanReply.length>5000)throw Error('Provide a parent thread comment explaining the split.')
  if(!simulate&&!writer)throw Error('GitHub writes are disabled. Enable live writes or use Dry run mode.')

  // Step 1: Recheck live parent thread on GitHub (read-only).
  const fresh=await reader('repos/'+p.repo+'/issues/'+p.id)
  if(fresh.number!==p.id||!!fresh.pull_request!==(p.type==='PR')){
    throw Error('GitHub thread identity mismatch for #'+p.id+'.')
  }
  if(fresh.locked)throw Error('Parent thread #'+p.id+' is locked on GitHub.')
  if(p.type==='PR'){
    const rev=await verifyPrRevisionPreflight({repo:p.repo,prNumber:p.id,expectedHead:p.head,reader,mode:simulate?'dry_run':'live'})
    if(!rev.ok)throw Error(rev.note)
  }

  const ts=now()
  const existingSteps=structuredClone(row.execution?.steps||{})
  const decisionId='split/'+p.key+'/'+Date.now()
  const backlinkFooter='\n\n---\n_Split from #'+p.id+(prId?' (partial coverage in PR #'+prId+')':'')+' via Clawback._'
  const fullBody=cleanBody.includes('#'+p.id)?cleanBody:(cleanBody+backlinkFooter)

  if(simulate){
    const steps={
      ...existingSteps,
      create:{status:'dry_run',title:cleanTitle,body:fullBody,at:ts},
      verify:{status:'dry_run',at:ts},
      comment:{status:'dry_run',at:ts},
      ...(closeParent?{close:{status:'dry_run',state:'closed',at:ts}}:{})
    }
    row.decision={
      id:decisionId,action:'Split scope',
      reason:'Split remaining scope into focused follow-up issue: '+cleanTitle,
      reply:cleanReply,
      next:closeParent?'Track narrow follow-up issue.':'Monitor both parent #'+p.id+' and narrow follow-up issue.',
      due:new Date(Date.now()+7*86400000).toISOString().slice(0,10),
      split:{title:cleanTitle,body:fullBody,parentReply:cleanReply,closeParent:Boolean(closeParent),prId},
      at:ts,...(actor?{actor}:{})
    }
    row.execution={
      id:decisionId,status:closeParent?'closed':'sent',mode:'dry_run',steps,
      attempts:(row.execution?.attempts||0)+1,at:ts,
      note:'Dry-run scope split — copy the narrow issue draft below. Nothing sent to GitHub.'
    }
    if(closeParent){
      row.receipt={state:'Dry-run split & supersede',mode:'dry_run',at:ts,closedAt:ts}
    }
    return saveRow(row)
  }

  // Step 2: Create narrow follow-up issue idempotently (never double-create on retry).
  const steps=existingSteps
  let createdNumber=steps.create?.number||null
  let createdUrl=steps.create?.url||null
  if(steps.create?.status!=='done'||!createdNumber){
    try{
      const created=await writer('POST','repos/'+p.repo+'/issues',{title:cleanTitle,body:fullBody})
      createdNumber=created.number
      createdUrl=created.html_url||('https://github.com/'+p.repo+'/issues/'+createdNumber)
      steps.create={status:'done',number:createdNumber,url:createdUrl,title:cleanTitle,at:now()}
    }catch(error){
      steps.create={status:'failed',error:error.message,at:now()}
      row.decision=row.decision||{id:decisionId,action:'Split scope',reason:'Split remaining scope into: '+cleanTitle,reply:cleanReply,split:{title:cleanTitle,body:fullBody,parentReply:cleanReply,closeParent:Boolean(closeParent),prId},at:ts,...(actor?{actor}:{})}
      row.execution={id:decisionId,status:'failed',mode:'github',steps,attempts:(row.execution?.attempts||0)+1,at:now(),note:'Could not create narrow issue: '+error.message+' Parent #'+p.id+' remains open.'}
      return saveRow(row)
    }
  }

  // Step 3: Verify destination exists by reading back from GitHub before linking/closing parent.
  try{
    const verified=await reader('repos/'+p.repo+'/issues/'+createdNumber)
    if(verified.number!==createdNumber)throw Error('Created issue #'+createdNumber+' could not be verified.')
    steps.verify={status:'done',number:createdNumber,url:createdUrl,at:now()}
  }catch(error){
    steps.verify={status:'failed',error:error.message,at:now()}
    row.decision={id:decisionId,action:'Split scope',reason:'Split remaining scope into #'+createdNumber+': '+cleanTitle,reply:cleanReply,split:{title:cleanTitle,body:fullBody,parentReply:cleanReply,closeParent:Boolean(closeParent),prId,createdNumber,createdUrl},at:ts,...(actor?{actor}:{})}
    row.execution={id:decisionId,status:'failed',mode:'github',steps,attempts:(row.execution?.attempts||0)+1,at:now(),note:'New issue #'+createdNumber+' was not verified; parent #'+p.id+' remains open.'}
    return saveRow(row)
  }

  // Step 4: Post reciprocal link comment on parent thread idempotently with authenticated receipt verification.
  const linkNote=cleanReply.includes('#'+createdNumber)?cleanReply:(cleanReply+'\n\nRemaining scope tracked in #'+createdNumber+' ('+createdUrl+').')
  const expectedActor=await resolveExpectedActor(reader,expectedAuthor,writer)
  const linkIntent=buildCommentIntent({
    existingIntent:steps.comment?.intent,
    repo:p.repo,
    threadKey:p.key,
    decisionId:decisionId,
    actionRef:'split:'+p.key+':to:'+createdNumber,
    replyText:linkNote,
    actor:expectedActor
  })
  const persistedLinkId=['done','already_done'].includes(steps.comment?.status)?steps.comment?.id:null
  const linkCheck=await verifyCommentReceipt({
    reader,
    repo:p.repo,
    issueNumber:p.id,
    intent:linkIntent,
    actor:expectedActor,
    persistedCommentId:persistedLinkId
  })
  if(linkCheck.status==='conflict'){
    steps.comment={status:'blocked',verified:false,error:linkCheck.error.reason,intent:linkIntent,at:now()}
    row.decision={id:decisionId,action:'Split scope',reason:'Split remaining scope into #'+createdNumber+': '+cleanTitle,reply:linkNote,split:{title:cleanTitle,body:fullBody,parentReply:linkNote,closeParent:Boolean(closeParent),prId,createdNumber,createdUrl},at:ts,...(actor?{actor}:{})}
    row.execution={id:decisionId,status:'blocked',mode:'github',steps,attempts:(row.execution?.attempts||0)+1,at:now(),note:'Created #'+createdNumber+', but parent link verification failed: '+linkCheck.error.reason+' Parent stays open.'}
    return saveRow(row)
  }
  if(linkCheck.status==='verified'){
    steps.comment=buildVerifiedCommentStep(linkCheck.verified,linkIntent)
  }else{
    steps.comment={status:'pending',verified:false,intent:linkIntent,at:now()}
    row.decision={id:decisionId,action:'Split scope',reason:'Split remaining scope into #'+createdNumber+': '+cleanTitle,reply:linkNote,split:{title:cleanTitle,body:fullBody,parentReply:linkNote,closeParent:Boolean(closeParent),prId,createdNumber,createdUrl},at:ts,...(actor?{actor}:{})}
    row.execution={id:decisionId,status:'pending',mode:'github',steps,attempts:(row.execution?.attempts||0)+1,at:now()}
    saveRow(row)
    try{
      const posted=await writer('POST','repos/'+p.repo+'/issues/'+p.id+'/comments',{body:canonicalReply(linkNote)+'\n\n'+linkIntent.tag})
      const postedAuthor=String(posted?.user?.login||expectedActor.login||'').trim().toLowerCase()||null
      steps.comment={
        status:'done',
        verified:posted?.id!=null,
        url:posted.html_url,
        id:posted.id,
        author:postedAuthor,
        replyHash:linkIntent.replyHash,
        nonce:linkIntent.nonce,
        bind:linkIntent.bind,
        intent:linkIntent,
        at:posted.created_at||now()
      }
    }catch(error){
      steps.comment={status:'failed',verified:false,error:error.message,intent:linkIntent,at:now()}
      row.decision={id:decisionId,action:'Split scope',reason:'Split remaining scope into #'+createdNumber+': '+cleanTitle,reply:linkNote,split:{title:cleanTitle,body:fullBody,parentReply:linkNote,closeParent:Boolean(closeParent),prId,createdNumber,createdUrl},at:ts,...(actor?{actor}:{})}
      row.execution={id:decisionId,status:'failed',mode:'github',steps,attempts:(row.execution?.attempts||0)+1,at:now(),note:'Created #'+createdNumber+' but failed to link parent: '+error.message+' Parent stays open.'}
      return saveRow(row)
    }
  }

  // Step 5: Close broad parent as superseded ONLY when requested AND all links verified.
  let finalStatus='sent'
  let finalNote='Created #'+createdNumber+' and linked parent #'+p.id+'.'
  if(closeParent){
    if(!isVerifiedCommentStep(steps.comment)){
      row.decision={id:decisionId,action:'Split scope',reason:'Split remaining scope into #'+createdNumber+': '+cleanTitle,reply:linkNote,split:{title:cleanTitle,body:fullBody,parentReply:linkNote,closeParent:true,prId,createdNumber,createdUrl},at:ts,...(actor?{actor}:{})}
      row.execution={id:decisionId,status:'blocked',mode:'github',steps,attempts:(row.execution?.attempts||0)+1,at:now(),note:'Created #'+createdNumber+', but parent link comment is unverified; parent #'+p.id+' stays open.'}
      return saveRow(row)
    }
    if(fresh.state==='closed'){
      steps.close={status:'already_done',state:'closed',at:fresh.closed_at||now()}
    }else{
      try{
        const closed=await writer('PATCH','repos/'+p.repo+'/issues/'+p.id,{state:'closed',state_reason:'not_planned'})
        steps.close={status:'done',state:closed.state||'closed',at:closed.closed_at||now()}
      }catch(error){
        steps.close={status:'failed',error:error.message,at:now()}
        row.decision={id:decisionId,action:'Split scope',reason:'Split remaining scope into #'+createdNumber+': '+cleanTitle,reply:linkNote,split:{title:cleanTitle,body:fullBody,parentReply:linkNote,closeParent:true,prId,createdNumber,createdUrl},at:ts,...(actor?{actor}:{})}
        row.execution={id:decisionId,status:'failed',mode:'github',steps,attempts:(row.execution?.attempts||0)+1,at:now(),note:'Created #'+createdNumber+' and linked parent, but closing parent failed: '+error.message}
        return saveRow(row)
      }
    }
    finalStatus='closed'
    finalNote='Created #'+createdNumber+', linked parent, and closed #'+p.id+' as superseded.'
    row.receipt={state:'Split into #'+createdNumber+' & closed on GitHub',mode:'github',at:now(),closedAt:steps.close.at,url:createdUrl}
  }

  row.decision={
    id:decisionId,action:'Split scope',
    reason:'Split remaining scope into #'+createdNumber+': '+cleanTitle,
    reply:linkNote,
    next:'Track remaining work in #'+createdNumber+'.',
    due:new Date(Date.now()+7*86400000).toISOString().slice(0,10),
    split:{title:cleanTitle,body:fullBody,parentReply:linkNote,closeParent:Boolean(closeParent),prId,createdNumber,createdUrl},
    at:ts,...(actor?{actor}:{})
  }
  row.execution={id:decisionId,status:finalStatus,mode:'github',steps,attempts:(row.execution?.attempts||0)+1,at:now(),note:finalNote}
  return saveRow(row)
}

// Multi-thread Shared Decision Stage 5 split: create ONE focused narrow follow-up issue
// from a shared case or saved decision, verify it exists, optionally post reciprocal backlink
// comments on selected source threads, and optionally close selected broad threads ONLY after
// creation + verification + linking succeed. Zero GitHub writes in Training / dry-run mode.
export async function executeGroupSplitScope(
  {repo,scopeKey,question,sourceItems=[],title,body,parentReply='',linkSources=true,closeSources=false,simulate=false,actor=null,existing=null},
  {reader,writer,saveSplit,markClosed,expectedAuthor=null}
){
  const cleanTitle=typeof title==='string'?title.trim():''
  const cleanBody=typeof body==='string'?body.trim():''
  const cleanReply=typeof parentReply==='string'?parentReply.trim():''
  if(!cleanTitle||cleanTitle.length>256)throw Error('Provide a narrow follow-up issue title (1–256 characters).')
  if(!cleanBody||cleanBody.length>12000)throw Error('Provide a follow-up issue body (1–12,000 characters).')
  if(linkSources&&sourceItems.length&&(!cleanReply||cleanReply.length>5000)){
    throw Error('Provide a contributor comment for the selected source threads (or uncheck linking).')
  }
  if(!simulate&&!writer)throw Error('GitHub writes are disabled. Enable live writes or use Dry run mode.')

  const selected=sourceItems.slice(0,25)
  const freshMap=new Map()
  if(reader){
    for(const item of selected){
      const fresh=await reader('repos/'+repo+'/issues/'+item.id)
      if(fresh.number!==item.id||!!fresh.pull_request!==(item.type==='PR')){
        throw Error('GitHub thread identity mismatch for #'+item.id+'.')
      }
      if((linkSources||closeSources)&&fresh.locked)throw Error('Thread #'+item.id+' is locked on GitHub.')
      if((linkSources||closeSources)&&item.type==='PR'){
        const rev=await verifyPrRevisionPreflight({repo,prNumber:item.id,expectedHead:item.head,reader,mode:simulate?'dry_run':'live'})
        if(!rev.ok)throw Error(rev.note)
      }
      freshMap.set(item.key,fresh)
    }
  }

  const ts=now()
  const splitId=existing?.id||('gsplit:'+scopeKey+':'+Date.now())
  const refTags=selected.map(i=>'#'+i.id).join(', ')
  const backlinkFooter='\n\n---\n_Split from shared decision “'+question+'”'+(refTags?' ('+refTags+')':'')+' via Clawback._'
  const needsFooter=refTags?!selected.some(i=>cleanBody.includes('#'+i.id)):!cleanBody.includes('via Clawback')
  const fullBody=needsFooter?(cleanBody+backlinkFooter):cleanBody
  const sourceKeys=selected.map(i=>i.key)
  const sourceIds=selected.map(i=>i.id)

  if(simulate){
    const steps={
      create:{status:'dry_run',title:cleanTitle,body:fullBody,at:ts},
      verify:{status:'dry_run',at:ts},
      links:Object.fromEntries(linkSources?selected.map(i=>[i.key,{status:'dry_run',id:i.id,at:ts}]):[]),
      closes:Object.fromEntries(closeSources?selected.map(i=>[i.key,{status:'dry_run',id:i.id,state:'closed',at:ts}]):[])
    }
    const record={
      id:splitId,scopeKey,repo,question,mode:'dry_run',status:closeSources&&selected.length?'closed':'sent',
      title:cleanTitle,body:fullBody,parentReply:cleanReply,sourceKeys,sourceIds,
      linkSources:Boolean(linkSources&&selected.length),closeSources:Boolean(closeSources&&selected.length),
      steps,attempts:(existing?.attempts||0)+1,at:ts,...(actor?{actor}:{}),
      note:'Dry-run shared-case split — copy the narrow issue draft below. Nothing sent to GitHub.'
    }
    return saveSplit(record)
  }

  const steps=structuredClone(existing?.steps||{links:{},closes:{}})
  steps.links=steps.links||{}
  steps.closes=steps.closes||{}
  let createdNumber=steps.create?.number||null
  let createdUrl=steps.create?.url||null

  // Step 2: Create narrow follow-up issue idempotently (never double-create on retry).
  if(steps.create?.status!=='done'||!createdNumber){
    try{
      const created=await writer('POST','repos/'+repo+'/issues',{title:cleanTitle,body:fullBody})
      createdNumber=created.number
      createdUrl=created.html_url||('https://github.com/'+repo+'/issues/'+createdNumber)
      steps.create={status:'done',number:createdNumber,url:createdUrl,title:cleanTitle,at:now()}
    }catch(error){
      steps.create={status:'failed',error:error.message,at:now()}
      return saveSplit({
        id:splitId,scopeKey,repo,question,mode:'github',status:'failed',
        title:cleanTitle,body:fullBody,parentReply:cleanReply,sourceKeys,sourceIds,
        linkSources:Boolean(linkSources&&selected.length),closeSources:Boolean(closeSources&&selected.length),
        steps,attempts:(existing?.attempts||0)+1,at:now(),...(actor?{actor}:{}),
        note:'Could not create narrow issue: '+error.message+' All source threads remain open.'
      })
    }
  }

  // Step 3: Verify destination exists on GitHub before commenting or closing any source thread.
  try{
    const verified=await reader('repos/'+repo+'/issues/'+createdNumber)
    if(verified.number!==createdNumber)throw Error('Created issue #'+createdNumber+' could not be verified.')
    steps.verify={status:'done',number:createdNumber,url:createdUrl,at:now()}
  }catch(error){
    steps.verify={status:'failed',error:error.message,at:now()}
    return saveSplit({
      id:splitId,scopeKey,repo,question,mode:'github',status:'failed',
      title:cleanTitle,body:fullBody,parentReply:cleanReply,sourceKeys,sourceIds,
      createdNumber,createdUrl,
      linkSources:Boolean(linkSources&&selected.length),closeSources:Boolean(closeSources&&selected.length),
      steps,attempts:(existing?.attempts||0)+1,at:now(),...(actor?{actor}:{}),
      note:'New issue #'+createdNumber+' could not be verified; source threads remain untouched.'
    })
  }

  let failedLinks=0, failedCloses=0
  const linkBody=cleanReply
    ?(cleanReply.includes('#'+createdNumber)?cleanReply:(cleanReply+'\n\nRemaining scope tracked in #'+createdNumber+' ('+createdUrl+').'))
    :('Remaining scope split into #'+createdNumber+' ('+createdUrl+').')

  // Step 4: Post reciprocal link comments idempotently on selected source threads with authenticated receipts.
  if(linkSources&&selected.length){
    const expectedActor=await resolveExpectedActor(reader,expectedAuthor,writer)
    for(const item of selected){
      const cur=steps.links[item.key]
      const linkIntent=buildCommentIntent({
        existingIntent:cur?.intent,
        repo,
        threadKey:item.key,
        decisionId:splitId,
        actionRef:'group-split:'+splitId+':'+item.key+':to:'+createdNumber,
        replyText:linkBody,
        actor:expectedActor
      })
      try{
        const persistedId=['done','already_done'].includes(cur?.status)?(cur?.commentId??cur?.id??null):null
        const check=await verifyCommentReceipt({
          reader,
          repo,
          issueNumber:item.id,
          intent:linkIntent,
          actor:expectedActor,
          persistedCommentId:persistedId
        })
        if(check.status==='conflict'){
          steps.links[item.key]={status:'blocked',verified:false,id:item.id,error:check.error.reason,intent:linkIntent,at:now()}
          failedLinks++
          continue
        }
        if(check.status==='verified'){
          steps.links[item.key]={
            status:'already_done',
            verified:true,
            id:item.id,
            url:check.verified.url,
            commentId:check.verified.commentId,
            author:check.verified.author,
            replyHash:check.verified.replyHash,
            nonce:check.verified.nonce,
            bind:check.verified.bind,
            intent:linkIntent,
            at:check.verified.at
          }
          continue
        }
        steps.links[item.key]={status:'pending',verified:false,id:item.id,intent:linkIntent,at:now()}
        saveSplit({
          id:splitId,scopeKey,repo,question,mode:'github',status:'pending',
          title:cleanTitle,body:fullBody,parentReply:linkBody,sourceKeys,sourceIds,
          createdNumber,createdUrl,
          linkSources:Boolean(linkSources&&selected.length),closeSources:Boolean(closeSources&&selected.length),
          steps,attempts:(existing?.attempts||0)+1,at:now(),...(actor?{actor}:{})
        })
        const posted=await writer('POST','repos/'+repo+'/issues/'+item.id+'/comments',{body:canonicalReply(linkBody)+'\n\n'+linkIntent.tag})
        const postedAuthor=String(posted?.user?.login||expectedActor.login||'').trim().toLowerCase()||null
        steps.links[item.key]={
          status:'done',
          verified:posted?.id!=null,
          id:item.id,
          url:posted.html_url,
          commentId:posted.id,
          author:postedAuthor,
          replyHash:linkIntent.replyHash,
          nonce:linkIntent.nonce,
          bind:linkIntent.bind,
          intent:linkIntent,
          at:posted.created_at||now()
        }
      }catch(error){
        steps.links[item.key]={status:'failed',verified:false,id:item.id,error:error.message,intent:linkIntent,at:now()}
        failedLinks++
      }
    }
  }

  // Step 5: Optionally close selected source threads as superseded ONLY when link comment is verified.
  if(closeSources&&selected.length){
    for(const item of selected){
      const linkStep=steps.links[item.key]
      if(linkSources&&!(linkStep&&['done','already_done'].includes(linkStep.status)&&linkStep.verified===true&&linkStep.commentId!=null))continue
      const cur=steps.closes[item.key]
      if(['done','already_done'].includes(cur?.status))continue
      const fresh=freshMap.get(item.key)
      if(fresh?.state==='closed'){
        steps.closes[item.key]={status:'already_done',id:item.id,state:'closed',at:fresh.closed_at||now()}
        continue
      }
      try{
        const payload=item.type==='PR'?{state:'closed'}:{state:'closed',state_reason:'not_planned'}
        const closed=await writer('PATCH','repos/'+repo+'/issues/'+item.id,payload)
        steps.closes[item.key]={status:'done',id:item.id,state:closed.state||'closed',at:closed.closed_at||now()}
        markClosed?.(item.key,{state:'Split into #'+createdNumber+' & closed on GitHub',mode:'github',at:now(),closedAt:steps.closes[item.key].at,url:createdUrl})
      }catch(error){
        steps.closes[item.key]={status:'failed',id:item.id,error:error.message,at:now()}
        failedCloses++
      }
    }
  }

  const anyFailed=failedLinks>0||failedCloses>0
  const status=anyFailed?'failed':(closeSources&&selected.length?'closed':'sent')
  const note=anyFailed
    ?'Created #'+createdNumber+', but '+(failedLinks?failedLinks+' link comment(s)':'')+(failedLinks&&failedCloses?' and ':'')+(failedCloses?failedCloses+' close(s)':'')+' failed. Retry to finish without duplicating #'+createdNumber+'.'
    :'Created #'+createdNumber+(linkSources&&selected.length?' and linked '+selected.length+' thread'+(selected.length===1?'':'s'):'')+(closeSources&&selected.length?' (closed superseded).':'.')

  return saveSplit({
    id:splitId,scopeKey,repo,question,mode:'github',status,
    title:cleanTitle,body:fullBody,parentReply:linkBody,sourceKeys,sourceIds,
    createdNumber,createdUrl,
    linkSources:Boolean(linkSources&&selected.length),closeSources:Boolean(closeSources&&selected.length),
    steps,attempts:(existing?.attempts||0)+1,at:now(),...(actor?{actor}:{}),note
  })
}
