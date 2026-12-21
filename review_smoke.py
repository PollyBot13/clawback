"""Run with Playwright Chromium. Disposable register; GitHub responses are fixtures."""
import http.client, os, subprocess, tempfile, time, urllib.request
from pathlib import Path
from playwright.sync_api import sync_playwright,expect

fixture = """
const issue={number:1,title:'Screen reader repeats the selected item',state:'open',labels:[],body:'Selection is hard to follow. PR #25',updated_at:'2026-01-02',created_at:'2025-01-01'}
const second={...issue,title:'Optional batch jobs',number:2,body:'Allow deferred execution.'}
globalThis.fetch=async url=>{
  const path=new URL(url).pathname
  let value
  if(path==='/search/issues')value={items:[issue,second],total_count:2}
  else if(path.endsWith('/issues/1'))value=issue
  else if(path.endsWith('/issues/2'))value=second
  else if(path.endsWith('/pulls/25'))value={number:25,title:'Follow selection',body:'Closes #1',state:'open',user:{login:'tester'},changed_files:1,additions:1,deletions:1,base:{repo:{full_name:'test/desk'},ref:'main',sha:'b'.repeat(40)},head:{sha:'a'.repeat(40)}}
  else if(path.endsWith('/pulls/25/files'))value=[{filename:'src/select.test.ts',patch:'- old\\n+ new <script>alert()</script>',additions:1,deletions:1}]
  else throw Error('Unexpected request: '+path)
  return Response.json(value)
}
"""
port=14322
url=f'http://127.0.0.1:{port}'
root=Path(os.environ.get('PLUGIN_ROOT','template/plugin')).resolve()
def start():
    server=subprocess.Popen(['node','--import',str(path/'fixture.mjs'),str(root/'portal.js')],
        env=dict(os.environ,PORT=str(port),PUBLIC_URL='https://desk.example:8443/',CLAWBACK_DIR=tmp))
    for _ in range(60):
        assert server.poll() is None
        try:
            urllib.request.urlopen(url).close()
            return server
        except OSError: time.sleep(.1)
    server.terminate()
    raise TimeoutError('No desk')
def probe(host,origin=None):
    conn=http.client.HTTPConnection('127.0.0.1',port,timeout=3)
    try:
        headers={'Host':host,'Content-Type':'application/json'}
        if origin: headers['Origin']=origin
        conn.request('POST' if origin else 'GET','/unknown' if origin else '/queue',b'{}',headers)
        return conn.getresponse().status
    finally: conn.close()
def layout(page):
    assert page.evaluate('document.documentElement.scrollWidth <= innerWidth'),page.url
def click(text,page=None):
    (page or p).get_by_text(text,exact=True).first.click()
def shot(name):
    layout(p)
    if os.environ.get('SHOT_DIR'):p.screenshot(path=os.environ['SHOT_DIR']+'/'+name+'.png',full_page=True)

with tempfile.TemporaryDirectory() as tmp,sync_playwright() as pw:
    path=Path(tmp)
    (path/'fixture.mjs').write_text(fixture)
    server=start()
    try:
        assert probe('localhost:'+str(port))==200
        assert probe('localhost:14321')==403
        assert probe('other.example:'+str(port))==403
        assert probe('localhost:'+str(port),'https://other.example')==403
        assert probe('localhost:'+str(port),'https://desk.example:8443')==404
        browser=pw.chromium.launch()
        p=browser.new_page(viewport={'width':360,'height':740})
        q=browser.new_page(viewport={'width':1250,'height':850})
        errors=[]
        for page in [p,q]:
            page.set_default_timeout(4000)
            page.on('pageerror',lambda e: errors.append(str(e)))
        p.goto(url)
        p.get_by_label('GitHub repository').fill('test/desk')
        p.get_by_label('Open issues',exact=True).select_option('active')
        p.get_by_label('Threads per scan',exact=True).fill('2')
        p.get_by_label('Scan scope',exact=True).select_option('issues')
        click('Scan issues')
        expect(p.locator('.card')).to_have_count(2)
        p.locator('.card').first.click()
        expect(p.get_by_text('Propose closure',exact=True)).to_have_count(0)
        expect(p.get_by_text('Accessibility · Separate review')).to_be_visible()
        shot('issue')
        p.get_by_role('link',name='Review PR #25').press('Enter')
        p.get_by_label('Filter paths').fill('select')
        p.locator('.filelist summary').click()
        expect(p.locator('pre')).to_contain_text('<script>')
        expect(p.locator('pre script')).to_have_count(0)
        expect(p.get_by_text('Confirm locally')).to_have_count(0)
        click('Needs changes')
        p.get_by_label('Finding').fill('Selection is still announced twice.')
        p.get_by_label('Comment draft').fill('Please check a second arrow press.')
        click('Covers the need')
        expect(p.get_by_label('Finding')).not_to_have_value('Selection is still announced twice.')
        click('Needs changes')
        expect(p.get_by_label('Finding')).to_have_value('Selection is still announced twice.')
        shot('patch')
        q.goto(p.url)
        click('Needs changes',q)
        q.get_by_label('Finding').fill('Concurrent note.')
        click('Save draft')
        expect(p.locator('#status')).to_contain_text('Draft saved')
        click('Save draft',q)
        expect(q.locator('#status')).to_contain_text('Decision changed')
        server.terminate();server.wait()
        server=start()
        q.reload()
        expect(q.get_by_label('Finding')).to_have_value('Selection is still announced twice.')
        layout(q)
        click('Apply review of #25',q)
        expect(q.locator('h1')).to_contain_text('Screen reader repeats')
        expect(q.locator('.decision-outcome-title')).to_contain_text('Needs changes')
        click('Inbox')
        expect(p.locator('h1')).to_have_text('1 issue to review')
        expect(p.locator('.card')).to_have_count(1)
        expect(p.locator('main')).not_to_contain_text('Screen reader')
        shot('inbox')
        p.locator('.card').click()
        click('Keep open')
        p.get_by_label('Rationale').fill('We need design agreement.')
        click('Close')
        select=p.get_by_label('Closure reason')
        expect(select).to_have_value('Not planned')
        select.select_option('Fixed on main')
        p.get_by_label('Rationale').fill('Checked the feature.')
        select.select_option('Not planned')
        expect(p.get_by_label('Rationale')).not_to_have_value('Checked the feature.')
        p.get_by_label('Rationale').fill('This project supports synchronous jobs only.')
        p.get_by_label('Comment draft').fill('Thanks. Deferred execution is outside the scope of this project.')
        click('Keep open')
        expect(p.get_by_label('Rationale')).to_have_value('We need design agreement.')
        click('Close')
        expect(p.get_by_label('Rationale')).to_have_value('This project supports synchronous jobs only.')
        shot('closure')
        click('Apply closure plan')
        expect(p.locator('h1')).to_contain_text('Optional batch jobs')
        expect(p.locator('.decision-outcome-title')).to_contain_text('Not planned')
        click('Inbox')
        expect(p.locator('h1')).to_have_text('Inbox clear')
        expect(p.locator('.card')).to_have_count(0)
        click('Follow-up')
        expect(p.locator('.card')).to_have_count(2)
        click('Decisions')
        p.get_by_label('Find by issue').fill('#25')
        expect(p.locator('.card')).to_have_count(1)
        p.locator('.card').click()
        expect(p.get_by_text('Please check a second arrow press.')).to_be_visible()
        click('Settings')
        expect(p.get_by_label('Open issues',exact=True)).to_have_value('active')
        p.go_back()
        expect(p.locator('h1')).to_contain_text('Screen reader repeats')
        expect(p.locator('.decision-outcome-title')).to_contain_text('Needs changes')
        assert not errors,errors
        print('Passed: mobile & desktop, patch, draft handoff, restart, stale tab, queue, separate rationales, closure draft, follow-up, history, proxy guards')
        browser.close()
    finally:
        server.terminate();server.wait()
