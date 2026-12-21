// Handwritten scenarios for the isolated practice register. No GitHub IDs or model claims.
import {fingerprint} from './deliberation.js'
import {allowed} from './choices.js'
import {suggestion} from './impact.js'

const repo='sandbox/workshop'
const scenarios=[
  {
    topic:'Exports',
    question:'Which format should invoice downloads use by default?',
    context:'A bookkeeper opens invoices in a spreadsheet. An integration reads them as structured data. Neither has measured how often the other workflow is used.',
    revisit:'Try an invoice with ID 0012 and a decimal amount in both workflows. Does either lose information without a manual import step?',
    options:[
      ['Default to CSV, offer JSON','Keep downloads easy to open in a spreadsheet. Make JSON an explicit choice for integrations.','Spreadsheet imports may change identifiers unless columns are typed.'],
      ['Default to JSON, offer CSV','Make the structure predictable for integrations. Keep a separate download for people using spreadsheets.','Bookkeepers need to find another control to get the file they expect.']
    ],
    threads:[
      [11,'Issue','Open invoices directly in a spreadsheet','I need to check invoice rows without running a converter.',
        ['Keep','The download needs to work without conversion.','Thanks for flagging this. We are keeping this open while we verify the CSV export — could you check invoice identifiers in your usual spreadsheet?','Check the import on a clean spreadsheet.'],
        ['Ask','A separate CSV option needs to be easy to find.','Thanks for sharing your workflow. Before we settle the default, would a dedicated CSV button beside the default download work for your monthly checks?','Test whether a first-time user can find CSV.']],
      [12,'Issue','Preserve leading zeroes in invoice IDs','Our importer treats 0012 and 12 as different identifiers.',
        ['Ask','A CSV reader may infer a number.','Thanks for reporting this. Before we finalize the default, which importer turns 0012 into 12, and can it choose the JSON endpoint explicitly?','Check identifiers on a round trip through the named importer.'],
        ['Keep','JSON can carry IDs as strings, but the schema must specify that.','Thanks for the report. We are keeping this open to verify leading zeroes — can you check that the importer accepts an ID encoded as the string “0012”?','Check both the schema and the importer.']],
      [13,'PR','Switch the download button to JSON','This patch changes the default download and removes the CSV button.',
        ['Decline','Removing CSV would interrupt spreadsheet use.','Thanks for the JSON implementation. We are keeping CSV as the default download so spreadsheet workflows keep working, and offering JSON as a separate option instead of replacing CSV.','Look for a separate JSON option if reopened.'],
        ['Review','The new default fits, but users still need CSV.','Could a reviewer check the new default and compare the CSV path before and after this change?','Check that both formats remain reachable.']]
    ]
  },
  {
    topic:'Scheduled jobs',
    question:'Should a timed-out job retry automatically?',
    context:'A timeout can mean a job never started, or that its acknowledgment was lost. Retrying may deliver a second invoice.',
    revisit:'Drop the acknowledgment after delivery and restart the worker. Compare the number of receipts for the same job ID.',
    options:[
      ['Pause and ask the operator','Avoid repeating a payment or notification when the first outcome is unknown.','A job may wait overnight for someone to check it.'],
      ['Retry once with a stable job ID','Recover unattended jobs when the destination can recognize a repeat request.','This requires durable IDs and a destination that rejects duplicates.']
    ],
    threads:[
      [21,'Issue','Overnight reports stop after a timeout','Our team misses the morning report if nobody is awake to retry it.',
        ['Ask','A safe retry depends on knowing whether delivery happened.','Thanks for reporting the missed reports. Before deciding on automatic retries, do you have a delivery receipt we could show the operator?','Find out which destinations return receipts.'],
        ['Keep','A retry could restore unattended reports.','Thanks for raising this. We are keeping this open while checking deduplication — which destination receives the reports, and does it deduplicate by job ID?','Test one dropped acknowledgment overnight.']],
      [22,'PR','Retry each timed-out job once','This patch resends the job using a newly generated ID.',
        ['Decline','A fresh ID can represent a second delivery.','Thanks for tackling timeouts. Because resending with a fresh ID risks duplicate deliveries when an acknowledgment is lost, we are pausing and asking the operator instead of auto-retrying.','Check the operator flow after a lost response.'],
        ['Review','The patch needs to preserve the original ID.','Could you compare receipt counts with fresh versus stable IDs after a restart?','Look for a single delivery across both attempts.']],
      [23,'Issue','Keyboard focus disappears on Retry','Tab skips the retry control after a timeout.',null,null,'Accessibility']
    ]
  }
]

const practiceMeta={
  11:{labels:['exports','spreadsheets']},
  12:{labels:['exports','bug']},
  13:{labels:['exports','size: S'],changedFiles:3,additions:48,deletions:19,branch:'main'},
  21:{labels:['jobs','reliability']},
  22:{labels:['jobs','size: XS'],changedFiles:2,additions:27,deletions:6,branch:'main'},
  23:{labels:['accessibility']}
}

export function practiceRows(){
  return scenarios.flatMap(s=>s.threads.map(([id,type,title,body])=>({
    packet:{key:repo+'#'+id,repo,id,type,title,body,comments:[],labels:[],...(practiceMeta[id]||{})},version:1,prior:[]
  })))
}

export function practiceGroups(indexed){
  return scenarios.map(({topic,question,context,revisit,threads,options})=>{
    const items=threads.map(([id,,,,,,exclusion])=>{
      const {packet,version}=indexed.get(repo+'#'+id)
      const meta=practiceMeta[id]||{}
      const enriched={
        ...packet,
        labels:packet.labels?.length?packet.labels:(meta.labels||[]),
        changedFiles:Number.isFinite(packet.changedFiles)?packet.changedFiles:meta.changedFiles,
        additions:Number.isFinite(packet.additions)?packet.additions:meta.additions,
        deletions:Number.isFinite(packet.deletions)?packet.deletions:meta.deletions,
        branch:packet.branch||meta.branch
      }
      const actions=allowed({mode:'simulation'},{type:enriched.type,protected:!!exclusion})
      if(!exclusion)actions.push('Decline')
      return {...enriched,version,actions,exclusion,why:enriched.body}
    })
    const plans=options.map(([label,reason,cost],index)=>({
      label,reason,cost,rows:items.map((item,i)=>{
        if(item.exclusion)return suggestion(item,'Untouched')
        const [action,reason,reply,next]=threads[i][4+index]
        return {key:item.key,action,reason,reply,next}
      })
    }))
    return {repo,question,items,plans,example:true,practice:{topic,context,revisit},
      id:fingerprint(items.map(i=>[i.key,i.version])),family:fingerprint([repo,question]),gaps:[],
      reason:plans[0].reason,answer:plans[0].label}
  })
}
