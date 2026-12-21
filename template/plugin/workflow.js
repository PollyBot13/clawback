// Shared by the desk, agent and dashboard. Navigation is never a disposition.
export const closeReasons = {
  'Not planned': 'Which project boundary rules this out? What would change the decision?',
  'Fixed on main': 'Which behavior did you verify on the default branch? How did you test it?',
  'Superseded by': 'Which PR or issue supersedes this thread? Confirm useful context or author credit is preserved.',
  'Duplicate': 'Which exact need is covered by the canonical issue or PR? Note any exceptions.',
  'Solved differently': 'How does the alternative meet the original need? What did you check?',
  'No longer applicable': 'What changed since the report? Why is the original scenario no longer relevant?',
  'Other': 'What is your reason for proposing closure?'
}
export const CANONICAL_CLOSE_REASONS = [
  'Not planned',
  'Fixed on main',
  'Superseded by',
  'Duplicate',
  'Solved differently',
  'No longer applicable'
]
export function closeReasonNeedsRef(category) {
  return ['Superseded by', 'Duplicate', 'Fixed on main', 'Solved differently'].includes(category)
}
export function closeReasonToGithubState(category) {
  return ['Fixed on main', 'Solved differently', 'completed'].includes(category) ? 'completed' : 'not_planned'
}
export function normalizeCloseRef(raw) {
  const s = typeof raw === 'string' ? raw.trim() : ''
  if (!s) return ''
  const num = s.match(/^#?(\d{1,8})$/)
  if (num) return '#' + num[1]
  return s.slice(0, 200)
}
export function formatCloseReason(category, ref = '') {
  const cat = Object.hasOwn(closeReasons, category) ? category : 'Not planned'
  const cleanRef = normalizeCloseRef(ref)
  if (cat === 'Duplicate') return cleanRef ? 'Duplicate of ' + cleanRef : 'Duplicate'
  if (cat === 'Superseded by') return cleanRef ? 'Superseded by ' + cleanRef : 'Superseded'
  if (cat === 'Fixed on main') return cleanRef ? 'Fixed on main (' + cleanRef + ')' : 'Fixed on main'
  if (cat === 'Solved differently') return cleanRef ? 'Solved differently (' + cleanRef + ')' : 'Solved differently'
  return cat
}
export function closureReplyFor(item, category, ref = '', policy = '') {
  const cat = Object.hasOwn(closeReasons, category) ? category : 'Not planned'
  const cleanRef = normalizeCloseRef(ref)
  const isPr = item?.type === 'PR'
  const title = item?.title || 'this thread'
  const who = isPr && item?.author ? '@' + item.author + ' ' : ''
  const dir = typeof policy === 'string' && policy.trim() && !/^Close all eligible/i.test(policy.trim())
    ? policy.trim().replace(/\.+$/, '')
    : ''
  if (cat === 'Superseded by') {
    if (isPr) {
      return 'Thanks ' + who + 'for contributing PR #' + item.id + '! Closing this PR as superseded' + (cleanRef ? ' by ' + cleanRef : '') + ' while carrying forward useful work and preserving contributor credit.'
    }
    return 'Thanks for raising “' + title + '”. We are closing this as superseded' + (cleanRef ? ' by ' + cleanRef : '') + ' so follow-up stays tracked in one place.'
  }
  if (cat === 'Duplicate') {
    return 'Thanks for raising “' + title + '”. We are closing this as a duplicate' + (cleanRef ? ' of ' + cleanRef : '') + ' so discussion and fixes stay tracked together.'
  }
  if (cat === 'Fixed on main') {
    return 'Thanks for reporting “' + title + '”. This is fixed on the default branch' + (cleanRef ? ' (' + cleanRef + ')' : '') + ', so we are closing this as completed. Please open a new issue if anything still reproduces.'
  }
  if (cat === 'Solved differently') {
    return 'Thanks for raising “' + title + '”. We addressed this need with a different approach' + (cleanRef ? ' (' + cleanRef + ')' : dir ? ': ' + dir : '') + ', so we are closing this thread.'
  }
  if (cat === 'No longer applicable') {
    return 'Thanks for raising “' + title + '”. Because the underlying behavior has changed and this scenario no longer applies, we are closing this thread.'
  }
  if (isPr) {
    return 'Thanks ' + who + 'for opening PR #' + item.id + '! We are closing this PR as not planned' + (dir ? ' under our recorded direction: ' + dir : '') + '.'
  }
  return 'Thanks for raising “' + title + '”. We are closing this as not planned' + (dir ? ' under our recorded direction: ' + dir : '') + '.'
}
export const verdicts = {
  'Covers the need': 'What did you verify? What still needs to pass before retiring the report?',
  'Needs changes': 'Where does the patch fall short? Give the author a concrete check.',
  'Different scope': 'What remains unsolved? Explain why this patch is not the answer.'
}
export const prompts = {
  'Keep open': 'What need remains and why is this the right tracker?',
  'Request evidence': 'Which missing fact prevents a decision?',
  'Propose closure': 'What supports this outcome?',
  'Other outcome': 'What should happen and why?',
  'Review patch': 'What would establish that the patch solves this issue?'
}
export function automated(author){
  return author.bot||/claw[-_ ]?sweeper/i.test(author.author||'')
}
export function protections(p) {
  const titleText = p.title || ''
  const bodyText = p.body || ''
  const labels = (p.labels || []).map(l => typeof l === 'string' ? l : l?.name || '').filter(Boolean)
  // Ignore automated triage/risk bot labels (e.g. clawsweeper:*, merge-risk:*) so normal
  // feature PRs are not falsely locked out as security vulnerabilities.
  const humanLabels = labels.filter(l => !/^(?:clawsweeper|merge-risk):/i.test(l))
  const a11yText = [titleText, bodyText, ...humanLabels].join(' ')
  const secTitleOrLabel = [titleText, ...humanLabels].join(' ')
  const reasons = []
  if (p.locked) reasons.push('Locked discussion')
  if (/accessibility|screen[ -]?reader|keyboard focus/i.test(a11yText)) reasons.push('Accessibility')
  if (
    /\b(?:security|vulnerabilit\w*)\b/i.test(secTitleOrLabel) ||
    /\b(?:vulnerabilit\w*|cve-\d{4}-\d+|ghsa-[\w-]+|privilege escalation|auth(?:entication)? bypass|remote code execution|security (?:advisory|bug|flaw|hole|issue|report|vulnerability))\b/i.test(bodyText)
  ) {
    reasons.push('Security')
  }
  if (!reasons.length && p.protected) reasons.push('Earlier safeguard')
  return reasons
}

// When a shared decision's question itself is explicitly about security or accessibility,
// on-topic members should stay active in that decision instead of being evicted to Separate.
export function groupRestrictions(p, question = '') {
  const reasons = protections(p)
  if (!reasons.length || !question) return reasons
  const secTopic = /\b(?:securit\w*|secrets?|credentials?|redaction|vulnerabilit\w*|egress|sandboxes?|brokered|auth(?:entication|orization)?|tokens?)\b/i.test(question)
  const a11yTopic = /\b(?:accessibilit\w*|screen[ -]?reader|keyboard focus|wcag|a11y)\b/i.test(question)
  return reasons.filter(r => {
    if (r === 'Security' && secTopic) return false
    if (r === 'Accessibility' && a11yTopic) return false
    return true
  })
}

// Mentions are leads, not proof. Only generate URLs for this issue's repository.
export function leads(p) {
  const found = new Map()
  const sources = [...(p.comments||[])].reverse().concat({text:p.body||'',url:p.url})
  for (const {text,url} of sources) {
    for (const match of text.matchAll(/https:\/\/github\.com\/([-\w]+\/[\w.-]+)\/pull\/(\d+)\b|\b(?:PR|pull request)\b(?:[^#\n:]{1,140}:)?\s*#(\d+)\b/gi)) {
      if (match[1] && match[1].toLowerCase() !== p.repo.toLowerCase()) continue
      const id = Number(match[2] || match[3])
      if (Number.isSafeInteger(id) && id > 0 && id !== p.id && !found.has(id)) {
        found.set(id,{id,source:url,url:'https://github.com/'+p.repo+'/pull/'+id})
      }
    }
  }
  for (const ref of Array.isArray(p.linkedPrs) ? p.linkedPrs : []) {
    const id = Number(ref?.id)
    if (Number.isSafeInteger(id) && id > 0 && id !== p.id && !found.has(id)) {
      found.set(id,{id,source:ref.source||p.url,url:ref.url||'https://github.com/'+p.repo+'/pull/'+id})
    }
  }
  return [...found.values()]
}

export function recommendedLead(row) {
  const candidates = leads(row.packet)
  const cited = candidates.filter(c=>row.proposal?.action==='Review patch' && c.source===row.proposal.source)
  if (cited.length===1) return cited[0]
  return candidates.length===1 ? candidates[0] : null
}
export function slot(plan) {
  if (plan.action === 'Review patch') return [plan.action,plan.pr,plan.head,plan.base,plan.verdict].join(':')
  return plan.category || plan.action
}
export function pending(r) {
  const d = r.decision
  if (!d) return null
  if (d.action === 'Review patch' && !d.verdict) {
    const lead = recommendedLead(r)
    return {type:'review',label:lead ? 'Resume review of PR #'+lead.id : 'Find the patch',pr:lead?.id}
  }
  if (d.action === 'Propose closure' && !d.category) {
    return {type:'repair',label:'Revisit closure · reason not selected'}
  }
  return {type:d.action === 'Propose closure' ? 'preview' : 'check',
    label:(d.warnings?.length?'Review cautions · ':'')+(d.next || 'Choose a next step'),due:d.due}
}
export function effect(plan) {
  switch (plan.action) {
    case 'Other outcome': return 'Record your own course of action locally. No GitHub changes.'
    case 'Review patch':
      return plan.verdict === 'Covers the need'
        ? 'Keep the issue open until the fix is verified on the default branch. This does not approve or merge the PR.'
        : 'Keep the issue open. Record your finding against this patch revision only.'
    case 'Keep open': return 'Keep the issue open and put the next check in Follow-up.'
    case 'Request evidence': return 'Keep the issue open. Save a question for the author; nothing is sent.'
    case 'Propose closure': return plan.category==='Fixed on main'?'A branch tip is not proof of behavior. Describe your test and result. This proposal stays local.':'Prepare a local closure proposal: '+plan.category+'. No change on GitHub.'
  }
}
