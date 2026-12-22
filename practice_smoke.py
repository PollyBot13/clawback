"""Local practice and human-choice walkthrough. No GitHub or model requests."""
import json, os, subprocess, tempfile, time, urllib.request
from pathlib import Path
from playwright.sync_api import sync_playwright,expect

root=Path(os.environ.get('PLUGIN_ROOT','template/plugin')).resolve()
port=14352
token='b1c2d3e4f5a60718293a4b5c6d7e8f90b1c2d3e4f5a60718'
url=f'http://127.0.0.1:{port}'
def start():
    server=subprocess.Popen(['node',str(root/'portal.js')],env=dict(os.environ,PORT=str(port),CLAWBACK_DIR=tmp,CLAWBACK_ENABLE_FIXTURE_ROUTES='1',CLAWBACK_PORTAL_TOKEN=token))
    for _ in range(60):
        assert server.poll() is None
        try:
            urllib.request.urlopen(url+'/health').close()
            return server
        except OSError:time.sleep(.1)
    server.terminate()
    raise TimeoutError('No desk')
def state(prefix=''):
    req=urllib.request.Request(url+prefix+'/queue',headers={'Authorization':'Bearer '+token})
    with urllib.request.urlopen(req) as f:return json.load(f)
def click(p,text):p.get_by_text(text,exact=True).first.click()
def title(p,value):expect(p.locator('h1')).to_contain_text(value)
def shot(p,name):
    assert p.evaluate('document.documentElement.scrollWidth <= innerWidth'),name
    if os.getenv('SHOT_DIR'):p.screenshot(path=os.environ['SHOT_DIR']+'/'+name+'.png',full_page=True)

with tempfile.TemporaryDirectory() as tmp,sync_playwright() as pw:
    server=start()
    try:
        browser=pw.chromium.launch()
        p=browser.new_page(viewport={'width':1360,'height':940})
        q=browser.new_page(viewport={'width':360,'height':780})
        errors=[]
        for page in [p,q]:
            page.set_default_timeout(4000)
            page.on('pageerror',lambda e: errors.append(str(e)))
        p.goto(url+'/practice/#home&token='+token)
        title(p,'invoice downloads')
        shot(p,'practice')
        data=state('/practice')
        assert len(data['groupHistory'])==len(data['groups'])==2
        p.locator('input[name=plan]').nth(1).check()
        p.locator('.impact-row summary').first.click()
        reply=p.get_by_label('Unsent reply for Issue #11')
        reply.fill('What happens to ID 0012?')
        click(p,'Next')
        title(p,'timed-out')
        click(p,'Previous')
        title(p,'invoice downloads')
        expect(p.locator('input[name=plan]').nth(1)).to_be_checked()
        p.locator('.impact-row summary').first.click()
        expect(reply).to_have_value('What happens to ID 0012?')
        click(p,'Save draft')
        expect(p.locator('#status')).to_contain_text('draft saved')
        click(p,'Decisions')
        expect(p.locator('.card')).to_have_count(2)
        p.locator('.card').first.click()
        title(p,'timed-out')
        click(p,'Next')
        title(p,'invoice downloads')
        p.go_back()
        title(p,'timed-out')
        click(p,'Follow-up')
        expect(p.locator('.card')).to_have_count(2)
        server.terminate();server.wait()
        server=start()
        q.goto(url+'/practice/#home&token='+token)
        title(q,'invoice downloads')
        expect(q.locator('input[name=plan]').nth(1)).to_be_checked()
        q.locator('.impact-row summary').first.click()
        expect(q.get_by_label('Unsent reply for Issue #11')).to_have_value('What happens to ID 0012?')
        q.get_by_label('Current case').select_option(index=1)
        title(q,'timed-out')
        shot(q,'practice-phone')
        expect(q.get_by_label('Action for Issue #23')).to_have_value('Untouched')
        q.get_by_label('Action for Issue #23').select_option('Close')
        q.get_by_label('Reason for Issue #23').fill('Keep this issue open.')
        expect(q.locator('.decision .guard').last).to_contain_text('wording conflicts')
        expect(q.locator('.decision footer .primary')).to_be_enabled()
        q.locator('.decision footer .primary').click()
        # Lands in Follow-up with scoped Current follow-up picker (never jumps to #saved/)
        expect(q.get_by_label('Current follow-up')).to_be_visible()
        expect(q.locator('main')).to_contain_text('D-3')
        expect(q.locator('main')).to_contain_text('Accessibility')
        shot(q,'practice-saved')
        q.get_by_role('button',name='Next',exact=True).click()
        assert '#followup/' in q.url, q.url
        q.get_by_role('link',name='Decision record →').click()
        expect(q.get_by_label('Current decision')).to_be_visible()
        q.get_by_label('Current decision').select_option(index=2)
        title(q,'invoice downloads')
        q.get_by_role('link',name='Edit the current practice plan').click()
        title(q,'invoice downloads')
        expect(q.get_by_label('Current case')).to_be_visible()
        assert len(state('/practice')['groupHistory'])==3
        assert not state()['groupHistory']
        assert not state('/example')['groupHistory']
        p.goto(url+'/example/#home&token='+token)
        p.get_by_label('Action for PR #4').select_option('Review')
        p.locator('.impact-row summary').nth(3).click()
        p.get_by_label('Unsent reply for PR #4').fill('We are closing this today.')
        expect(p.locator('.decision .guard')).to_contain_text('wording conflicts')
        p.locator('.decision footer .primary').click()
        expect(p.locator('main')).to_contain_text('D-1')
        click(p,'Inbox')
        p.locator('.card').first.click()
        click(p,'Close')
        p.get_by_label('Closure reason').select_option('Fixed on main')
        p.get_by_label('Rationale').fill('Still broken.')
        click(p,'Apply closure plan')
        expect(p.locator('.decision-outcome-title')).to_contain_text('Fixed on main')
        expect(p.locator('main')).to_contain_text('conflicts')
        assert not state()['history'] and not state()['groupHistory']
        assert not errors,errors
        print('Passed: 2 seeded decisions, both pickers, back/next, edit isolation, restart, phone, exceptions, conflict saves, separate registers.')
        browser.close()
    finally:
        server.terminate();server.wait()
