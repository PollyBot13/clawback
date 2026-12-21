// Build e2e-lab/fixture.json from p4318's cached real openclaw/openclaw threads.
// Sanitizes all @mentions and unmapped #refs so zero upstream contributors are ever pinged,
// while remapping intra-slice #refs to mirror thread slots so GitHub timeline cross-refs work natively.
import {mkdirSync,writeFileSync} from 'node:fs'
import {DatabaseSync} from 'node:sqlite'
import {dirname,join} from 'node:path'

const ROOT='/Volumes/PollyFast/OpenClawWork/projects/clawback'
const DB_PATH=join(ROOT,'.data/clawback/queue.sqlite')
const OUT_PATH=join(ROOT,'e2e-lab/fixture.json')

const db=new DatabaseSync(DB_PATH,{open:true,readOnly:true})
const rows=new Map()
for(const r of db.prepare('SELECT key, data FROM cases').all()){
  rows.set(r.key,JSON.parse(r.data))
}
db.close()

// Ordered list: issues first (mirror #1..#12), then PRs (mirror #13..#19) so GitHub's sequential
// numbering matches predictable IDs and PR bodies can reference their exact mirror issue numbers!
const PLAN=[
  // Cluster A: Telegram forum topics (issues)
  {slot:1,upstream:11414,cluster:'telegram',role:'seed'},
  {slot:2,upstream:217076,cluster:'telegram',role:'sibling',refs:[1]},
  // Cluster B: Dynamic model discovery (issues)
  {slot:3,upstream:10687,cluster:'models',role:'seed'},
  {slot:4,upstream:94554,cluster:'models',role:'sibling',refs:[3]},
  {slot:5,upstream:161527,cluster:'models',role:'bug',refs:[3]},
  {slot:6,upstream:150733,cluster:'models',role:'security-exception',refs:[3]},
  // Cluster C: Gemini safety settings (issue)
  {slot:7,upstream:12008,cluster:'gemini',role:'seed'},
  // Cluster D: Masked Secrets (issues)
  {slot:8,upstream:10659,cluster:'secrets',role:'seed'},
  {slot:9,upstream:158780,cluster:'secrets',role:'bug',refs:[8]},
  // Standalone edge cases (issues)
  {slot:10,synthetic:'fixed-on-main',cluster:'standalone',role:'already-fixed'},
  {slot:11,synthetic:'duplicate-telegram',cluster:'telegram',role:'duplicate',refs:[1]},
  {slot:12,synthetic:'broad-split-scope',cluster:'standalone',role:'split-scope'},
  // Cluster A: Telegram forum topics (PRs)
  {slot:13,upstream:178332,cluster:'telegram',role:'pr-partial',refs:[1],branch:'pr/telegram-topic-delete'},
  {slot:14,upstream:226017,cluster:'telegram',role:'pr-overlap',refs:[1],branch:'pr/telegram-preserve-names'},
  {slot:15,upstream:226147,cluster:'telegram',role:'pr-overlap',refs:[1,2],branch:'pr/telegram-close-reopen'},
  {slot:16,upstream:226830,cluster:'telegram',role:'pr-security',refs:[1,13],branch:'pr/telegram-admin-delete-confirm',behindMain:true},
  // Cluster B: Dynamic model discovery (PRs)
  {slot:17,upstream:215048,cluster:'models',role:'pr-proxy',refs:[3,5],branch:'pr/model-discovery-proxy'},
  {slot:18,upstream:206998,cluster:'models',role:'pr-offtopic',refs:[3],branch:'pr/telegram-gate-reasoning'},
  // Cluster C: Gemini safety settings (PR)
  {slot:19,upstream:210604,cluster:'gemini',role:'pr-partial',refs:[7],branch:'pr/gemini-compatible-model-check'},
  // Cluster D: Masked Secrets (PR)
  {slot:20,upstream:178361,cluster:'secrets',role:'pr-candidate',refs:[8,9],branch:'pr/secrets-exact-value-redaction'},
]

const upstreamToSlot=new Map(PLAN.filter(x=>x.upstream).map(x=>[x.upstream,x.slot]))

function sanitize(text){
  if(!text)return ''
  return String(text)
    // Escape @mentions so zero upstream GitHub users get notified!
    .replace(/(^|[^`\w])@([a-zA-Z0-9](?:[a-zA-Z0-9-]{0,38}))/g,'$1`@$2`')
    // Redact any internal team.openclaw.ai URLs
    .replace(/https?:\/\/team\.openclaw\.ai\/[^\s)]+/gi,'`[internal-session-link-redacted]`')
    // Rewrite upstream GitHub issue/PR URLs (with optional #issuecomment anchor)
    .replace(/https?:\/\/github\.com\/openclaw\/openclaw\/(?:issues|pull)\/(\d+)(?:#[a-z0-9_-]+)?/gi,(_,n)=>{
      const slot=upstreamToSlot.get(Number(n))
      return slot?'#'+slot:'`upstream #'+n+'`'
    })
    // Rewrite bare #12345 references (skip already-escaped `upstream #...`)
    .replace(/(^|[^`\w])#(\d{3,7})\b/g,(m,pre,n,off,str)=>{
      if(str.slice(Math.max(0,off-12),off+pre.length).includes('upstream '))return m
      const slot=upstreamToSlot.get(Number(n))
      return slot?pre+'#'+slot:pre+'`upstream #'+n+'`'
    })
    .slice(0,3200)
}

const SYNTHETIC={
  'fixed-on-main':{
    type:'Issue',
    title:'[Bug]: secrets redaction misses exact-value env vars when key starts with CUSTOM_',
    labels:['bug','P2'],
    body:[
      '### Summary',
      'When an environment secret has a custom name like `CUSTOM_API_TOKEN`, `redactResolvedValues()` previously only redacted keys matching `API_KEY` or `SECRET` prefixes instead of matching registered secret values.',
      '',
      '### Expected behavior',
      '`redactResolvedValues()` should redact any registered exact secret value regardless of the environment variable name prefix.',
      '',
      '### Verification hint',
      'Run `node --test test/secrets-redact.test.mjs` on `main` to check if this bug still reproduces.'
    ].join('\n')
  },
  'duplicate-telegram':{
    type:'Issue',
    title:'[Feature]: Allow deleting and closing Telegram forum topics from message actions',
    labels:['enhancement','P2'],
    body:[
      '### Summary',
      'We need message tool actions to create, close, reopen, and delete Telegram forum topics directly from OpenClaw agent runs.',
      '',
      'Looks closely related to #1 — filing here in case topic deletion needs separate tracking.'
    ].join('\n')
  },
  'broad-split-scope':{
    type:'Issue',
    title:'[Feature]: Unified provider catalog refresh, CLI search filters, and Control UI model grouping',
    labels:['enhancement','P2'],
    body:[
      '### Summary',
      '1. Refresh OpenRouter/provider model catalogs dynamically at runtime without restarting the gateway.',
      '2. Add `--provider` and `--local` filter flags to `openclaw models list` CLI.',
      '3. Redesign the Control UI model table with multi-column sorting and latency badges.',
      '',
      'Note: Part (1) overlaps #3, while parts (2) and (3) are independent CLI/UI scope that can be split into a focused follow-up issue.'
    ].join('\n')
  }
}

const PR_PATCHES={
  'pr/telegram-topic-delete':{
    files:{
      'src/telegram/topics.mjs':`// Telegram forum topic lifecycle helpers (partial: delete only)\nexport function listTopics(){ return [] }\nexport function createTopic(name){ return { ok: true, name } }\nexport function deleteTopic(topicId){ if(!topicId) throw new Error('topicId required'); return { ok: true, deleted: topicId } }\n`,
      'test/telegram-delete.test.mjs':`import test from 'node:test'\nimport assert from 'node:assert/strict'\nimport { deleteTopic } from '../src/telegram/topics.mjs'\ntest('deleteTopic deletes topic by id', () => { assert.deepEqual(deleteTopic(42), { ok: true, deleted: 42 }) })\n`
    }
  },
  'pr/telegram-preserve-names':{
    files:{
      'src/telegram/topics.mjs':`// Telegram forum topic helpers (adds topic name preservation)\nexport function listTopics(){ return [] }\nexport function createTopic(name){ return { ok: true, name: String(name || '').trim() } }\nexport function routeTopicReply(topicId, name){ return { topicId, preservedName: name || null } }\n`,
      'test/telegram-names.test.mjs':`import test from 'node:test'\nimport assert from 'node:assert/strict'\nimport { routeTopicReply } from '../src/telegram/topics.mjs'\ntest('routeTopicReply preserves topic name', () => { assert.equal(routeTopicReply(7, 'Ops').preservedName, 'Ops') })\n`
    }
  },
  'pr/telegram-close-reopen':{
    files:{
      'src/telegram/topics.mjs':`// Telegram forum topic helpers (adds close/reopen + General visibility)\nexport function listTopics(){ return [] }\nexport function createTopic(name){ return { ok: true, name } }\nexport function closeTopic(topicId){ return { ok: true, topicId, closed: true } }\nexport function reopenTopic(topicId){ return { ok: true, topicId, closed: false } }\nexport function setGeneralVisibility(visible){ return { ok: true, visible: Boolean(visible) } }\n`,
      'test/telegram-close-reopen.test.mjs':`import test from 'node:test'\nimport assert from 'node:assert/strict'\nimport { closeTopic, reopenTopic } from '../src/telegram/topics.mjs'\ntest('close and reopen topic', () => { assert.equal(closeTopic(9).closed, true); assert.equal(reopenTopic(9).closed, false) })\n`
    }
  },
  'pr/telegram-admin-delete-confirm':{
    files:{
      'src/telegram/topics.mjs':`// Security-hardened permanent topic deletion requiring exact admin confirmation token\nexport function listTopics(){ return [] }\nexport function createTopic(name){ return { ok: true, name } }\nexport function deleteTopicConfirmed(topicId, confirmToken){\n  if(confirmToken !== 'DELETE:' + topicId) throw new Error('Exact administrator confirmation required')\n  return { ok: true, deleted: topicId, confirmed: true }\n}\n`,
      'test/telegram-admin-delete.test.mjs':`import test from 'node:test'\nimport assert from 'node:assert/strict'\nimport { deleteTopicConfirmed } from '../src/telegram/topics.mjs'\ntest('rejects delete without exact confirmation', () => { assert.throws(() => deleteTopicConfirmed(5, 'yes')) })\n`
    }
  },
  'pr/model-discovery-proxy':{
    files:{
      'src/models/catalog.mjs':`// Provider catalog discovery with proxy routing\nexport function resolveCatalogEndpoint(baseUrl, proxyUrl){\n  return { url: baseUrl.replace(/\\/+$/, '') + '/models', proxy: proxyUrl || null }\n}\n`,
      'test/models-proxy.test.mjs':`import test from 'node:test'\nimport assert from 'node:assert/strict'\nimport { resolveCatalogEndpoint } from '../src/models/catalog.mjs'\ntest('routes discovery through configured proxy', () => { assert.equal(resolveCatalogEndpoint('https://openrouter.ai/api/v1', 'http://proxy:8080').proxy, 'http://proxy:8080') })\n`
    }
  },
  'pr/telegram-gate-reasoning':{
    files:{
      'src/telegram/reasoning-gate.mjs':`// Gate reasoning-in-content blocks for Telegram outbound replies\nexport function stripReasoningBlocks(text){ return String(text || '').replace(/<think>[\\s\\S]*?<\\/think>/g, '').trim() }\n`,
      'test/telegram-reasoning.test.mjs':`import test from 'node:test'\nimport assert from 'node:assert/strict'\nimport { stripReasoningBlocks } from '../src/telegram/reasoning-gate.mjs'\ntest('strips think blocks', () => { assert.equal(stripReasoningBlocks('<think>abc</think>Hello'), 'Hello') })\n`
    }
  },
  'pr/gemini-compatible-model-check':{
    files:{
      'src/models/gemini-probe.mjs':`// Probe Gemini credentials with a compatible model id\nexport function pickProbeModel(provider){ return provider === 'google' ? 'gemini-2.5-flash' : 'default' }\n`,
      'test/gemini-probe.test.mjs':`import test from 'node:test'\nimport assert from 'node:assert/strict'\nimport { pickProbeModel } from '../src/models/gemini-probe.mjs'\ntest('picks gemini-2.5-flash for google', () => { assert.equal(pickProbeModel('google'), 'gemini-2.5-flash') })\n`
    }
  },
  'pr/secrets-exact-value-redaction':{
    files:{
      'src/secrets/redact.mjs':`// Exact-value secret redaction regardless of key prefix\nexport function redactResolvedValues(text, secretValues = []){\n  let out = String(text || '')\n  for(const val of secretValues){\n    if(typeof val === 'string' && val.length >= 4) out = out.split(val).join('[REDACTED]')\n  }\n  return out\n}\nexport function formatSecretMetadata(entry){ return { key: entry.key, kind: entry.kind, masked: true } }\n`,
      'test/secrets-exact.test.mjs':`import test from 'node:test'\nimport assert from 'node:assert/strict'\nimport { formatSecretMetadata, redactResolvedValues } from '../src/secrets/redact.mjs'\ntest('redacts exact values and returns metadata only', () => {\n  assert.equal(redactResolvedValues('token=sk-live-9999', ['sk-live-9999']), 'token=[REDACTED]')\n  assert.equal(formatSecretMetadata({ key: 'CUSTOM_TOKEN', kind: 'env' }).masked, true)\n})\n`
    }
  }
}

const items=[]
for(const entry of PLAN){
  if(entry.synthetic){
    const s=SYNTHETIC[entry.synthetic]
    items.push({
      slot:entry.slot,
      type:s.type,
      cluster:entry.cluster,
      role:entry.role,
      title:s.title,
      labels:s.labels,
      body:s.body,
      refs:entry.refs||[]
    })
    continue
  }
  const row=rows.get('openclaw/openclaw#'+entry.upstream)
  if(!row)throw Error('Missing cached upstream thread #'+entry.upstream)
  const p=row.packet
  const refLine=entry.refs?.length?'\n\n---\nRelated mirror thread(s): '+entry.refs.map(s=>'#'+s).join(', '):''
  const rawBody=sanitize(p.body||'')
  const labels=(p.labels||[]).filter(l=>!l.startsWith('rating:')&&!l.startsWith('status:')&&!l.startsWith('size:')).slice(0,5)
  items.push({
    slot:entry.slot,
    upstream:entry.upstream,
    type:p.type,
    cluster:entry.cluster,
    role:entry.role,
    title:p.title,
    labels,
    body:'Mirrored from `openclaw/openclaw#'+entry.upstream+'` (sanitized E2E lab fixture).\n\n'+rawBody+refLine,
    refs:entry.refs||[],
    ...(entry.branch?{branch:entry.branch,behindMain:Boolean(entry.behindMain),patch:PR_PATCHES[entry.branch]}:{})
  })
}

// Verify zero unescaped @mentions exist anywhere!
const jsonText=JSON.stringify(items)
const rawMentions=[...jsonText.matchAll(/(?:^|[^`\w])@[a-zA-Z0-9][a-zA-Z0-9-]{1,38}/g)].map(m=>m[0])
if(rawMentions.length){
  throw Error('Unescaped @mentions detected: '+rawMentions.slice(0,10).join(', '))
}

mkdirSync(dirname(OUT_PATH),{recursive:true})
writeFileSync(OUT_PATH,JSON.stringify({generatedAt:new Date().toISOString(),count:items.length,items},null,2))
console.log('Wrote',OUT_PATH,'with',items.length,'sanitized threads (12 issues, 8 PRs). Zero unescaped @mentions.')
