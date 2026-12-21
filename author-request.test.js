import test from 'node:test'
import assert from 'node:assert/strict'
import {redraft} from './template/plugin/deliberation.js'
import {actionLabel,suggestion,summary} from './template/plugin/impact.js'

const label='Retry at most twice, ten minutes apart.'
const item={key:'local/repro#11',type:'PR',id:11,actions:['Ask'],body:'Retry once.'}
const group={question:'When should a job retry?',items:[item],plans:[{label}]}
const ask=reply=>redraft(group,0,0,'Ask',{run:async()=>JSON.stringify({reply,reason:'We need a change.',next:'Compare receipt counts.'})})

test('the initial and reviewed PR requests introduce the new direction, not a compliance check',async()=>{
  for(const row of [suggestion(item,'Ask',label),await ask('Does this align with our retry policy?'),await ask('Could you confirm that the patch complies with our requirements?')]){
    assert.equal(row.action,'Ask')
    assert.match(row.reply,/twice, ten minutes apart/)
    assert.match(row.reply,/Could you update the patch/)
    assert.doesNotMatch(row.reply,/comply|align|our policy/)
  }
})
test('concrete change requests are kept and do not bypass the evidence guard',async()=>{
  const text='Thanks for the patch! Could you add a second retry and wait ten minutes between attempts?'
  assert.equal((await ask(text)).reply,text)
  await assert.rejects(ask('Could you change it? We already merged it.'),/unverified claims/)
  assert.doesNotMatch(suggestion({...item,type:'Issue',title:'Late job'},'Ask',label).reply,/update the patch/)
  const issueGroup={question:'When should a job retry?',items:[{...item,type:'Issue',id:10}],plans:[{label}]}
  await assert.rejects(redraft(issueGroup,0,0,'Ask',{run:async()=>JSON.stringify({reply:'Could you update the patch to retry twice?',reason:'Ask reporter.',next:'Check reply.'})}),/issue reporter/)
})

test('two retries are not two attempts; missing numeric constraints retain the proposed direction',async()=>{
  const policy='retry maximum 2 times with 10 minutes in between'
  for(const reply of ['Could you limit this to 2 attempts with a 10 minute gap?', 'Could you retry once?']){
    const row=await redraft({...group,plans:[{label:policy}]},0,0,'Ask',{run:async()=>JSON.stringify({reply,reason:'Review the interval.',next:'Test timeouts.'})})
    assert.match(row.reply,/retry at most 2 times with 10 minutes in between\?/)
  }
})

test('PR Ask is labeled Request changes and counted separately from Issue questions; Untouched is Separate',()=>{
  const pr={type:'PR',id:11}, issue={type:'Issue',id:10}, sep={type:'Issue',id:12}
  assert.equal(actionLabel('Ask',pr),'Request changes')
  assert.equal(actionLabel('Ask',issue),'Ask author')
  assert.equal(actionLabel('Untouched',sep),'Separate')
  assert.equal(actionLabel('Close',issue,false),'Close')
  assert.equal(actionLabel('Close',issue,true),'Close')
  assert.equal(summary([{action:'Ask'},{action:'Ask'},{action:'Untouched'}],[issue,pr,sep]),'1 change request · 1 question')
  assert.equal(summary([{action:'Ask'},{action:'Ask'},{action:'Untouched'}]),'2 questions')
})

test('Decline and Close replies reject follow-up questions and rewrite requests, accepting clean declarative statements',async()=>{
  const declineItem={key:'local/repro#1',type:'Issue',id:1,actions:['Decline','Close'],body:'Make button blue.'}
  const declineGroup={question:'Should New session follow the shared style?',items:[declineItem],plans:[{label:'Keep the shared button style'}]}
  await assert.rejects(
    redraft(declineGroup,0,0,'Decline',{run:async()=>JSON.stringify({reply:'Thanks for suggesting blue. What metric would prove we need a color change?',reason:'Out of policy.',next:'Check feedback.'})}),
    /follow-up question/
  )
  await assert.rejects(
    redraft(declineGroup,0,0,'Decline',{run:async()=>JSON.stringify({reply:'Thanks for the patch. Could you update it to remove the override.',reason:'Out of policy.',next:'Check feedback.'})}),
    /rewrite a declined patch/
  )
  const clean=await redraft(declineGroup,0,0,'Decline',{run:async()=>JSON.stringify({reply:'Thanks for suggesting blue. We are keeping the shared primary button style across the app instead of per-button colors.',reason:'Out of policy.',next:'Check contrast feedback.'})})
  assert.equal(clean.action,'Decline')
  assert.doesNotMatch(clean.reply,/\?/)
})
