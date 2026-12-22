// Create or reset the private PollyBot13/clawback-e2e-lab mirror repository and local golden copy.
// Usage:
//   node e2e-lab/setup-or-reset.mjs --create
//   node e2e-lab/setup-or-reset.mjs --reset
import {existsSync,mkdirSync,readFileSync,rmSync,writeFileSync} from 'node:fs'
import {dirname,join} from 'node:path'
import {execFileSync} from 'node:child_process'

const ROOT='/Volumes/PollyFast/OpenClawWork/projects/clawback'
const LAB_DIR=join(ROOT,'e2e-lab')
const FIXTURE_PATH=join(LAB_DIR,'fixture.json')
const WORKTREE_DIR=join(LAB_DIR,'worktree')
const GOLDEN_GIT=join(LAB_DIR,'golden.git')
const STATE_PATH=join(LAB_DIR,'state.json')
const REPO='PollyBot13/clawback-e2e-lab'
const REPO_URL=`https://github.com/${REPO}.git`
const CLAWBACK_REPO_STORE=join(ROOT,'.data/clawback/repos/pollybot13__clawback-e2e-lab')

const mode=process.argv.includes('--reset')?'reset':process.argv.includes('--create')?'create':''
if(!mode){
  console.error('Usage: node e2e-lab/setup-or-reset.mjs --create | --reset')
  process.exit(2)
}

const fixture=JSON.parse(readFileSync(FIXTURE_PATH,'utf8'))
const items=fixture.items

function run(cmd,args,opts={}){
  return execFileSync(cmd,args,{encoding:'utf8',stdio:['pipe','pipe','pipe'],...opts}).trim()
}

function ghApi(endpoint,{method='GET',body}={}){
  const args=['api',endpoint,'-X',method]
  if(body!==undefined)args.push('--input','-')
  const out=execFileSync('gh',args,{
    encoding:'utf8',
    input:body!==undefined?JSON.stringify(body):undefined,
    stdio:['pipe','pipe','pipe']
  }).trim()
  return out?JSON.parse(out):null
}

function sleep(ms){
  Atomics.wait(new Int32Array(new SharedArrayBuffer(4)),0,0,ms)
}

function writeTreeFile(root,rel,content){
  const full=join(root,rel)
  mkdirSync(dirname(full),{recursive:true})
  writeFileSync(full,content)
}

function labelColor(name){
  const s=name.toLowerCase()
  if(s.includes('security'))return 'b60205'
  if(s.includes('bug')||s.includes('regression'))return 'd73a4a'
  if(s.includes('enhancement'))return 'a2eeef'
  if(s.includes('p1'))return 'd93f0b'
  if(s.includes('p2'))return 'fbca04'
  if(s.includes('p3'))return '0e8a16'
  if(s.includes('clawsweeper'))return '5319e7'
  if(s.includes('channel'))return '1d76db'
  if(s.includes('docs'))return '0075ca'
  return 'c5def5'
}

function buildLocalGoldenRepo(){
  rmSync(WORKTREE_DIR,{recursive:true,force:true})
  rmSync(GOLDEN_GIT,{recursive:true,force:true})
  mkdirSync(WORKTREE_DIR,{recursive:true})

  const git=(...args)=>run('git',args,{cwd:WORKTREE_DIR})
  git('init','-b','main')
  git('config','user.name','PollyBot13')
  git('config','user.email','pollybot13@users.noreply.github.com')

  // Commit 1: base-old (before #10 was fixed on main; PR #16 branches here so it is legitimately behind main)
  writeTreeFile(WORKTREE_DIR,'README.md',[
    '# clawback-e2e-lab',
    '',
    'Private, sanitized E2E test repository mirroring a curated 20-thread slice of OpenClaw issues and PRs.',
    'Used for live browser + OpenClaw + GitHub end-to-end validation of Clawback.',
    '',
    'Run tests: `npm test` (`node --test`).',
    ''
  ].join('\n'))
  writeTreeFile(WORKTREE_DIR,'package.json',JSON.stringify({
    name:'clawback-e2e-lab',
    version:'1.0.0',
    private:true,
    type:'module',
    scripts:{test:'node --test'}
  },null,2)+'\n')
  writeTreeFile(WORKTREE_DIR,'src/telegram/topics.mjs',[
    '// Telegram forum topic helpers (base main)',
    'export function listTopics(){ return [] }',
    'export function createTopic(name){ return { ok: true, name } }',
    ''
  ].join('\n'))
  writeTreeFile(WORKTREE_DIR,'src/models/catalog.mjs',[
    '// Provider catalog discovery (base main: direct fetch, no proxy support yet)',
    'export function resolveCatalogEndpoint(baseUrl){',
    "  return { url: String(baseUrl || '').replace(/\\/+$/, '') + '/models', proxy: null }",
    '}',
    ''
  ].join('\n'))
  writeTreeFile(WORKTREE_DIR,'src/secrets/redact.mjs',[
    '// Legacy prefix-only redaction (before #10 fix)',
    'export function redactResolvedValues(text, secretEntries = []){',
    "  let out = String(text || '')",
    '  for(const entry of secretEntries){',
    "    if(typeof entry === 'object' && /^(API_KEY|SECRET)/.test(entry.key || '')){",
    "      out = out.split(entry.value).join('[REDACTED]')",
    '    }',
    '  }',
    '  return out',
    '}',
    ''
  ].join('\n'))
  writeTreeFile(WORKTREE_DIR,'test/base.test.mjs',[
    "import test from 'node:test'",
    "import assert from 'node:assert/strict'",
    "import { createTopic } from '../src/telegram/topics.mjs'",
    "import { resolveCatalogEndpoint } from '../src/models/catalog.mjs'",
    "test('base telegram createTopic works', () => { assert.deepEqual(createTopic('Ops'), { ok: true, name: 'Ops' }) })",
    "test('base catalog resolves /models', () => { assert.equal(resolveCatalogEndpoint('https://openrouter.ai/api/v1/').url, 'https://openrouter.ai/api/v1/models') })",
    ''
  ].join('\n'))
  git('add','.')
  git('commit','-m','chore: initial e2e lab baseline')
  git('tag','base-old')

  // Commit 2 on main: fixes Issue #10 (CUSTOM_* exact-value redaction) with passing test!
  writeTreeFile(WORKTREE_DIR,'src/secrets/redact.mjs',[
    '// Exact-value secret redaction regardless of env var key prefix (fixes #10)',
    'export function redactResolvedValues(text, secretValues = []){',
    "  let out = String(text || '')",
    '  for(const item of secretValues){',
    "    const val = typeof item === 'string' ? item : item?.value",
    "    if(typeof val === 'string' && val.length >= 4){",
    "      out = out.split(val).join('[REDACTED]')",
    '    }',
    '  }',
    '  return out',
    '}',
    ''
  ].join('\n'))
  writeTreeFile(WORKTREE_DIR,'test/secrets-redact.test.mjs',[
    "import test from 'node:test'",
    "import assert from 'node:assert/strict'",
    "import { redactResolvedValues } from '../src/secrets/redact.mjs'",
    "test('redacts exact-value secrets even when env var starts with CUSTOM_', () => {",
    "  const line = 'Loaded CUSTOM_API_TOKEN=tok_custom_987654 for worker'",
    "  const redacted = redactResolvedValues(line, [{ key: 'CUSTOM_API_TOKEN', value: 'tok_custom_987654' }])",
    "  assert.equal(redacted, 'Loaded CUSTOM_API_TOKEN=[REDACTED] for worker')",
    '})',
    "test('redacts plain string secret values regardless of token prefix', () => {",
    "  assert.equal(redactResolvedValues('hex=deadbeefcafebabe', ['deadbeefcafebabe']), 'hex=[REDACTED]')",
    '})',
    ''
  ].join('\n'))
  git('add','.')
  git('commit','-m','fix(secrets): redact exact resolved secret values regardless of env var prefix')
  git('tag','golden-main')
  const goldenMainSha=git('rev-parse','HEAD')

  // Verify tests pass on main!
  run('node',['--test'],{cwd:WORKTREE_DIR})

  // Create the 8 PR branches
  const prBranches=[]
  for(const item of items.filter(x=>x.type==='PR')){
    const baseRef=item.behindMain?'base-old':'golden-main'
    git('checkout','-B',item.branch,baseRef)
    for(const [rel,content] of Object.entries(item.patch.files)){
      writeTreeFile(WORKTREE_DIR,rel,content)
    }
    git('add','.')
    git('commit','-m',item.title)
    prBranches.push(item.branch)
  }

  // Leave local worktree cleanly on main so Verify against main always inspects main!
  git('checkout','main')

  // Mirror full repo (all branches & tags) to bare golden copy for repeatable resets
  run('git',['clone','--mirror',WORKTREE_DIR,GOLDEN_GIT])
  return {goldenMainSha,prBranches}
}

function ensureLabels(){
  const labelSet=new Set(['bug','enhancement','security','docs','P1','P2','P3'])
  for(const item of items){
    for(const l of item.labels||[])labelSet.add(l)
  }
  for(const name of labelSet){
    try{
      run('gh',['label','create',name,'--repo',REPO,'--color',labelColor(name),'--force'])
    }catch(err){
      console.warn(`Label warning (${name}):`,err.message)
    }
  }
}

function doCreate(){
  let exists=false
  try{
    run('gh',['repo','view',REPO,'--json','nameWithOwner'])
    exists=true
  }catch{}
  if(exists){
    console.error(`Repository ${REPO} already exists! Run with --reset instead.`)
    process.exit(1)
  }

  console.log('1/5 Building local golden git repo & verifying tests on main...')
  const {goldenMainSha,prBranches}=buildLocalGoldenRepo()
  console.log(`    golden-main=${goldenMainSha.slice(0,10)}, ${prBranches.length} PR branches ready, node --test passed.`)

  console.log(`2/5 Creating private GitHub repo ${REPO}...`)
  run('gh',[
    'repo','create',REPO,'--private',
    '--description','Private sanitized E2E testbed mirroring curated OpenClaw issues and PRs for Clawback workflow validation'
  ])

  console.log('3/5 Pushing main and PR branches...')
  const git=(...args)=>run('git',args,{cwd:WORKTREE_DIR})
  git('remote','add','origin',REPO_URL)
  git('push','-u','origin','main',...prBranches)

  console.log('4/5 Creating labels...')
  ensureLabels()

  console.log('5/5 Opening 12 issues (#1..#12) and 8 PRs (#13..#20)...')
  const slotToNumber={}
  for(const item of items){
    if(item.type==='Issue'){
      const created=ghApi(`repos/${REPO}/issues`,{
        method:'POST',
        body:{title:item.title,body:item.body,labels:item.labels||[]}
      })
      slotToNumber[item.slot]=created.number
      console.log(`    Issue slot #${item.slot} -> GitHub #${created.number} (${item.cluster}/${item.role})`)
    }else{
      const created=ghApi(`repos/${REPO}/pulls`,{
        method:'POST',
        body:{title:item.title,body:item.body,head:item.branch,base:'main'}
      })
      if((item.labels||[]).length){
        ghApi(`repos/${REPO}/issues/${created.number}`,{
          method:'PATCH',
          body:{labels:item.labels}
        })
      }
      slotToNumber[item.slot]=created.number
      console.log(`    PR    slot #${item.slot} -> GitHub #${created.number} [${item.branch}${item.behindMain?' · behind main':''}]`)
    }
    sleep(350)
  }

  const mismatch=Object.entries(slotToNumber).filter(([s,n])=>Number(s)!==Number(n))
  const state={
    repo:REPO,
    createdAt:new Date().toISOString(),
    goldenMainSha,
    branches:['main',...prBranches],
    slotToNumber,
    exactSlotMatch:mismatch.length===0
  }
  writeFileSync(STATE_PATH,JSON.stringify(state,null,2)+'\n')
  console.log(`Done! Saved ${STATE_PATH}. Exact #1..#20 match: ${state.exactSlotMatch}`)
  if(mismatch.length)console.warn('Slot mismatches:',mismatch)
}

function doReset(){
  if(!existsSync(GOLDEN_GIT)){
    console.error(`Missing ${GOLDEN_GIT}. Run --create first.`)
    process.exit(1)
  }
  const prBranches=items.filter(x=>x.type==='PR').map(x=>x.branch)
  const goldenBranches=new Set(['main',...prBranches])

  console.log('1/4 Force-pushing golden main & PR branches from e2e-lab/golden.git...')
  run('git',['push','--force',REPO_URL,'refs/heads/main:refs/heads/main',...prBranches.map(b=>`refs/heads/${b}:refs/heads/${b}`)],{cwd:GOLDEN_GIT})

  // Refresh local worktree to clean golden-main
  if(existsSync(WORKTREE_DIR)){
    run('git',['fetch','--all','--prune'],{cwd:WORKTREE_DIR})
    run('git',['checkout','main'],{cwd:WORKTREE_DIR})
    run('git',['reset','--hard','golden-main'],{cwd:WORKTREE_DIR})
    run('git',['clean','-fd'],{cwd:WORKTREE_DIR})
  }

  console.log('2/4 Pruning any non-golden remote branches...')
  const remoteBranches=ghApi(`repos/${REPO}/branches?per_page=100`)||[]
  for(const br of remoteBranches){
    if(!goldenBranches.has(br.name)){
      try{
        ghApi(`repos/${REPO}/git/refs/heads/${encodeURIComponent(br.name)}`,{method:'DELETE'})
        console.log(`    Deleted extra branch ${br.name}`)
      }catch(err){
        console.warn(`    Could not delete branch ${br.name}:`,err.message)
      }
    }
  }

  console.log('3/4 Restoring #1..#20 state, wiping test comments, closing extra issues/PRs...')
  const allThreads=ghApi(`repos/${REPO}/issues?state=all&per_page=100`)||[]
  const byNum=new Map(allThreads.map(x=>[x.number,x]))
  const bySlot=new Map(items.map(x=>[x.slot,x]))

  for(const th of allThreads){
    if(th.number>20){
      if(th.state==='open'){
        ghApi(`repos/${REPO}/issues/${th.number}`,{method:'PATCH',body:{state:'closed',state_reason:'not_planned'}})
        console.log(`    Closed extra thread #${th.number}`)
      }
      continue
    }
    const item=bySlot.get(th.number)
    if(!item)continue

    // Delete test comments
    const comments=ghApi(`repos/${REPO}/issues/${th.number}/comments?per_page=100`)||[]
    for(const c of comments){
      ghApi(`repos/${REPO}/issues/comments/${c.id}`,{method:'DELETE'})
    }
    if(comments.length)console.log(`    Deleted ${comments.length} comment(s) on #${th.number}`)

    // Restore title, body, labels, and open state
    if(th.pull_request){
      const pr=ghApi(`repos/${REPO}/pulls/${th.number}`)
      if(pr.merged){
        console.warn(`    WARNING: PR #${th.number} was merged on GitHub and cannot be reopened. Opening replacement from ${item.branch}...`)
        const created=ghApi(`repos/${REPO}/pulls`,{
          method:'POST',
          body:{title:item.title,body:item.body,head:item.branch,base:'main'}
        })
        if((item.labels||[]).length){
          ghApi(`repos/${REPO}/issues/${created.number}`,{method:'PATCH',body:{labels:item.labels}})
        }
        console.log(`    Recreated merged PR #${th.number} as #${created.number}`)
      }else{
        try{
          ghApi(`repos/${REPO}/issues/${th.number}`,{
            method:'PATCH',
            body:{title:item.title,body:item.body,labels:item.labels||[],state:'open'}
          })
        }catch(err){
          if(!/422|Validation Failed/i.test(String(err?.message||'')))throw err
          console.warn(`    WARNING: PR #${th.number} could not be reopened after force-push (HTTP 422). Recreating from ${item.branch}...`)
          const created=ghApi(`repos/${REPO}/pulls`,{
            method:'POST',
            body:{title:item.title,body:item.body,head:item.branch,base:'main'}
          })
          if((item.labels||[]).length){
            ghApi(`repos/${REPO}/issues/${created.number}`,{method:'PATCH',body:{labels:item.labels}})
          }
          console.log(`    Recreated PR #${th.number} as #${created.number}`)
        }
      }
    }else{
      ghApi(`repos/${REPO}/issues/${th.number}`,{
        method:'PATCH',
        body:{title:item.title,body:item.body,labels:item.labels||[],state:'open'}
      })
    }
  }

  console.log('4/4 Clearing ONLY Clawback isolated repo store for PollyBot13/clawback-e2e-lab...')
  if(existsSync(CLAWBACK_REPO_STORE)){
    rmSync(CLAWBACK_REPO_STORE,{recursive:true,force:true})
    console.log(`    Removed ${CLAWBACK_REPO_STORE}`)
  }else{
    console.log('    Isolated Clawback repo store already clean.')
  }
  console.log('Reset complete! (openclaw/openclaw & PollyBot13/clawback-sandbox were untouched.)')
}

if(mode==='create')doCreate()
else doReset()
