// Durable per-action receipts and guarded idempotent execution (Workflow 2.1 steps 5-6).
import {automated} from './workflow.js'
const now=()=>new Date().toISOString()

export const actionId=(decisionId,key)=>'D-'+decisionId+'/'+key
export const marker=(decisionId,key)=>'<!-- clawback:'+actionId(decisionId,key)+' -->'
export const wantsClose=action=>action==='Close'||action==='Decline'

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

async function findExistingMarker(reader,repo,issueNumber,tag){
  for(let page=1;page<=5;page++){
    const comments=await reader('repos/'+repo+'/issues/'+issueNumber+'/comments?per_page=100&page='+page)
    if(!Array.isArray(comments)||!comments.length)return null
    const hit=comments.find(c=>typeof c.body==='string'&&c.body.includes(tag))
    if(hit)return hit
    if(comments.length<100)return null
  }
  return null
}

// Preflight gate + durable idempotent execution for one thread in a saved shared decision.
export async function executeDecisionRow(store,{entry,key,close,closeReason,body,dryRun=false,simulate=false,operationId=null},{reader,writer,markClosed,log}){
  const index=entry.group.items.findIndex(i=>i.key===key)
  if(index<0)throw Error('Thread not found in this decision.')
  const item=entry.group.items[index]
  const row=entry.plan.rows[index]
  if(row.action==='Untouched')throw Error('Separate threads cannot be executed from this decision.')
  if(!dryRun&&!simulate&&!writer)throw Error('GitHub sandbox writes are disabled. Enable CLAWBACK_SANDBOX_WRITE=1 on a private sandbox or use Simulation mode.')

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
  const tag=isFreshFollowUpReply?('<!-- clawback:'+id+'/reply/'+Date.now()+' -->'):marker(entry.id,item.key)
  const mode=dryRun||simulate?'simulation':'live'

  // Step 1: Pre-execution safety gate — recheck live GitHub state before every write or simulation.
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
  if(item.type==='PR'&&item.head){
    const tPr=Date.now()
    const pr=await reader('repos/'+repo+'/pulls/'+item.id)
    log?.({operationId,mode,source:'github',action:'Verified PR #'+item.id+' head SHA',target:'GET /pulls/'+item.id,effect:'executed',status:'200',durationMs:Date.now()-tPr,detail:{head:pr.head?.sha?.slice(0,10),expected:item.head.slice(0,10)}})
    if(pr.head?.sha&&pr.head.sha!==item.head){
      const blocked={id,decisionId:entry.id,key:item.key,action:row.action,status:'blocked',mode:dryRun||simulate?'dry_run':'github',
        steps,attempts:(existing?.attempts||0)+1,at:now(),note:'PR head changed on GitHub ('+pr.head.sha.slice(0,10)+' ≠ '+item.head.slice(0,10)+'). Re-review before acting.',
        drift:{expected:item.head,live:pr.head.sha},
        lastAttempt:{reply:replyText,close:shouldClose,closeReason:stateReason}}
      log?.({operationId,mode,source:'github',action:'Blocked write: PR #'+item.id+' head SHA drifted',target:'#'+item.id,effect:'failed',status:'blocked',detail:{head:pr.head.sha.slice(0,10),expected:item.head.slice(0,10)}})
      return dryRun?{dryRun:true,blocked:true,receipt:blocked,planned:[]}:{receipt:saveReceipt(store,blocked)}
    }
  }

  // Step 2: Check idempotency marker against GitHub comments so retries never double-post.
  let priorComment=null
  if(shouldComment&&!isFreshFollowUpReply&&!['done','already_done','dry_run'].includes(steps.comment?.status)){
    priorComment=await findExistingMarker(reader,repo,item.id,tag)
  }

  if(dryRun){
    const planned=[]
    if(shouldComment){
      if(!isFreshFollowUpReply&&(['done','already_done'].includes(steps.comment?.status)||priorComment)){
        planned.push({step:'comment',status:'already_done',summary:'Comment already posted on GitHub (idempotency marker found).',url:steps.comment?.url||priorComment?.html_url})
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
      operationId,mode:'simulation',source:'github',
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
      log?.({operationId,mode:'simulation',source:'database',action:'Stored simulated close receipt for '+item.type+' #'+item.id,target:'sqlite',effect:'executed',status:'ok'})
      return {receipt:saved}
    }
    const receipt={id,decisionId:entry.id,key:item.key,action:row.action,status:'sent',mode:'dry_run',
      steps,replies,latestReply:null,attempts:(existing?.attempts||0)+1,at:ts,note:'Reply recorded.'}
    const saved=saveReceipt(store,receipt)
    log?.({operationId,mode:'simulation',source:'database',action:'Stored simulated reply receipt for '+item.type+' #'+item.id,target:'sqlite',effect:'executed',status:'ok'})
    return {receipt:saved}
  }

  const replies=[...(existing?.replies||[])]
  const receipt={id,decisionId:entry.id,key:item.key,action:row.action,closeReason:shouldClose&&item.type!=='PR'?stateReason:undefined,status:'pending',mode:'github',
    steps,replies,latestReply:null,attempts:(existing?.attempts||0)+1,at:now()}

  // Step 3: Execute comment step idempotently.
  if(shouldComment){
    if(!isFreshFollowUpReply&&['done','already_done'].includes(steps.comment?.status)){
      // Never replay a confirmed comment.
    }else if(!isFreshFollowUpReply&&priorComment){
      steps.comment={status:'already_done',url:priorComment.html_url,id:priorComment.id,at:priorComment.created_at||now()}
    }else{
      const tC=Date.now()
      try{
        const posted=await writer('POST','repos/'+repo+'/issues/'+item.id+'/comments',{body:replyText+'\n\n'+tag})
        steps.comment={status:'done',url:posted.html_url,id:posted.id,at:posted.created_at||now()}
        replies.push({text:replyText,url:posted.html_url,at:steps.comment.at})
        log?.({operationId,mode:'live',source:'github',action:'Posted comment on '+item.type+' #'+item.id,target:'POST /issues/'+item.id+'/comments',effect:'executed',status:'201',durationMs:Date.now()-tC,detail:{url:posted.html_url,body:replyText}})
      }catch(error){
        steps.comment={status:'failed',error:error.message,at:now()}
        receipt.status='failed'
        receipt.note=error.message
        receipt.lastAttempt={reply:replyText,close:shouldClose,closeReason:stateReason}
        log?.({operationId,mode:'live',source:'github',action:'Failed posting comment on '+item.type+' #'+item.id,target:'POST /issues/'+item.id+'/comments',effect:'failed',status:'error',durationMs:Date.now()-tC,detail:{error:error.message}})
        return {receipt:saveReceipt(store,receipt)}
      }
    }
  }

  // Step 4: Execute close step idempotently (only after comment succeeds).
  if(shouldClose){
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
export async function executeSingleThread({row,close,closeReason,dryRun=false,simulate=false,operationId=null},{reader,writer,saveRow,log}){
  const p=row.packet, d=row.decision
  if(!d||d.groupId)throw Error('No standalone decision to execute.')
  if(!dryRun&&!simulate&&!writer)throw Error('GitHub sandbox writes are disabled. Enable CLAWBACK_SANDBOX_WRITE=1 or use Simulation mode.')

  const existing=row.execution||null
  const steps=structuredClone(existing?.steps||{})
  const shouldComment=!!d.reply?.trim()
  const shouldClose=close!==undefined?!!close:d.action==='Propose closure'
  if(!shouldComment&&!shouldClose)throw Error('No GitHub comment or close action on this decision.')
  const stateReason=closeReason||(['Fixed on main','Solved differently'].includes(d.category)?'completed':'not_planned')
  const tag='<!-- clawback:'+d.id+' -->'
  const mode=dryRun||simulate?'simulation':'live'

  // Step 1: Recheck live GitHub state before writing or simulating.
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
  if(p.type==='PR'&&p.head){
    const tPr=Date.now()
    const pr=await reader('repos/'+p.repo+'/pulls/'+p.id)
    log?.({operationId,mode,source:'github',action:'Verified PR #'+p.id+' head SHA',target:'GET /pulls/'+p.id,effect:'executed',status:'200',durationMs:Date.now()-tPr,detail:{head:pr.head?.sha?.slice(0,10),expected:p.head.slice(0,10)}})
    if(pr.head?.sha&&pr.head.sha!==p.head){
      row.execution={id:d.id,status:'blocked',mode:dryRun||simulate?'dry_run':'github',steps,attempts:(existing?.attempts||0)+1,at:now(),note:'PR head changed on GitHub ('+pr.head.sha.slice(0,10)+' ≠ '+p.head.slice(0,10)+'). Re-review before acting.'}
      log?.({operationId,mode,source:'github',action:'Blocked write: PR #'+p.id+' head SHA drifted',target:'#'+p.id,effect:'failed',status:'blocked'})
      return dryRun?{dryRun:true,blocked:true,execution:row.execution,planned:[]}:saveRow(row)
    }
  }

  // Step 2: Check idempotency marker so retries never double-post.
  let priorComment=null
  if(shouldComment&&!['done','already_done','dry_run'].includes(steps.comment?.status)){
    priorComment=await findExistingMarker(reader,p.repo,p.id,tag)
  }

  if(dryRun){
    const planned=[]
    if(shouldComment){
      planned.push(['done','already_done'].includes(steps.comment?.status)||priorComment
        ?{step:'comment',status:'already_done',url:steps.comment?.url||priorComment?.html_url}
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
      operationId,mode:'simulation',source:'github',
      action:(shouldComment&&shouldClose?'Post reply & close ':shouldClose?'Close ':'Post reply on ')+(p.type||'Issue')+' #'+p.id+(shouldClose&&p.type!=='PR'?' ('+stateReason.replace('_',' ')+')':''),
      target:(shouldComment&&shouldClose?'POST + PATCH':shouldClose?'PATCH':'POST')+' /issues/'+p.id,
      effect:'simulated',status:'dry_run',
      detail:{...(shouldComment?{wouldPost:{path:'repos/'+p.repo+'/issues/'+p.id+'/comments',body:d.reply.trim()}}:{}),...(shouldClose?{wouldPatch:{path:'repos/'+p.repo+'/issues/'+p.id,body:patchPayload}}:{})}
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

  // Step 3: Post comment idempotently.
  if(shouldComment){
    if(['done','already_done'].includes(steps.comment?.status)){
      // Already posted.
    }else if(priorComment){
      steps.comment={status:'already_done',url:priorComment.html_url,id:priorComment.id,at:priorComment.created_at||now()}
    }else{
      const tC=Date.now()
      try{
        const posted=await writer('POST','repos/'+p.repo+'/issues/'+p.id+'/comments',{body:d.reply.trim()+'\n\n'+tag})
        steps.comment={status:'done',url:posted.html_url,id:posted.id,at:posted.created_at||now()}
        log?.({operationId,mode:'live',source:'github',action:'Posted comment on '+(p.type||'Issue')+' #'+p.id,target:'POST /issues/'+p.id+'/comments',effect:'executed',status:'201',durationMs:Date.now()-tC,detail:{url:posted.html_url,body:d.reply.trim()}})
      }catch(error){
        steps.comment={status:'failed',error:error.message,at:now()}
        execution.status='failed'
        execution.note=error.message
        row.execution=execution
        log?.({operationId,mode:'live',source:'github',action:'Failed posting comment on #'+p.id,target:'POST /issues/'+p.id+'/comments',effect:'failed',status:'error',durationMs:Date.now()-tC,detail:{error:error.message}})
        return saveRow(row)
      }
    }
  }

  // Step 4: Close on GitHub idempotently (only after comment succeeds).
  if(shouldClose){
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
export async function replySingleThread({row,body,close=false,closeReason='completed',simulate=false,operationId=null},{reader,writer,saveRow,log}){
  const p=row.packet, d=row.decision
  if(!d||d.groupId)throw Error('No standalone decision to reply on.')
  if(!simulate&&!writer)throw Error('GitHub sandbox writes are disabled. Enable CLAWBACK_SANDBOX_WRITE=1 or use Simulation mode.')
  const text=typeof body==='string'?body.trim():''
  if(!close&&(!text||text.length>6000))throw Error('Write a follow-up reply (1–6,000 characters).')
  const stateReason=closeReason==='not_planned'?'not_planned':'completed'
  const mode=simulate?'simulation':'live'
  const t0=Date.now()
  const fresh=await reader('repos/'+p.repo+'/issues/'+p.id)
  log?.({operationId,mode,source:'github',action:'Preflight check verified '+(p.type||'Issue')+' #'+p.id+' ('+fresh.state+')',target:'GET /issues/'+p.id,effect:'executed',status:'200',durationMs:Date.now()-t0,detail:{state:fresh.state,locked:Boolean(fresh.locked)}})
  if(fresh.number!==p.id||!!fresh.pull_request!==(p.type==='PR'))throw Error('GitHub thread identity mismatch for #'+p.id+'.')
  if(fresh.locked)throw Error('Discussion is locked on GitHub.')
  if(simulate){
    const ts=now()
    const steps=structuredClone(row.execution?.steps||{})
    if(text)steps.comment={status:'dry_run',at:ts}
    const history=text?[...(row.execution?.replies||[]),{text,at:ts,mode:'dry_run'}]:[...(row.execution?.replies||[])]
    const patchPayload=p.type==='PR'?{state:'closed'}:{state:'closed',state_reason:stateReason}
    log?.({
      operationId,mode:'simulation',source:'github',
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
    const tag='<!-- clawback:'+d.id+'/reply/'+Date.now()+' -->'
    const tC=Date.now()
    const posted=await writer('POST','repos/'+p.repo+'/issues/'+p.id+'/comments',{body:text+'\n\n'+tag})
    steps.comment={status:'done',url:posted.html_url,id:posted.id,at:posted.created_at||now()}
    commentUrl=posted.html_url
    history.push({text,url:posted.html_url,at:steps.comment.at})
    log?.({operationId,mode:'live',source:'github',action:'Posted follow-up reply on #' +p.id,target:'POST /issues/'+p.id+'/comments',effect:'executed',status:'201',durationMs:Date.now()-tC,detail:{url:posted.html_url,body:text}})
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
export async function executeSplitScope({row,title,body,parentReply,closeParent=false,prId=null,simulate=false,actor=null},{reader,writer,saveRow}){
  const p=row.packet
  const cleanTitle=typeof title==='string'?title.trim():''
  const cleanBody=typeof body==='string'?body.trim():''
  const cleanReply=typeof parentReply==='string'?parentReply.trim():''
  if(!cleanTitle||cleanTitle.length>256)throw Error('Provide a narrow follow-up issue title (1–256 characters).')
  if(!cleanBody||cleanBody.length>12000)throw Error('Provide a follow-up issue body (1–12,000 characters).')
  if(!cleanReply||cleanReply.length>5000)throw Error('Provide a parent thread comment explaining the split.')
  if(!simulate&&!writer)throw Error('GitHub writes are disabled. Enable live writes or use Training / dry-run mode.')

  // Step 1: Recheck live parent thread on GitHub (read-only).
  const fresh=await reader('repos/'+p.repo+'/issues/'+p.id)
  if(fresh.number!==p.id||!!fresh.pull_request!==(p.type==='PR')){
    throw Error('GitHub thread identity mismatch for #'+p.id+'.')
  }
  if(fresh.locked)throw Error('Parent thread #'+p.id+' is locked on GitHub.')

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
      note:'Simulated scope split (dry-run) — copy the narrow issue draft below. Nothing sent to GitHub.'
    }
    if(closeParent){
      row.receipt={state:'Simulated split & supersede (dry-run)',mode:'dry_run',at:ts,closedAt:ts}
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

  // Step 4: Post reciprocal link comment on parent thread idempotently.
  const tag='<!-- clawback:split:'+p.key+':to:'+createdNumber+' -->'
  const linkNote=cleanReply.includes('#'+createdNumber)?cleanReply:(cleanReply+'\n\nRemaining scope tracked in #'+createdNumber+' ('+createdUrl+').')
  if(!['done','already_done'].includes(steps.comment?.status)){
    const prior=await findExistingMarker(reader,p.repo,p.id,tag)
    if(prior){
      steps.comment={status:'already_done',url:prior.html_url,id:prior.id,at:prior.created_at||now()}
    }else{
      try{
        const posted=await writer('POST','repos/'+p.repo+'/issues/'+p.id+'/comments',{body:linkNote+'\n\n'+tag})
        steps.comment={status:'done',url:posted.html_url,id:posted.id,at:posted.created_at||now()}
      }catch(error){
        steps.comment={status:'failed',error:error.message,at:now()}
        row.decision={id:decisionId,action:'Split scope',reason:'Split remaining scope into #'+createdNumber+': '+cleanTitle,reply:linkNote,split:{title:cleanTitle,body:fullBody,parentReply:linkNote,closeParent:Boolean(closeParent),prId,createdNumber,createdUrl},at:ts,...(actor?{actor}:{})}
        row.execution={id:decisionId,status:'failed',mode:'github',steps,attempts:(row.execution?.attempts||0)+1,at:now(),note:'Created #'+createdNumber+' but failed to link parent: '+error.message+' Parent stays open.'}
        return saveRow(row)
      }
    }
  }

  // Step 5: Close broad parent as superseded ONLY when requested AND all links verified.
  let finalStatus='sent'
  let finalNote='Created #'+createdNumber+' and linked parent #'+p.id+'.'
  if(closeParent){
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
  {reader,writer,saveSplit,markClosed}
){
  const cleanTitle=typeof title==='string'?title.trim():''
  const cleanBody=typeof body==='string'?body.trim():''
  const cleanReply=typeof parentReply==='string'?parentReply.trim():''
  if(!cleanTitle||cleanTitle.length>256)throw Error('Provide a narrow follow-up issue title (1–256 characters).')
  if(!cleanBody||cleanBody.length>12000)throw Error('Provide a follow-up issue body (1–12,000 characters).')
  if(linkSources&&sourceItems.length&&(!cleanReply||cleanReply.length>5000)){
    throw Error('Provide a contributor comment for the selected source threads (or uncheck linking).')
  }
  if(!simulate&&!writer)throw Error('GitHub writes are disabled. Enable live writes or use Training / dry-run mode.')

  const selected=sourceItems.slice(0,25)
  const freshMap=new Map()
  if(reader){
    for(const item of selected){
      const fresh=await reader('repos/'+repo+'/issues/'+item.id)
      if(fresh.number!==item.id||!!fresh.pull_request!==(item.type==='PR')){
        throw Error('GitHub thread identity mismatch for #'+item.id+'.')
      }
      if((linkSources||closeSources)&&fresh.locked)throw Error('Thread #'+item.id+' is locked on GitHub.')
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
      note:'Simulated shared-case split (dry-run) — copy the narrow issue draft below. Nothing sent to GitHub.'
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

  // Step 4: Post reciprocal link comments idempotently on selected source threads.
  if(linkSources&&selected.length){
    for(const item of selected){
      const cur=steps.links[item.key]
      if(['done','already_done'].includes(cur?.status))continue
      const tag='<!-- clawback:group-split:'+splitId+':'+item.key+':to:'+createdNumber+' -->'
      try{
        const prior=await findExistingMarker(reader,repo,item.id,tag)
        if(prior){
          steps.links[item.key]={status:'already_done',id:item.id,url:prior.html_url,commentId:prior.id,at:prior.created_at||now()}
        }else{
          const posted=await writer('POST','repos/'+repo+'/issues/'+item.id+'/comments',{body:linkBody+'\n\n'+tag})
          steps.links[item.key]={status:'done',id:item.id,url:posted.html_url,commentId:posted.id,at:posted.created_at||now()}
        }
      }catch(error){
        steps.links[item.key]={status:'failed',id:item.id,error:error.message,at:now()}
        failedLinks++
      }
    }
  }

  // Step 5: Optionally close selected source threads as superseded ONLY when link succeeded.
  if(closeSources&&selected.length){
    for(const item of selected){
      if(linkSources&&!['done','already_done'].includes(steps.links[item.key]?.status))continue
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
