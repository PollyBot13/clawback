"""Opt-in: gh GETs in the fictional sandbox + local inference. No GitHub writes."""
import os, subprocess, tempfile, time, urllib.request, json
from pathlib import Path
from playwright.sync_api import sync_playwright,expect

root=Path(os.environ.get('PLUGIN_ROOT','template/plugin'))
repo='PollyBot13/clawback-sandbox'
url='http://127.0.0.1:14372'
policy='Remember each user’s last format. On the first download ask them to choose CSV or JSON. Keep both formats available.'
def shot(p,name):
    assert p.evaluate('document.documentElement.scrollWidth <= innerWidth'),name
    if 'SHOT_DIR' in os.environ:
        p.screenshot(path=str(Path(os.environ['SHOT_DIR'])/(name+'.png')),full_page=True)

def start():
    server=subprocess.Popen(['node',str(root/'portal.js')],env=env)
    for _ in range(150):
        assert server.poll() is None
        try:
            urllib.request.urlopen(url,timeout=1).close()
            return server
        except OSError:
            time.sleep(.1)
    server.terminate()
    server.wait()
    raise TimeoutError('No desk')

def state():
    return json.load(urllib.request.urlopen(url+'/queue'))

def click(p,label):
    p.get_by_text(label,exact=True).click()

with tempfile.TemporaryDirectory() as tmp,sync_playwright() as pw:
    env=dict(os.environ,PORT='14372',CLAWBACK_DIR=tmp,CLAWBACK_PRIVATE_REPO=repo)
    server=start()
    try:
        browser=pw.chromium.launch()
        p=browser.new_page(viewport={'width':1330,'height':920})
        q=browser.new_page(viewport={'width':390,'height':844},has_touch=True)
        errors=[]
        for page in [p,q]:
            page.on('pageerror',lambda e: errors.append(str(e)))
            page.set_default_timeout(12000)
        p.goto(url)
        expect(p.get_by_label('GitHub repository')).to_have_value(repo)
        assert not p.get_by_label('GitHub repository').is_editable()
        click(p,'Scan issues')
        expect(p.locator('.list .card')).to_have_count(10,timeout=20000)
        shot(p,'private-inbox')
        click(p,'Group manually')
        p.get_by_label('Shared question').fill('Which format should invoice downloads use by default?')
        p.get_by_label('Proposed answer').fill('Default to CSV and offer JSON')
        for n,why in [(7,'Spreadsheet access'),(8,'Preserving leading zeroes'),(9,'The patch removes CSV')]:
            p.get_by_label('Scope for #'+str(n),exact=True).select_option('member')
            p.get_by_label('Explain the scope of #'+str(n),exact=True).fill(why)
        click(p,'Preview shared case')
        expect(p.locator('.impact-row')).to_have_count(3)
        p.locator('.impact-row summary').first.click()
        reply=p.get_by_label('Unsent reply for Issue #7')
        reply.fill('Manual note, leave intact.')
        click(p,'+ Try your own policy')
        f=p.get_by_label('Proposed policy')
        f.fill(policy)
        p.route('**/case/evaluate',lambda r:r.fulfill(status=503),times=1)
        click(p,'Evaluate my policy')
        expect(p.locator('.policy-editor .run .note')).to_contain_text('Reconnect')
        expect(f).to_have_value(policy)
        expect(reply).to_have_value('Manual note, leave intact.')
        shot(p,'policy-retry')
        click(p,'Evaluate my policy')
        expect(p.locator('.policy-editor .run .note')).to_contain_text('Checking',timeout=20000)
        shot(p,'policy-loading')
        p.wait_for_function("""() => document.querySelector('.policy-advice') ||
          !document.querySelector('.policy-editor .run button').disabled""",timeout=600000)
        assert p.locator('.policy-advice').count(),p.locator('.policy-editor .run').inner_text()
        print(p.locator('.policy-advice').inner_text(),flush=True)
        shot(p,'policy-result')
        st=state()
        assert not st['groupHistory'] and not st['groups'][0].get('draft')
        option=st['groups'][0]['plans'][-1]
        assert option['label']==policy and len(option['evaluation']['patches'])==1
        assert option['evaluation']['patches'][0]['id']==9
        for row in option['rows']:
            print(row,flush=True)
            assert all(row[k] for k in ('reply','reason','next','action'))
        p.locator('.policy-advice summary').first.click()
        expect(p.locator('.policy-advice')).to_contain_text('PR #9')
        p.locator('input[name=plan][value="0"]').check()
        p.locator('.impact-row summary').first.click()
        expect(reply).to_have_value('Manual note, leave intact.')
        p.locator('input[name=plan][value="2"]').check()
        first_row=p.locator('.impact-row').first
        first_row.locator('summary').click()
        expect(first_row.locator('.row-reply-box textarea').first).to_have_value(option['rows'][0]['reply'])
        edit='Would a choice of CSV or JSON on the first download suit your spreadsheet workflow?'
        first_row.locator('.row-reply-box textarea').first.fill(edit)
        click(p,'Save draft')
        expect(p.locator('#status')).to_contain_text('draft saved')
        server.terminate();server.wait()
        server=start()
        q.goto(url)
        expect(q.locator('.policy-advice')).to_be_visible()
        expect(q.locator('input[name=plan][value="2"]')).to_be_checked()
        q.locator('.impact-row').first.locator('summary').click()
        expect(q.locator('.impact-row').first.locator('.row-reply-box textarea').first).to_have_value(edit)
        shot(q,'policy-phone')
        q.locator('.decision footer .primary').tap()
        expect(q.locator('main')).to_contain_text('D-1')
        expect(q.locator('.recorded-answer')).to_have_text(policy)
        shot(q,'policy-saved')
        click(q,'Follow-up')
        q.locator('.card').first.tap()
        expect(q.locator('.recorded-answer')).to_have_text(policy)
        entry=state()['groupHistory'][0]
        assert len(entry['pending'])==3 and entry['plan']['rows'][0]['reply']==edit
        assert entry['plan']['answer']==policy
        assert not errors,errors
        print('Passed private intake, manual case, failure recovery, live policy, isolation, draft, restart, phone save, follow-up')
        browser.close()
    finally:
        if server.poll() is None:server.terminate();server.wait()
