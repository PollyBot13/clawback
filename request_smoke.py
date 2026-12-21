"""Opt-in: read the three private retry fixtures. No writes outside a temporary desk."""
import json, os, subprocess, tempfile, time, urllib.request
from pathlib import Path
from playwright.sync_api import sync_playwright,expect
root=Path(os.environ.get('PLUGIN_ROOT','template/plugin')).resolve()
repo='PollyBot13/clawback-sandbox'
url='http://127.0.0.1:14378'
control=os.environ.get('CLAWBACK_CONTROL_URL','http://127.0.0.1:18789/').rstrip('/')
policy='retry maximum 2 times with 10 minutes in between'
seed="""
import {desk} from './queue.js'
import {privateReader} from './private.js'
import {join} from 'node:path'
const repo=process.env.CLAWBACK_PRIVATE_REPO
const db=desk(join(process.env.CLAWBACK_DIR,'private',repo),{privateRepo:repo,reader:await privateReader(repo)})
for(const number of [10,11,12])await db.load({repo,number})
const items=db.list().inbox.map(({version,packet:p})=>({key:p.key,version,scope:p.id===12?'exception':'member',
  reason:p.id===12?'Reaching Retry with Tab is independent of the retry policy.':p.id===11?'The patch retries timed-out jobs.':'The report asks about missed jobs.'}))
db.joinCase({question:'Should a timed-out job retry automatically?',answer:'Retry once with a stable job ID',items})
db.close()
"""
def state():return json.load(urllib.request.urlopen(url+'/queue'))
def shot(page,name):
    assert page.evaluate('document.documentElement.scrollWidth <= innerWidth'),name
    if 'SHOT_DIR' in os.environ:page.screenshot(path=str(Path(os.environ['SHOT_DIR'])/(name+'.png')),full_page=True)

with tempfile.TemporaryDirectory() as tmp,sync_playwright() as pw:
    env=dict(os.environ,PORT='14378',CLAWBACK_PRIVATE_REPO=repo,CLAWBACK_DIR=tmp,CLAWBACK_CONTROL_URL=control)
    subprocess.run(['node','--input-type=module','-e',seed],check=True,cwd=root,env=env)
    server=subprocess.Popen(['node',str(root/'portal.js')],env=env)
    try:
        for _ in range(120):
            assert server.poll() is None
            try:
                if state()['groups']:break
            except OSError:time.sleep(.1)
        browser=pw.chromium.launch()
        p=browser.new_page(viewport={'width':1360,'height':940})
        errors=[]
        p.on('pageerror',lambda e: errors.append(str(e)))
        p.set_default_timeout(6000)
        p.goto(url)
        expect(p.locator('.impact-row')).to_have_count(3)
        expect(p.locator('.case-threads')).to_contain_text('Issue #10')
        expect(p.locator('.case-threads')).to_contain_text('PR #11')
        expect(p.locator('.separate-box').get_by_role('button',name='Work on PR for #12')).to_be_visible()
        p.get_by_text('+ Try your own policy').click()
        p.get_by_label('Proposed policy').fill(policy)
        p.get_by_role('button',name='Evaluate with OpenClaw').click()
        expect(p.locator('.policy-editor button').first).to_be_enabled(timeout=360000)
        assert p.locator('.policy-advice').count(),p.locator('.policy-editor .run').inner_text()
        assert not state()['groupHistory']
        row=p.locator('.impact-row').nth(1)
        select=row.locator('select')
        expect(select.locator('option[value="Ask"]')).to_have_text('Request changes')
        expect(p.locator('.impact-row').nth(2).locator('select')).to_have_value('Untouched')
        row.locator('summary').click()
        prop=row.locator('.row-reply-box')
        question=prop.locator('textarea').first
        if select.input_value()=='Ask':
            select.select_option('Review')
            expect(prop.get_by_text('Refining draft…')).to_have_count(0,timeout=180000)
            row.locator('summary').click()
            row.get_by_role('button',name='Reset PR #11').click()
        else:
            with p.expect_response('**/case/redraft') as resp:
                select.select_option('Ask')
            assert resp.value.ok
            expect(prop.get_by_text('Refining draft…')).to_have_count(0,timeout=180000)
            assert not prop.get_by_text('Retry',exact=True).count(),prop.inner_text()
        expect(prop.locator('textarea')).to_have_count(1)
        text=question.input_value()
        print('PR #11:',text,flush=True)
        assert 'align' not in text.lower() and 'you' in text.lower() and '?' in text
        assert ('2' in text or 'two' in text.lower()) and ('10' in text or 'ten' in text.lower())
        assert not p.get_by_text('Draft for this action').count()
        expect(p.locator('.decision footer .primary')).to_contain_text('1 change request')
        shot(p,'retry-desktop')
        for width in [600,390,320]:
            p.set_viewport_size({'width':width,'height':844})
            shot(p,'retry-'+str(width))
        question.fill('Would you try two retries ten minutes apart?')
        held=[]
        p.route('**/case/redraft',lambda r:held.append(r))
        other='Keep' if state()['groups'][0]['plans'][-1]['rows'][1]['action']!='Keep' else 'Review'
        with p.expect_request('**/case/redraft'):select.select_option(other)
        question.fill('Hand edit while generating')
        assert len(held)==1
        held[0].fulfill(status=200,content_type='application/x-ndjson',body=json.dumps({'result':{'key':repo.lower()+'#11','action':other,'reply':'Late answer'}})+'\n')
        expect(question).to_have_value('Hand edit while generating')
        select.select_option('Ask')
        expect(question).to_have_value('Would you try two retries ten minutes apart?')
        p.get_by_text('Save draft',exact=True).click()
        expect(p.locator('#status')).to_contain_text('draft saved')
        p.reload()
        expect(question).to_have_value('Would you try two retries ten minutes apart?')
        p.locator('.decision footer .primary').click()
        expect(p.locator('.recorded-answer')).to_have_text(policy)
        p.get_by_role('button',name='Work on PR',exact=False).click()
        expect(p.locator('.handoff')).to_have_count(1)
        brief=p.get_by_label('PR brief').input_value()
        assert repo+'/issues/12' in brief and policy not in brief and 'Tab skips' not in brief
        a=p.locator('.handoff a')
        assert a.get_attribute('href')==control+'/new'
        assert a.get_attribute('rel')=='noopener noreferrer'
        shot(p,'handoff')
        record=state()['groupHistory'][0]['plan']
        assert record['rows'][2]['action']=='Untouched' and record['rows'][1]['reply']=='Would you try two retries ten minutes apart?'
        assert not errors,errors
        print('Passed private policy, one-field request, edit isolation, saved #12 handoff')
    finally:
        server.terminate()
        server.wait()
