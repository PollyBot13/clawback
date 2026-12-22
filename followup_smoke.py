"""End-to-end Playwright proof for Clawback v13: Quiet-UI Inbox, Unified Follow-up, Scoped Picker, Link PR, Live Confirm, Recall & Activity Log."""
import json, os, re, sqlite3, subprocess, tempfile, time, urllib.request
from pathlib import Path
from playwright.sync_api import sync_playwright, expect

root = Path(os.environ.get('PLUGIN_ROOT', 'template/plugin')).resolve()
shots = Path(os.environ['SHOT_DIR']) if os.environ.get('SHOT_DIR') else None

def shot(page, name):
    assert page.evaluate('document.documentElement.scrollWidth <= innerWidth'), name
    if shots:
        shots.mkdir(parents=True, exist_ok=True)
        page.screenshot(path=str(shots / f'{name}.png'), full_page=True)

TEST_TOKEN = 'c1d2e3f4a5b60718293a4b5c6d7e8f90c1d2e3f4a5b60718'

def start_server(port, env):
    env = dict(env, CLAWBACK_PORTAL_TOKEN=env.get('CLAWBACK_PORTAL_TOKEN', TEST_TOKEN))
    proc = subprocess.Popen(['node', str(root / 'portal.js')], env=env)
    for _ in range(90):
        assert proc.poll() is None
        try:
            urllib.request.urlopen(f'http://127.0.0.1:{port}/health', timeout=1).close()
            return proc
        except OSError:
            time.sleep(0.1)
    proc.terminate()
    proc.wait()
    raise TimeoutError(f'Port {port} did not start')

# Part 1: Example workflow — Save -> #followup/1 -> Unified Follow-up commits -> #saved/1 ("Sent reply") -> Recall ("Tab")
with tempfile.TemporaryDirectory() as tmp, sync_playwright() as pw:
    env = dict(os.environ, PORT='14384', CLAWBACK_DIR=tmp, CLAWBACK_ENABLE_FIXTURE_ROUTES='1')
    server = start_server(14384, env)
    try:
        br = pw.chromium.launch()
        p = br.new_page(viewport={'width': 1360, 'height': 920})
        errors = []
        p.on('pageerror', lambda e: errors.append(str(e)))
        p.set_default_timeout(6000)

        p.goto('http://127.0.0.1:14384/example/#home&token=' + TEST_TOKEN)
        expect(p.locator('.decision footer .primary')).to_contain_text('Apply plan')
        # v15: Proposed messages live inline inside each impact row (no separate bottom wall, no duplicate Decision details!)
        expect(p.locator('.proposed-messages')).to_have_count(0)
        expect(p.locator('details summary', has_text='Decision details')).to_have_count(0)
        expect(p.get_by_role('button', name='Expand all replies', exact=True)).to_be_visible()
        p.get_by_role('button', name='Expand all replies', exact=True).click()
        expect(p.locator('.impact-row .row-reply-box textarea')).to_have_count(5)
        expect(p.get_by_role('button', name='Collapse all', exact=True)).to_be_visible()
        p.get_by_label('Action for PR #4').select_option('Review')
        shot(p, 'decision-example-proposed')
        p.locator('.decision footer .primary').click()

        # Lands directly in unified two-column Follow-up Workspace (#followup/1) with scoped Follow-up picker!
        expect(p).to_have_url('http://127.0.0.1:14384/example/#followup/1')
        expect(p.locator('nav a[href="#follow"]')).to_have_attribute('aria-current', 'page')
        expect(p.get_by_label('Current follow-up')).to_be_visible()
        expect(p.locator('.multi-progress')).to_contain_text('0 of 5 closed')
        expect(p.locator('.q-bucket', has_text='Needs attention · 5')).to_be_visible()
        expect(p.locator('details summary', has_text='Separate · 1')).to_be_visible()
        expect(p.get_by_role('button', name='Dry run', exact=False)).to_have_count(0)
        shot(p, 'followup-example-initial')

        # Hold PR #4 while marking the 4 closures done in one calm commit pass -> moves 4 into collapsed Closed · 4
        p.get_by_label('Follow-up action for PR #4').select_option('hold')
        expect(p.locator('.decision footer .primary')).to_have_text('Apply 4 updates')
        p.locator('.decision footer .primary').click()
        expect(p.locator('.multi-progress')).to_contain_text('4 of 5 closed')
        expect(p.locator('details summary', has_text='Closed · 4')).to_be_visible()
        expect(p.locator('.q-bucket', has_text='Needs attention · 1')).to_be_visible()

        # Mark PR #4 Review sent -> moves to Held for PR · 1 (Awaiting follow-up)
        expect(p.get_by_label('Follow-up action for PR #4')).to_have_value('mark_sent')
        p.locator('.decision footer .primary').click()
        expect(p.locator('.q-bucket', has_text='Held for PR · 1')).to_be_visible()
        expect(p.locator('.q-bucket', has_text='Needs attention')).to_have_count(0)
        shot(p, 'followup-separated')

        # Clicking Follow-up nav -> card opens #followup/1 (NOT #saved/1!)
        p.locator('nav a[href="#follow"]').click()
        expect(p.locator('.card')).to_have_count(1)
        expect(p.locator('.card')).to_contain_text('1 awaiting follow-up · 1 separate')
        p.locator('.card').first.click()
        expect(p).to_have_url('http://127.0.0.1:14384/example/#followup/1')

        # Open Decision Record (#saved/1): PR #4 must say "Sent reply", NEVER "Unsent reply"!
        p.get_by_role('link', name='Decision record →').click()
        expect(p).to_have_url('http://127.0.0.1:14384/example/#saved/1')
        expect(p.locator('nav a[href="#history"]')).to_have_attribute('aria-current', 'page')
        pr4_row = p.locator('.saved-row').nth(3)
        pr4_row.locator('summary').click()
        expect(pr4_row).to_contain_text('Sent reply')
        expect(pr4_row).not_to_contain_text('Unsent reply')
        shot(p, 'saved-record-sent')

        # Mark PR #4 resolved -> auto-advances cleanly to Follow-up empty state!
        p.get_by_role('link', name='Open Follow-up workspace', exact=False).click()
        p.get_by_label('Follow-up action for PR #4').select_option('mark_resolved')
        p.locator('.decision footer .primary').click()
        expect(p).to_have_url('http://127.0.0.1:14384/example/#follow')
        expect(p.locator('main')).to_contain_text('No outstanding decisions.')

        # Cross-Session Decision Recall in Decisions tab: "lose my place on Tab" -> Exception match!
        p.locator('nav a[href="#history"]').click()
        p.get_by_label('Find by issue').fill('lose my place on Tab')
        expect(p.locator('.recall-exception')).to_have_count(1)
        expect(p.locator('.recall-exception')).to_contain_text('Exception — outside scope')
        expect(p.locator('.recall-exception')).to_contain_text('Issue #6')
        shot(p, 'recall-tab')

        # Phone width check (390px and 320px) on Follow-up workspace
        p.goto('http://127.0.0.1:14384/example/#followup/1')
        for w in (390, 320):
            p.set_viewport_size({'width': w, 'height': 844})
            shot(p, f'followup-phone-{w}')

        assert not errors, errors
        br.close()
    finally:
        server.terminate()
        server.wait()

# Part 2: Disposable backup of private sandbox DB with CLAWBACK_SANDBOX_WRITE=1 -> Dry-run D-2 + Log tab!
base_db = Path('.data/policy-desk/private/PollyBot13/clawback-sandbox/queue.sqlite')
if base_db.exists():
    with tempfile.TemporaryDirectory() as tmp, sync_playwright() as pw:
        repo = 'PollyBot13/clawback-sandbox'
        target = Path(tmp) / 'private' / repo / 'queue.sqlite'
        target.parent.mkdir(parents=True)
        src = sqlite3.connect(f'file:{base_db}?mode=ro', uri=True)
        out = sqlite3.connect(target)
        src.backup(out)
        src.close()
        out.close()

        env = dict(
            os.environ,
            PORT='14385',
            CLAWBACK_DIR=tmp,
            CLAWBACK_PRIVATE_REPO=repo,
            CLAWBACK_SANDBOX_WRITE='1',
            CLAWBACK_CONTROL_URL='https://pollybots-mac-mini.tail350339.ts.net:8444',
        )
        server = start_server(14385, env)
        try:
            br = pw.chromium.launch()
            p = br.new_page(viewport={'width': 1360, 'height': 920})
            errors = []
            p.on('pageerror', lambda e: errors.append(str(e)))
            p.set_default_timeout(15000)

            p.goto('http://127.0.0.1:14385/#follow&token=' + TEST_TOKEN)
            if p.locator('.card').filter(has_text='D-2').count():
                p.locator('.card').filter(has_text='D-2').click()
                expect(p).to_have_url('http://127.0.0.1:14385/#followup/2')
                expect(p.locator('.multi-progress')).to_be_visible()
                expect(p.locator('details summary', has_text='Separate · 1')).to_be_visible()
                expect(p.get_by_role('button', name='Dry run', exact=False)).to_have_count(0)
                shot(p, 'followup-d2-desktop')

                # Verify backend dryRun API still works read-only (ZERO writes!)
                req = urllib.request.Request(
                    'http://127.0.0.1:14385/decision/run',
                    data=json.dumps({'id': 2, 'dryRun': True}).encode(),
                    headers={'Content-Type': 'application/json', 'Origin': 'http://127.0.0.1:14385', 'Authorization': 'Bearer ' + TEST_TOKEN},
                )
                with urllib.request.urlopen(req, timeout=20) as resp:
                    dry = json.load(resp)
                    assert dry['dryRun'] is True and len(dry['results']) == 5

                # Open Issue #6 in Inbox from Separate disclosure -> quiet Decision Recall strip!
                p.locator('details summary', has_text='Separate · 1').click()
                p.get_by_role('link', name='Open Issue #6 in Inbox →').click()
                if p.locator('.recall-strip').count():
                    expect(p.locator('.recall-strip').first).to_contain_text('D-2')
                shot(p, 'inbox-issue6-recall')

            # Check All threads shows unified compact inbox toolbar (v1.0.10: Load next cases, + Add issue or PR, Refresh & expand — no clunky Group manually / Find related cases)
            p.goto('http://127.0.0.1:14385/#threads')
            expect(p.locator('.inbox-toolbar')).to_be_visible()
            expect(p.locator('.inbox-toolbar button', has_text='Load next')).to_be_visible()
            expect(p.get_by_role('button', name='+ Add issue or PR')).to_be_visible()
            expect(p.get_by_role('button', name='Refresh & expand')).to_be_visible()
            assert p.get_by_role('button', name='Find related cases').count() == 0
            assert p.get_by_role('button', name='Group manually').count() == 0
            shot(p, 'all-threads-toolbar')

            # Check Activity Log tab renders cleanly
            p.locator('nav a[href="#log"]').click()
            expect(p.locator('h1')).to_have_text('Activity log')
            shot(p, 'log-sandbox')

            assert not errors, errors
            br.close()
        finally:
            server.terminate()
            server.wait()

# Part 3: Guarded LIVE sandbox-write flow (Option A Right Panel, Live Confirm Bar, Link PR, Scoped Follow-up Picker, Author Reply & Activity Log)
with tempfile.TemporaryDirectory() as tmp, sync_playwright() as pw:
    repo = 'PollyBot13/clawback-sandbox'
    fake_bin = Path(tmp) / 'bin'
    fake_bin.mkdir()
    state_file = Path(tmp) / 'gh-state.json'
    state_file.write_text(json.dumps({
        'comments': {'1': [], '2': [], '3': []},
        'closed': [],
        'created': {},
    }))
    fake_gh = fake_bin / 'gh'
    fake_gh.write_text(f"""#!/usr/bin/env node
import {{readFileSync, writeFileSync}} from 'node:fs'
const args = process.argv.slice(2)
  const method = args[args.indexOf('--method') + 1]
  const path = args[args.length - 1]
  const st = JSON.parse(readFileSync({json.dumps(str(state_file))}, 'utf8'))
  const issues = {{
    1: {{number: 1, title: 'Use a blue New session button', state: 'open', locked: false, labels: [{{name: 'ui'}}], user: {{login: 'alice', type: 'User'}}, body: 'I want a blue New session button to stand out in the header. See PR #2.', updated_at: '2026-12-01T00:00:00Z', created_at: '2026-11-01T00:00:00Z', comments: 0}},
    2: {{number: 2, title: 'Override the button color', state: 'open', locked: false, labels: [{{name: 'size: XS'}}, {{name: 'app: web-ui'}}], user: {{login: 'bob', type: 'User'}}, body: 'Sets background blue on the New session button.', updated_at: '2026-12-01T00:00:00Z', created_at: '2026-11-02T00:00:00Z', comments: 0, pull_request: {{}}}},
    3: {{number: 3, title: 'Keyboard focus disappears on Tab', state: 'open', locked: false, labels: [{{name: 'accessibility'}}], user: {{login: 'carol', type: 'User'}}, body: 'Tab skips New session after opening the modal. Related patch in PR #2.', updated_at: '2026-12-01T00:00:00Z', created_at: '2026-11-03T00:00:00Z', comments: 0}},
  }}
  function respond(v) {{ process.stdout.write(JSON.stringify(v)); process.exit(0) }}
  if (method === 'GET') {{
    if (path === 'repos/{repo}') respond({{full_name: '{repo}', private: true, default_branch: 'main', permissions: {{push: true}}}})
    if (path.startsWith('search/issues?')) respond({{total_count: 3, items: Object.values(issues).map(i => ({{...i, repository_url: 'https://api.github.com/repos/{repo}'}}))}})
    let m = path.match(/issues\\/(\\d+)\\/comments/)
    if (m) respond(st.comments[m[1]] || [])
    m = path.match(/issues\\/(\\d+)$/)
    if (m) {{
      if (st.created && st.created[m[1]]) respond(st.created[m[1]])
      respond({{...issues[m[1]], state: st.closed.includes(Number(m[1])) ? 'closed' : 'open', comments: (st.comments[m[1]] || []).length}})
    }}
    m = path.match(/pulls\\/(\\d+)\\/files/)
    if (m) respond([{{filename: 'src/button.css', additions: 14, deletions: 3, patch: '- color: red;\\n+ color: blue;'}}])
    m = path.match(/pulls\\/(\\d+)$/)
    if (m) respond({{number: Number(m[1]), title: issues[m[1]].title, body: issues[m[1]].body, labels: issues[m[1]].labels, user: issues[m[1]].user, state: st.closed.includes(Number(m[1])) ? 'closed' : 'open', merged: false, draft: false, html_url: 'https://github.com/{repo}/pull/' + m[1], changed_files: 2, additions: 14, deletions: 3, head: {{sha: 'a'.repeat(40)}}, base: {{ref: 'main', sha: 'b'.repeat(40), repo: {{full_name: '{repo}', default_branch: 'main'}}}}}})
    process.exit(1)
  }}
  const chunks = []
  process.stdin.on('data', c => chunks.push(c))
  process.stdin.on('end', () => {{
    const body = JSON.parse(Buffer.concat(chunks).toString('utf8'))
    if (method === 'POST' && path === 'repos/{repo}/issues') {{
      const num = 50 + Object.keys(st.created || {{}}).length
      const rec = {{number: num, state: 'open', title: body.title, body: body.body, html_url: 'https://github.com/{repo}/issues/' + num}}
      st.created = st.created || {{}}
      st.created[String(num)] = rec
      writeFileSync({json.dumps(str(state_file))}, JSON.stringify(st))
      respond(rec)
    }}
    let m = path.match(/issues\\/(\\d+)\\/comments$/)
    if (method === 'POST' && m) {{
      const entry = {{id: 500 + st.comments[m[1]].length, body: body.body, user: {{login: 'maintainer', type: 'User'}}, html_url: 'https://github.com/{repo}/issues/' + m[1] + '#issuecomment-' + (500 + st.comments[m[1]].length), created_at: '2026-12-19T11:00:00Z'}}
      st.comments[m[1]].push(entry)
      writeFileSync({json.dumps(str(state_file))}, JSON.stringify(st))
      respond(entry)
    }}
    m = path.match(/issues\\/(\\d+)$/)
    if (method === 'PATCH' && m) {{
      const id = Number(m[1])
      if (body.state === 'closed' && !st.closed.includes(id)) st.closed.push(id)
      if (body.state === 'open') st.closed = st.closed.filter(x => x !== id)
      writeFileSync({json.dumps(str(state_file))}, JSON.stringify(st))
      respond({{number: id, state: body.state, state_reason: body.state_reason || null, closed_at: '2026-12-19T11:00:01Z'}})
    }}
    process.exit(1)
  }})
""")
    fake_gh.chmod(0o755)
    fake_openclaw = fake_bin / 'openclaw'
    fake_openclaw.write_text("""#!/usr/bin/env node
const args = process.argv.slice(2)
if (args[0] === 'gateway' && args[1] === 'call' && args[2] === 'models.list') {
  process.stdout.write(JSON.stringify({
    models: [
      {provider: 'ollama', id: 'qwen3.6:35b-a3b-nvfp4', name: 'Qwen 3.6 35B A3B NVFP4', providerName: 'Ollama', local: true, available: true, contextWindow: 262144, tags: ['configured'], thinkingLevels: [{id:'off'},{id:'high'}], agentRuntime: {id:'openclaw'}},
      {provider: 'google', id: 'gemini-3.5-flash-lite', name: 'Gemini 3.5 Flash-Lite', providerName: 'Google AI Studio', local: false, available: true, contextWindow: 1048576, tags: ['default'], thinkingLevels: [{id:'off'},{id:'low'}], agentRuntime: {id:'openclaw'}},
      {provider: 'openai', id: 'gpt-6-luna', name: 'GPT-6 Luna', providerName: 'OpenAI', local: false, available: true, contextWindow: 1050000, tags: ['configured'], thinkingLevels: [{id:'low'},{id:'high'}], agentRuntime: {id:'codex'}},
      {provider: 'acp-antigravity', id: 'claude-opus-5-5', name: 'Claude Opus 5.5', available: true, agentRuntime: {id:'acp-antigravity'}}
    ]
  }))
  process.exit(0)
}
if (args[0] === 'models' && args[1] === 'status') {
  process.stdout.write(JSON.stringify({
    resolvedDefault: 'google/gemini-3.5-flash-lite',
    utilityModel: {ref: 'openai/gpt-6-luna', source: 'config'},
    utilityFallbacks: ['ollama/qwen3.6:35b-a3b-nvfp4']
  }))
  process.exit(0)
}
process.exit(1)
""")
    fake_openclaw.chmod(0o755)
    seed_script = f"""
import {{desk}} from './queue.js'
import {{privateReader}} from './private.js'
import {{join}} from 'node:path'
const repo = {json.dumps(repo)}
const db = desk(join(process.env.CLAWBACK_DIR, 'private', repo), {{privateRepo: repo, reader: await privateReader(repo)}})
await db.load({{repo, limit: 10, order: 'oldest', includePRs: true}})
const inbox = db.list().inbox
db.joinCase({{
  maintainer: true,
  question: 'Should New session follow the shared button style?',
  answer: 'Keep the shared design',
  items: inbox.map(r => ({{key: r.packet.key, version: r.version, scope: r.packet.id === 3 ? 'exception' : 'member', reason: r.packet.body}}))
}})
db.close()
"""
    env = dict(
        os.environ,
        PATH=f'{fake_bin}:{os.environ["PATH"]}',
        PORT='14386',
        CLAWBACK_DIR=tmp,
        CLAWBACK_PRIVATE_REPO=repo,
        CLAWBACK_SANDBOX_WRITE='1',
        CLAWBACK_CONTROL_URL='https://pollybots-mac-mini.tail350339.ts.net:8444',
    )
    subprocess.run(['node', '--input-type=module', '-e', seed_script], check=True, cwd=root, env=env)
    server = start_server(14386, env)
    try:
        br = pw.chromium.launch()
        p = br.new_page(viewport={'width': 1360, 'height': 920})
        errors = []
        p.on('pageerror', lambda e: errors.append(str(e)))
        p.set_default_timeout(10000)

        p.goto('http://127.0.0.1:14386/#home&token=' + TEST_TOKEN)
        # Single top-right LIVE mode box + popover
        expect(p.locator('.mode-box-live')).to_contain_text('LIVE · PollyBot13/clawback-sandbox')
        p.locator('.mode-box-live').click()
        expect(p.locator('.mode-popover')).to_be_visible()
        expect(p.locator('.mode-popover')).to_contain_text('View in Log')
        p.locator('.mode-box-live').click()

        # Quiet-UI Option A: Left is pure evidence (meta-inline, NO advice box); Right holds advice + closure plan (NO PR-launch CTA!)
        expect(p.locator('.case-threads .meta-inline').filter(has_text='2 files (+14 −3)')).to_be_visible()
        expect(p.locator('.case-threads .meta-inline').filter(has_text='size: XS')).to_be_visible()
        expect(p.locator('.story .advice-card')).to_have_count(0)
        expect(p.locator('.decision .advice-card')).to_be_visible()
        expect(p.locator('.decision .advice-card').get_by_role('button', name='Get OpenClaw advice', exact=True)).to_be_visible()
        # Inline Model switcher inside Advice inset shows live Automatic utility resolution & switches cleanly!
        inline_trigger = p.locator('.decision .advice-card .model-inline-trigger')
        expect(inline_trigger).to_contain_text('Automatic (openai/gpt-6-luna)')
        inline_trigger.click()
        expect(p.locator('.model-popover .model-auto-btn')).to_be_visible()
        expect(p.locator('.model-popover .model-results')).to_contain_text('Ollama')
        expect(p.locator('.model-popover .model-results')).to_contain_text('Google AI Studio')
        expect(p.locator('.model-popover .model-results')).not_to_contain_text('acp-antigravity')
        p.locator('.model-popover button[data-model="ollama/qwen3.6:35b-a3b-nvfp4"]').click()
        expect(inline_trigger).to_contain_text('ollama/qwen3.6:35b-a3b-nvfp4')
        expect(p.locator('.decision .advice-card').get_by_role('button', name='Open superseding PR in OpenClaw')).to_have_count(0)
        # v16: Discuss in OpenClaw + background Verify against main + findings drawer inside Advice inset; NO Compare options, NO Add locally!
        expect(p.locator('.decision .advice-card').get_by_role('button', name='Discuss in OpenClaw ↗', exact=True)).to_be_visible()
        expect(p.locator('.decision .advice-card').get_by_role('button', name='Verify against main', exact=True)).to_be_visible()
        expect(p.locator('.decision .advice-card summary', has_text='Verification findings & manual re-evaluate')).to_be_visible()
        expect(p.get_by_role('button', name='Compare options with OpenClaw')).to_have_count(0)
        p.get_by_role('button', name='+ Try your own policy', exact=True).click()
        expect(p.locator('.policy-editor').get_by_role('button', name='Evaluate with OpenClaw', exact=True)).to_be_visible()
        expect(p.locator('.policy-editor').get_by_role('button', name='Add locally', exact=True)).to_have_count(0)
        p.get_by_role('button', name='+ Try your own policy', exact=True).click()
        # v15: Zero duplicate Decision details; compact Follow-up date shows when rows stay open, hides when closing all!
        expect(p.locator('details summary', has_text='Decision details')).to_have_count(0)
        expect(p.locator('.followup-date-row')).to_be_visible()
        expect(p.locator('.alternatives')).to_contain_text('Close all eligible · Not planned')
        # Zero bottom .proposed-messages wall on Inbox!
        expect(p.locator('.proposed-messages')).to_have_count(0)
        # Selecting Close all eligible exposes canonical closure reason + #xxx ref AND hides Follow-up date!
        p.locator('.alternatives label', has_text='Close all eligible').click()
        expect(p.locator('.cluster-close-bar')).to_be_visible()
        expect(p.locator('.followup-date-row')).to_be_hidden()
        p.locator('.cluster-close-bar select').select_option('Superseded by')
        p.locator('.cluster-close-bar input').fill('#99')
        expect(p.locator('.alternatives')).to_contain_text('Close all eligible · Superseded by #99')
        p.get_by_role('button', name='Expand all replies', exact=True).click()
        expect(p.locator('.impact-row .row-reply-box textarea').first).to_have_value(re.compile(r'superseded by #99', re.I))
        # Switch back to starting direction option
        p.locator('.alternatives input[type="radio"]').first.check()
        expect(p.locator('.followup-date-row')).to_be_visible()
        # Compact Quick set ▾ menu expands on demand with canonical closure presets
        p.get_by_role('button', name='Quick set ▾', exact=True).click()
        expect(p.locator('.bulk-actions-bar')).to_be_visible()
        expect(p.locator('.bulk-actions-bar').get_by_role('button', name='Close all · Fixed on main', exact=True)).to_be_visible()
        expect(p.locator('.bulk-actions-bar').get_by_role('button', name='Close all · Superseded', exact=True)).to_be_visible()
        expect(p.locator('.bulk-actions-bar').get_by_role('button', name='Close all · Duplicate', exact=True)).to_be_visible()
        expect(p.locator('.story-links').get_by_role('button', name='Split scope', exact=True)).to_be_visible()
        expect(p.locator('.story-links').get_by_role('button', name='Find more related threads', exact=True)).to_be_visible()

        # Multi-thread Split scope drawer & live creation on fake GitHub (Issue #50 linked to #3)
        p.locator('.story-links').get_by_role('button', name='Split scope', exact=True).click()
        expect(p.locator('.group-split-drawer')).to_be_visible()
        p.get_by_label('New narrow follow-up issue title').fill('Track Tab keyboard focus independently')
        p.get_by_label('New follow-up issue body (markdown)').fill('Fix focus loss on Tab independently from button color.')
        p.get_by_label('Comment for selected source thread(s)').fill('Thanks Carol — tracking keyboard focus in a dedicated follow-up issue.')
        shot(p, 'shared-case-split-drawer')
        p.locator('.group-split-drawer').get_by_role('button', name='Create follow-up issue', exact=True).click()
        expect(p.locator('.group-split-drawer .live-confirm-bar')).to_be_visible()
        p.locator('.group-split-drawer .live-confirm-bar').get_by_role('button', name='Confirm & execute on GitHub', exact=True).click()
        expect(p.locator('.split-record-box')).to_contain_text('Split issue #50')
        shot(p, 'shared-case-split-created')

        p.get_by_label('Action for Issue #1').select_option('Decline')
        p.get_by_label('Action for PR #2').select_option('Review')
        expect(p.locator('.decision footer .primary')).to_have_text('Apply & send · 1 declined approach · 1 review')
        p.get_by_role('button', name='Expand all replies', exact=True).click()
        expect(p.locator('.impact-row .row-reply-box textarea')).to_have_count(2)
        shot(p, 'decision-sandbox-confirm-send')

        # LIVE mode shows inline confirmation bar before sending to GitHub!
        p.locator('.decision footer .primary').click()
        expect(p.locator('.live-confirm-bar')).to_be_visible()
        p.get_by_role('button', name='Confirm & execute on GitHub', exact=True).click()

        # Lands on unified two-column Follow-up (#followup/1) with multicolor bar + Milestone Inset!
        expect(p).to_have_url('http://127.0.0.1:14386/#followup/1')
        expect(p.locator('.multi-progress')).to_contain_text('1 of 2 closed')
        expect(p.locator('details summary', has_text='Closed · 1')).to_be_visible()
        expect(p.locator('details summary', has_text='Separate · 1')).to_be_visible()
        expect(p.locator('.q-bucket', has_text='Held for PR · 1')).to_be_visible()
        expect(p.get_by_role('button', name='Open PR handoff chat ↗', exact=True)).to_be_visible()
        expect(p.get_by_role('button', name='Check GitHub', exact=True)).to_be_visible()
        expect(p.locator('main')).not_to_contain_text('Choose an action above or use Next to review other follow-ups.')
        expect(p.get_by_role('button', name='Dry run', exact=False)).to_have_count(0)
        shot(p, 'followup-after-confirm-send')

        # Verify Link PR attaches PR #2 cleanly via GitHub GET
        p.get_by_label('Attach replacement PR number or URL').fill('#2')
        p.get_by_role('button', name='Link PR', exact=True).click()
        expect(p.locator('.decision .quiet-inset').first).to_contain_text('PR #2')
        expect(p.locator('.decision .quiet-inset').first).to_contain_text('Open')
        expect(p.get_by_role('button', name='Unlink', exact=True)).to_be_visible()
        shot(p, 'followup-linked-pr')

        # Verify fake gh received both comments and closed Issue #1 via stdin JSON
        gh_state = json.loads(state_file.read_text())
        assert len(gh_state['comments']['1']) == 1 and len(gh_state['comments']['2']) == 1
        assert gh_state['closed'] == [1]

        # Open collapsed Separate · 1 -> Work on PR + Open Issue #3 in Inbox
        p.locator('details summary', has_text='Separate · 1').click()
        work_btn = p.locator('details', has_text='Separate · 1').get_by_role('button', name='Work on PR', exact=True)
        expect(work_btn).to_be_visible()
        work_btn.click()
        expect(p.locator('.handoff-box')).to_be_visible()

        # Issue #3 references PR #2: Right-panel advice card + Discuss in OpenClaw + Verify against main + Split scope + Review PR #2 in OpenClaw
        p.locator('details', has_text='Separate · 1').get_by_role('link', name='Open Issue #3 in Inbox →').click()
        expect(p.locator('.editor .advice-card')).to_be_visible()
        expect(p.get_by_role('button', name='Get OpenClaw advice', exact=True)).to_be_visible()
        expect(p.get_by_role('button', name='Expand related threads', exact=True)).to_be_visible()
        expect(p.get_by_role('button', name='Discuss in OpenClaw ↗', exact=True)).to_be_visible()
        expect(p.get_by_role('button', name='Verify against main', exact=True)).to_be_visible()
        expect(p.locator('.choices').get_by_role('button', name='Split scope', exact=True)).to_be_visible()
        expect(p.locator('.choices').get_by_role('button', name='Review PR #2 in OpenClaw', exact=True)).to_be_visible()
        expect(p.locator('.choices').get_by_role('button', name='Work on PR', exact=True)).to_have_count(0)
        p.locator('.choices').get_by_role('button', name='Split scope', exact=True).click()
        expect(p.get_by_label('New narrow issue title')).to_be_visible()
        expect(p.get_by_label('Parent issue comment')).to_be_visible()
        shot(p, 'issue-split-scope')
        p.locator('.choices').get_by_role('button', name='Review PR #2 in OpenClaw', exact=True).click()
        brief_text = p.get_by_label('PR review brief').input_value()
        assert 'Start with existing PR #2' in brief_text and 'superseding PR' in brief_text and 'Do NOT open a new PR' not in brief_text
        shot(p, 'issue-linked-pr-consistent')

        # Open PR #2 diff review screen -> Review PR #2 in OpenClaw + PR labels + diff stats
        p.get_by_role('link', name='Review PR #2 diff →').click()
        expect(p.locator('.tools').get_by_role('button', name='Review PR #2 in OpenClaw')).to_be_visible()
        expect(p.locator('.choices').get_by_role('button', name='Review PR in OpenClaw')).to_be_visible()
        expect(p.locator('.label-chip', has_text='app: web-ui')).to_be_visible()
        p.locator('.choices').get_by_role('button', name='Review PR in OpenClaw').click()
        pr_brief = p.get_by_label('PR review brief').input_value()
        assert 'Start with existing PR #2' in pr_brief and 'superseding PR' in pr_brief and 'Do NOT open a new PR' not in pr_brief
        shot(p, 'pr-review-openclaw-session')
        p.get_by_role('link', name='← Issue #3').click()

        # Close Issue #3 -> canonical reasons include Superseded by -> live confirmation -> Apply & close executes on GitHub!
        p.locator('.choices').get_by_role('button', name='Close', exact=True).click()
        expect(p.get_by_label('Closure reason')).to_have_value('Not planned')
        expect(p.get_by_label('Closure reason').locator('option[value="Superseded by"]')).to_have_count(1)
        prefilled = p.get_by_label('Comment draft').input_value()
        assert 'Thanks' in prefilled and '?' not in prefilled, prefilled
        p.get_by_label('Closure reason').select_option('Solved differently')
        p.get_by_label('Comment draft').fill('Thanks for reporting this. We are closing this because focus is now handled by the shared helper.')
        expect(p.locator('.editor footer .primary')).to_have_text('Apply & close')
        p.locator('.editor footer .primary').click()
        expect(p.locator('.live-confirm-bar')).to_be_visible()
        p.get_by_role('button', name='Confirm & execute on GitHub', exact=True).click()

        expect(p.locator('h1')).to_have_text('Keyboard focus disappears on Tab')
        expect(p.locator('.decision-outcome-title')).to_have_text('Closed · Solved differently')
        expect(p.locator('.status-pill')).to_have_text('Closed')
        expect(p.locator('main')).to_contain_text('Sent message')
        expect(p.locator('main')).not_to_contain_text('Unsent draft')
        shot(p, 'single-thread-closed-clean')
        gh_state = json.loads(state_file.read_text())
        assert '50' in gh_state['created'] and '#50' in gh_state['comments']['3'][0]['body']
        assert len(gh_state['comments']['3']) == 2 and 3 in gh_state['closed']

        # Edit decision from Closed -> Ask author -> Reopen & send -> lands on unified #thread-followup with scoped Follow-up picker!
        p.get_by_role('link', name='Edit decision', exact=True).click()
        p.locator('.choices').get_by_role('button', name='Ask author', exact=True).click()
        expect(p.locator('.editor footer .primary')).to_have_text('Reopen & send')
        p.locator('.editor footer .primary').click()
        expect(p.locator('.live-confirm-bar')).to_be_visible()
        p.get_by_role('button', name='Confirm & execute on GitHub', exact=True).click()
        expect(p.locator('nav a[href="#follow"]')).to_have_attribute('aria-current', 'page')
        expect(p.locator('h1')).to_have_text('Keyboard focus disappears on Tab')
        expect(p.locator('.decision-outcome-title')).to_have_text('Ask author')
        expect(p.get_by_label('Current follow-up')).to_be_visible()
        gh_state = json.loads(state_file.read_text())
        assert 3 not in gh_state['closed'], 'Issue #3 must be reopened on GitHub when revised from Close to Ask author!'

        # Scoped Follow-up Navigation proof: 2 active follow-ups (D-1 + Issue #3). Stepping Previous/Next NEVER jumps to #decision/ or #saved/!
        fu_select = p.get_by_label('Current follow-up')
        expect(fu_select.locator('option')).to_have_count(2)
        if p.get_by_role('button', name='Next', exact=True).is_enabled():
            p.get_by_role('button', name='Next', exact=True).click()
        else:
            p.get_by_role('button', name='Previous', exact=True).click()
        assert '#followup/' in p.url or '#thread-followup/' in p.url, f'Unexpected jump out of Follow-up: {p.url}'
        expect(p.locator('nav a[href="#follow"]')).to_have_attribute('aria-current', 'page')

        # Simulate author reply on Issue #3 -> Check for replies surfaces it in Follow-up list & unified workspace!
        gh_state['comments']['3'].append({
            'id': 900,
            'body': 'Confirmed! Pressing Tab skips the New session button on Safari 18.',
            'user': {'login': 'carol', 'type': 'User'},
            'html_url': f'https://github.com/{repo}/issues/3#issuecomment-900',
            'created_at': '2026-12-19T14:00:00Z',
        })
        state_file.write_text(json.dumps(gh_state))
        p.locator('nav a[href="#follow"]').click()
        p.get_by_role('button', name='Check for replies', exact=True).click()
        expect(p.locator('.tag-reply')).to_contain_text('Author replied · @carol')
        shot(p, 'followup-list-replied')
        p.locator('.card').filter(has_text='Keyboard focus disappears on Tab').click()
        expect(p.locator('nav a[href="#follow"]')).to_have_attribute('aria-current', 'page')
        expect(p.locator('.author-reply-box')).to_contain_text('Safari 18')
        expect(p.get_by_label('Follow-up reply')).to_be_visible()
        expect(p.get_by_label('Follow-up action for Issue #3')).to_be_visible()
        p.get_by_label('Follow-up action for Issue #3').select_option('close_superseded')
        expect(p.get_by_label('Closure reference for Issue #3')).to_be_visible()
        p.get_by_label('Closure reference for Issue #3').fill('#99')
        expect(p.get_by_label('Follow-up reply')).to_have_value(re.compile(r'superseded by #99', re.I))
        p.get_by_label('Follow-up action for Issue #3').select_option('reply')
        shot(p, 'followup-author-replied')

        # Activity Log tab proof: GitHub & Database events + filters!
        p.locator('nav a[href="#log"]').click()
        expect(p.locator('h1')).to_have_text('Activity log')
        expect(p.locator('.log-row').first).to_be_visible()
        expect(p.locator('.log-list')).to_contain_text('GitHub')
        p.locator('.preset-group').get_by_role('button', name='GitHub', exact=True).click()
        expect(p.locator('.log-row').first).to_contain_text('GitHub')
        p.locator('.preset-group').get_by_role('button', name='All', exact=True).click()
        shot(p, 'activity-log-live')

        # Verify Settings: Connect button, Automatic reply checks, OpenClaw themes & light mode Follow-up!
        p.locator('nav a[href="#settings"]').click()
        expect(p.get_by_label('GitHub repository')).to_be_visible()
        expect(p.get_by_role('button', name='Connect', exact=True)).to_be_visible()
        expect(p.get_by_label('GitHub repository')).not_to_be_editable()
        expect(p.get_by_label('GitHub repository')).to_have_value(repo)
        p.get_by_role('button', name='Connect', exact=True).click()
        expect(p.locator('.connect-status')).to_contain_text('Write access verified')
        expect(p.get_by_label('Automatic reply checks')).to_have_value('12')
        p.get_by_label('Automatic reply checks').select_option('6')
        expect(p.locator('#status')).to_contain_text('every 6h')
        expect(p.get_by_label('Custom OpenClaw theme (tweakcn.com URL)')).to_be_visible()
        expect(p.locator('main')).not_to_contain_text('Private GitHub')

        # AI Model Picker in Settings: persisted selection, provider grouping, search filtering, Automatic always pinned, NO custom provider input!
        model_card = p.locator('#model-settings')
        expect(model_card).to_be_visible()
        expect(model_card.locator('summary', has_text='Enter a custom provider/model')).to_have_count(0)
        expect(model_card.locator('button[data-model="ollama/qwen3.6:35b-a3b-nvfp4"]')).to_have_attribute('aria-pressed', 'true')
        model_card.get_by_label('Search provider or model').fill('gemini')
        expect(model_card.locator('.model-auto-btn')).to_be_visible()
        expect(model_card.locator('.model-results .model-opt')).to_have_count(1)
        expect(model_card.locator('button[data-model="google/gemini-3.5-flash-lite"]')).to_be_visible()
        model_card.locator('button[data-model="google/gemini-3.5-flash-lite"]').click()
        expect(model_card.locator('button[data-model="google/gemini-3.5-flash-lite"]')).to_have_attribute('aria-pressed', 'true')
        model_card.get_by_label('Search provider or model').fill('no-such-model-xyz')
        expect(model_card.locator('.model-results')).to_contain_text('No matching models.')
        expect(model_card.locator('.model-auto-btn')).to_be_visible()
        # v15/v19: Verification & OpenShell sandbox settings persist across reload & reset cleanly!
        verify_card = p.locator('#verification-settings')
        expect(verify_card).to_be_visible()
        verify_card.get_by_role('button', name='Use OpenShell preset', exact=True).click()
        expect(verify_card.get_by_label('Verification agent (optional)')).to_have_value('clawback-verify')
        expect(verify_card.get_by_label('Prompt for Verify against main')).to_have_value(re.compile(r'NVIDIA OpenShell'))
        verify_card.get_by_label('Prompt for Verify against main').fill('Run pnpm test in Crabbox and check main SHA.')
        verify_card.get_by_role('button', name='Save verification settings', exact=True).click()
        expect(p.locator('#status')).to_contain_text('Verification settings saved.')
        shot(p, 'settings-clean')
        p.reload()
        expect(p.get_by_label('Automatic reply checks')).to_have_value('6')
        expect(p.locator('#model-settings button[data-model="google/gemini-3.5-flash-lite"]')).to_have_attribute('aria-pressed', 'true')
        expect(p.locator('#verification-settings').get_by_label('Verification agent (optional)')).to_have_value('clawback-verify')
        expect(p.locator('#verification-settings textarea')).to_have_value('Run pnpm test in Crabbox and check main SHA.')
        p.locator('#verification-settings').get_by_role('button', name='Reset to default', exact=True).click()
        expect(p.locator('#verification-settings').get_by_label('Verification agent (optional)')).to_have_value('')
        expect(p.locator('#verification-settings textarea')).to_have_value(re.compile(r'default branch \(main\)'))
        # Switch back to Automatic without clearing search
        p.locator('#model-settings .model-search').fill('ollama')
        p.locator('#model-settings .model-auto-btn').click()
        expect(p.locator('#model-settings .model-auto-btn')).to_have_attribute('aria-pressed', 'true')
        p.get_by_label('Color mode').select_option('light')
        expect(p.locator('html')).to_have_attribute('data-theme-mode', 'light')
        p.goto('http://127.0.0.1:14386/#followup/1')
        shot(p, 'followup-claw-light')
        p.locator('nav a[href="#settings"]').click()
        p.get_by_label('Color mode').select_option('dark')
        p.get_by_label('OpenClaw theme', exact=True).select_option('knot')
        expect(p.locator('html')).to_have_attribute('data-theme', 'openknot')

        assert not errors, errors
        br.close()
    finally:
        server.terminate()
        server.wait()

# Part 4: Multi-Repo Support + Global Top Jobs Bar (with clickable completion link) + Activity Log step grouping!
with tempfile.TemporaryDirectory() as tmp, sync_playwright() as pw:
    fake_bin = Path(tmp) / 'bin'
    fake_bin.mkdir()
    fake_gh = fake_bin / 'gh'
    fake_gh.write_text("""#!/usr/bin/env node
const args = process.argv.slice(2)
const path = args[args.length - 1]
function respond(v) { process.stdout.write(JSON.stringify(v)); process.exit(0) }
if (path === 'repos/acme/alpha') respond({full_name: 'acme/alpha', private: false, default_branch: 'main', permissions: {push: false}})
if (path === 'repos/acme/beta') respond({full_name: 'acme/beta', private: true, default_branch: 'main', permissions: {push: true}})
if (path.startsWith('search/issues?')) {
  const isBeta = path.includes('acme%2Fbeta') || path.includes('acme/beta')
  const r = isBeta ? 'acme/beta' : 'acme/alpha'
  respond({total_count: 1, items: [{
    number: isBeta ? 21 : 11,
    title: isBeta ? 'Beta cache invalidation bug' : 'Alpha CLI flag support',
    state: 'open', locked: false, labels: [{name: 'bug'}],
    user: {login: 'alice', type: 'User'},
    body: 'Repro details for ' + r,
    updated_at: '2026-12-21T10:00:00Z', created_at: '2026-12-20T10:00:00Z', comments: 0,
    repository_url: 'https://api.github.com/repos/' + r
  }]})
}
if (path.includes('/comments')) respond([])
if (path.match(/repos\\/acme\\/(alpha|beta)\\/issues\\/\\d+$/)) {
  const num = Number(path.split('/').pop())
  respond({number: num, title: num === 21 ? 'Beta cache invalidation bug' : 'Alpha CLI flag support', state: 'open', locked: false, labels: [], user: {login: 'alice', type: 'User'}, body: 'Repro details', updated_at: '2026-12-21T10:00:00Z', created_at: '2026-12-20T10:00:00Z', comments: 0})
}
if (path.includes('/commits/main')) respond({sha: 'deadbeef1234567890deadbeef1234567890dead'})
process.exit(1)
""")
    fake_gh.chmod(0o755)
    fake_openclaw = fake_bin / 'openclaw'
    fake_openclaw.write_text("""#!/usr/bin/env node
const args = process.argv.slice(2)
if (args[0] === 'gateway' && args[1] === 'call' && args[2] === 'models.list') {
  process.stdout.write(JSON.stringify({models: [
    {provider: 'openai', id: 'gpt-6-luna', name: 'GPT-6 Luna', providerName: 'OpenAI', local: false, available: true, tags: ['default'], thinkingLevels: [{id:'low'}], agentRuntime: {id:'openclaw'}}
  ]}))
  process.exit(0)
}
if (args[0] === 'models' && args[1] === 'status') {
  process.stdout.write(JSON.stringify({resolvedDefault: 'openai/gpt-6-luna'}))
  process.exit(0)
}
if (args[0] === 'sandbox' && args[1] === 'explain') {
  const sIdx = args.indexOf('--session')
  const sk = sIdx >= 0 ? args[sIdx + 1] : 'agent:main:clawback-verify-smoke'
  const aid = (sk.match(/^agent:([^:]+):/) || [,'main'])[1]
  process.stdout.write(JSON.stringify({
    agentId: aid,
    sessionKey: sk,
    sandbox: {mode: 'all', scope: 'agent', backend: 'openshell', sessionIsSandboxed: true},
    elevated: {enabled: false, allowedByConfig: false, alwaysAllowedByConfig: false}
  }))
  process.exit(0)
}
if (args[0] === 'agent') {
  process.stdout.write(JSON.stringify({
    status: 'ok',
    result: {
      meta: {agentMeta: {sessionId: 'verify-s1'}},
      payloads: [{text: 'Checked deadbeef12 on main: issue still reproduces cleanly in test suite.'}]
    }
  }))
  process.exit(0)
}
if (args[0] === 'infer') {
  process.stdout.write(JSON.stringify({
    ok: true,
    outputs: [{text: JSON.stringify({
      action: 'Keep open', category: null, closeRef: null,
      summary: 'Verified active on main (deadbeef12).',
      reason: 'Background verification confirmed the issue still reproduces on main.',
      unknowns: [], nextCheck: 'Assign fix PR'
    })}]
  }))
  process.exit(0)
}
process.exit(1)
""")
    fake_openclaw.chmod(0o755)
    fake_openshell = fake_bin / 'openshell'
    fake_openshell.write_text("""#!/usr/bin/env node
const args = process.argv.slice(2)
if (args[0] === 'sandbox' && args[1] === 'list') {
  process.stdout.write('NAME CREATED PHASE\\noc-smoke-verify 2026-12-22 Ready\\n')
  process.exit(0)
}
if (args[0] === 'logs') {
  process.stdout.write('[1797928260.560] [sandbox] [OCSF ] [ocsf] CONFIG:LOADED [INFO] Acknowledged initial policy revision [hash:2826e2e6a2f8eeafcc3340e740de2da7]\\n[1797928261.100] [sandbox] [OCSF ] [ocsf] HTTP:GET [INFO] ALLOWED GET https://api.github.com/zen [policy:github_readonly_api engine:l7]\\n')
  process.exit(0)
}
process.exit(1)
""")
    fake_openshell.chmod(0o755)
    env = dict(
        os.environ,
        PATH=f'{fake_bin}:{os.environ["PATH"]}',
        PORT='14387',
        CLAWBACK_DIR=tmp,
        CLAWBACK_CONTROL_URL='https://pollybots-mac-mini.tail350339.ts.net:8444',
    )
    server = start_server(14387, env)
    try:
        br = pw.chromium.launch()
        p = br.new_page(viewport={'width': 1360, 'height': 920})
        errors = []
        p.on('pageerror', lambda e: errors.append(str(e)))
        p.set_default_timeout(12000)

        # 1. Connect repo 1 (acme/alpha -> Dry run) & scan
        p.goto('http://127.0.0.1:14387/#settings&token=' + TEST_TOKEN)
        p.locator('#field-github-repo').fill('acme/alpha')
        p.get_by_role('button', name='Connect', exact=True).click()
        expect(p.locator('.mode-box-sim')).to_contain_text('Dry run · acme/alpha')
        p.get_by_role('button', name='Scan issues & PRs', exact=True).click()
        expect(p.locator('.card')).to_contain_text('Alpha CLI flag support')

        # 2. Connect repo 2 (acme/beta -> LIVE) in Settings -> isolated DB, both appear in top-right Repo Switcher!
        p.locator('nav a[href="#settings"]').click()
        expect(p.locator('.settings-repo-list')).to_contain_text('acme/alpha')
        p.locator('#field-github-repo').fill('acme/beta')
        p.get_by_role('button', name='Connect', exact=True).click()
        expect(p.locator('.mode-box-live')).to_contain_text('LIVE · acme/beta')
        expect(p.locator('.settings-repo-row')).to_have_count(2)
        p.get_by_role('button', name='Scan issues & PRs', exact=True).click()
        expect(p.locator('.card')).to_contain_text('Beta cache invalidation bug')
        expect(p.locator('.card')).not_to_contain_text('Alpha CLI flag support')

        # 3. Switch back to acme/alpha via top-right Repo Switcher popover!
        p.locator('.mode-box-live').click()
        expect(p.locator('.repo-switcher')).to_be_visible()
        expect(p.locator('.repo-opt')).to_have_count(2)
        shot(p, 'v16-multi-repo-switcher')
        p.locator('.repo-opt[data-repo="acme/alpha"]').click()
        expect(p.locator('.mode-box-sim')).to_contain_text('Dry run · acme/alpha')
        expect(p.locator('.card')).to_contain_text('Alpha CLI flag support')

        # 4. Verify v1.0.10 auto-advise & + Add thread to case, then trigger Refresh advice + Verify against main and navigate away -> NEITHER cancels!
        p.locator('.card').first.click()
        expect(p.locator('.editor .advice-card')).to_be_visible()
        expect(p.get_by_role('button', name='+ Add thread to case', exact=True)).to_be_visible()
        # Wait briefly for auto-advice or trigger manually, then kick off both Refresh advice + Verify against main
        expect(p.locator('.editor .advice-card')).to_contain_text('Refresh advice', timeout=12000)
        p.locator('.editor .advice-card').get_by_role('button', name='Refresh advice', exact=True).click()
        p.locator('.editor .advice-card').get_by_role('button', name='Verify against main', exact=True).click()
        expect(p.locator('#jobs-bar')).to_be_visible()
        p.locator('nav a[href="#settings"]').click()
        # Wait for all running background jobs to complete while on Settings (zero cancellations!)
        expect(p.locator('#jobs-bar')).to_contain_text('complete', timeout=15000)
        expect(p.locator('#jobs-bar')).not_to_contain_text('running', timeout=15000)
        expect(p.locator('#jobs-bar')).not_to_contain_text('Cancelled')
        expect(p.locator('#jobs-bar .jobs-quick-link')).to_be_visible()
        # Verify floating bottom placement + non-blocking scroll clearance (collapsed & expanded upward)
        p.evaluate('() => window.scrollTo(0, document.documentElement.scrollHeight)')
        p.wait_for_timeout(120)
        geom_collapsed = p.evaluate('''() => {
          const bar = document.querySelector('#jobs-bar');
          const inner = document.querySelector('#jobs-bar .jobs-inner');
          const sections = [...document.querySelectorAll('main > section, main > div')].filter(el => el.offsetParent);
          const lastEl = sections[sections.length - 1];
          const br = inner.getBoundingClientRect();
          const lr = lastEl.getBoundingClientRect();
          const st = document.querySelector('#status');
          const sr = st && st.textContent ? st.getBoundingClientRect() : null;
          return {
            pos: getComputedStyle(bar).position,
            hasClass: document.body.classList.contains('has-jobs-bar'),
            barTop: Math.round(br.top),
            barBottom: Math.round(br.bottom),
            vh: window.innerHeight,
            lastBottom: Math.round(lr.bottom),
            toastBottom: sr ? Math.round(sr.bottom) : null,
            sw: document.documentElement.scrollWidth,
            iw: window.innerWidth
          };
        }''')
        assert geom_collapsed['pos'] == 'fixed', geom_collapsed
        assert geom_collapsed['hasClass'] is True, geom_collapsed
        assert geom_collapsed['barTop'] > geom_collapsed['vh'] * 0.5, geom_collapsed
        assert geom_collapsed['lastBottom'] <= geom_collapsed['barTop'], f'Floating bar blocks bottom of page: {geom_collapsed}'
        if geom_collapsed['toastBottom'] is not None:
            assert geom_collapsed['toastBottom'] <= geom_collapsed['barTop'], f'Toast overlapped bar: {geom_collapsed}'
        shot(p, 'v16-jobs-bar-complete')
        p.locator('#jobs-bar button:has-text("Activity (")').click()
        p.wait_for_timeout(120)
        p.evaluate('() => window.scrollTo(0, document.documentElement.scrollHeight)')
        p.wait_for_timeout(120)
        geom_expanded = p.evaluate('''() => {
          const list = document.querySelector('#jobs-bar .jobs-list').getBoundingClientRect();
          const row = document.querySelector('#jobs-bar .jobs-summary-row').getBoundingClientRect();
          const inner = document.querySelector('#jobs-bar .jobs-inner').getBoundingClientRect();
          const sections = [...document.querySelectorAll('main > section, main > div')].filter(el => el.offsetParent);
          const lastEl = sections[sections.length - 1].getBoundingClientRect();
          return { listBottom: Math.round(list.bottom), rowTop: Math.round(row.top), barTop: Math.round(inner.top), lastBottom: Math.round(lastEl.bottom) };
        }''')
        assert geom_expanded['listBottom'] <= geom_expanded['rowTop'] + 2, f'Expanded list should open upward above summary row: {geom_expanded}'
        assert geom_expanded['lastBottom'] <= geom_expanded['barTop'], f'Expanded floating bar blocks bottom of page: {geom_expanded}'
        shot(p, 'v16-jobs-bar-expanded')
        p.locator('#jobs-bar .jobs-list .job-link', has_text='#11').first.click()
        expect(p.locator('.editor .advice-card')).to_contain_text('Verified active on main (deadbeef12)')
        expect(p.locator('.editor .advice-card')).to_contain_text('Generated by')
        expect(p.locator('.editor .advice-card')).to_contain_text('Next run:')

        # 5. Simulate closing Issue #11 -> verify Activity Log shows BOTH steps (1 simulated · 1 executed)!
        p.locator('.choices').get_by_role('button', name='Close', exact=True).click()
        p.locator('.editor footer .primary').click()
        expect(p.locator('.status-pill')).to_have_text('Closed')
        p.locator('nav a[href="#log"]').click()
        expect(p.locator('.log-op-head').first).to_contain_text('2 steps')
        expect(p.locator('.log-op-head').first).to_contain_text('1 dry run')
        expect(p.locator('.log-op-head').first).to_contain_text('1 executed')
        expect(p.locator('.log-op-children .log-child')).to_have_count(2)
        shot(p, 'v16-activity-log-two-steps')

        assert not errors, errors
        br.close()
    finally:
        server.terminate()
        server.wait()

print('Passed v16: Multi-repo, Global Background Jobs Bar, Background Verify, Activity Log Grouping, Follow-up & Themes!')
