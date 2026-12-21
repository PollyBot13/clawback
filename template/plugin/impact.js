import {draft} from './choices.js'

// Suggestions are deliberately narrower than a maintainer's local choices.
export function maintainerActions(item){
  return ['Untouched','Keep','Ask',...(item.type==='PR'?['Review']:[]),'Decline','Close','Other']
}
export const labels={Other:'Other',Decline:'Decline',Close:'Close',Ask:'Ask author',Review:'Request review',Keep:'Keep open',Untouched:'Separate'}
export function actionLabel(action,item){
  if(action==='Untouched')return 'Separate'
  if(action==='Close')return 'Close'
  if(action==='Ask'&&item?.type==='PR')return 'Request changes'
  return labels[action]||action
}
export const needsReply=action=>['Ask','Review','Close','Decline'].includes(action)
export const nextStep={
  Other:'Review the recorded plan.',
  Decline:'Review the policy explanation and check for an uncovered need.',
  Ask:'Check whether the question was sent and answered.',
  Review:'Check whether a reviewer has examined the patch.',
  Keep:'Revisit the evidence before changing the thread.',
  Close:'Review the local closure proposal. Nothing was sent.'
}
// A new policy is our proposal, not a requirement the author overlooked.
// This is also the immediate, editable draft while local inference runs.
export function patchRequest(policy){
  if(!policy||policy==='Ask for evidence'||policy.length>500||/https?:\/\/|@[\w-]/i.test(policy)){
    return 'Thanks for the patch! Could you add a focused example that shows the behavior before and after the change?'
  }
  const direction=policy.trim().replace(/\.$/,'')
  if(/^(retry|keep|use|allow|show|add|remove|preserve|limit|offer|remember|require|support|wait|pause|ask)\s+[^.!?\n]+$/i.test(direction)){
    const request=direction[0].toLowerCase()+direction.slice(1)
    return 'Thanks for working on this! Could you update the patch to '+request.replace(/^retry maximum /,'retry at most ')+'?'
  }
  return 'Thanks for the patch! We’re considering this approach: “'+policy+'” Could you update the patch to try it?'
}
export function asksForChange(text,policy=''){
  const request=/\b(?:could|would|can) you\b[^?]*\?/i
  const compliance=/\b(?:align\w*|compli\w*|comply|conform\w*|our (?:new )?(?:\w+ )?(?:policy|requirements?)|as agreed|per policy|already agreed|confirm|verify)\b/i
  // The initial attempt isn't a retry. Preserve explicit limits rather than
  // sending the author a more fluent but different numerical requirement.
  const numbers=value=>value.match(/\d+(?:\.\d+)?/g)||[]
  const limits=numbers(policy)
  if(limits.length&&limits.join('/')!==numbers(text).join('/'))return false
  if(/\bretr(?:y|ies)\b/i.test(policy)&&/\b(?:\d+|one|two|three|four|five) (?:total )?attempts?\b/i.test(text)&&!/\battempts?\b/i.test(policy))return false
  return request.test(text)&&!compliance.test(text)
}
export function suggestion(item,action,policy){
  let reason=item.why
  if(action==='Review'&&item.review)return {key:item.key,action,...item.review}
  if(action==='Decline')reason='Explain why the approach falls outside the chosen policy.'
  if(action==='Ask'&&item.type==='PR')return {key:item.key,action,reason:'Request a revision before deciding.',reply:patchRequest(policy)}
  if(action==='Ask')reason='Ask for a concrete example before deciding.'
  if(action==='Review')reason='Check the proposed change against the need before accepting or declining it.'
  if(action==='Keep')reason='Keep this thread open while the evidence is checked.'
  if(action==='Untouched'&&!item.exclusion)reason='Handle this thread separately.'
  if(action==='Close')reason=policy&&!/^Close all eligible\b/i.test(policy)?'Close under decision: '+policy:'Close as not planned / outside current scope.'
  return {key:item.key,action,reason,reply:draft(item,action,policy)}
}
export function summary(rows,items){
  const parts=[]
  const add=(n,one,many)=>{if(n)parts.push(n+' '+(n===1?one:many))}
  const countAction=a=>rows.filter(r=>r.action===a).length
  add(countAction('Other'),'custom action','custom actions')
  add(countAction('Decline'),'declined approach','declined approaches')
  add(countAction('Close'),'closure','closures')
  add(countAction('Review'),'review','reviews')
  if(items?.length===rows.length){
    const prAsk=rows.filter((r,i)=>r.action==='Ask'&&items[i]?.type==='PR').length
    const issueAsk=rows.filter((r,i)=>r.action==='Ask'&&items[i]?.type!=='PR').length
    add(prAsk,'change request','change requests')
    add(issueAsk,'question','questions')
  }else add(countAction('Ask'),'question','questions')
  add(countAction('Keep'),'kept open','kept open')
  return parts.join(' · ')
}
export function conflicts(row){
  const text=row.reason+' '+row.reply
  if(row.action==='Untouched')return false
  return row.action!=='Close' && /\b(closing this|will close|propose clos(?:ing|ure)|we(?:’|')re closing|close (?:this|the) (?:issue|pr|thread))\b/i.test(text) ||
    row.action==='Close' && /\b(keep(?:ing)? (?:(?:this |the )?(?:issue |thread |pr )?|it )open|request(?:ing)? (?:a )?review)\b/i.test(text)
}
