"""Portal: separate registers, off-page edits, oversized requests, stale tabs and restore."""
import json, os, subprocess, tempfile, time, urllib.request
from pathlib import Path
from playwright.sync_api import sync_playwright,expect

root=Path(os.environ.get('PLUGIN_ROOT','template/plugin')).resolve()
port=14326
url=f'http://127.0.0.1:{port}'
seed="""
import {desk} from './queue.js'
const db=desk(process.env.CLAWBACK_DIR)
const items=[]
const repo='test/desk'
for(let page=1;page<=51;page++){
  const found=await db.load({repo,startPage:page,limit:10,includePRs:true},async path=>{
    if(path.startsWith('search/')){
      const start=(Number(new URLSearchParams(path.split('?')[1]).get('page'))-1)*10
      return {total_count:501,items:Array.from({length:Math.min(10,501-start)},(_,i)=>{
        const number=start+i+1
        return {number,title:'Data export '+number,body:'Public report '+number,labels:[],state:'open',
          locked:number===501,pull_request:number%2===0?{}:undefined,created_at:'2026-01-01',updated_at:'2026-12-01'}
      })}
    }
    const number=Number(path.split('/').pop())
    return {number,state:'open',head:{sha:'a'.repeat(40)},base:{sha:'b'.repeat(40),repo:{full_name:repo}}}
  })
  for(const row of found.inbox)items.push({key:row.packet.key,version:row.version,scope:'member',reason:'The report addresses the choice of export format.'})
}
db.joinCase({question:'Should exports be opt-in?',answer:'Keep exports opt-in',items})
db.close()
"""
def start():
    server=subprocess.Popen(['node',str(root/'portal.js')],env=dict(os.environ,PORT=str(port),CLAWBACK_DIR=tmp))
    for _ in range(60):
        assert server.poll() is None
        try:
            urllib.request.urlopen(url).close()
            return server
        except OSError:time.sleep(.1)
    server.terminate()
    raise TimeoutError('No desk')
def state(prefix=''):
    with urllib.request.urlopen(url+prefix+'/queue') as f:return json.load(f)
def shot(name):
    assert p.evaluate('document.documentElement.scrollWidth <= innerWidth')
    if os.getenv('SHOT_DIR'):p.screenshot(path=os.environ['SHOT_DIR']+'/'+name+'.png',full_page=True)

with tempfile.TemporaryDirectory() as tmp,sync_playwright() as pw:
    subprocess.run(['node','--input-type=module','-e',seed],cwd=root,env=dict(os.environ,CLAWBACK_DIR=tmp),check=True)
    server=start()
    try:
        browser=pw.chromium.launch()
        p=browser.new_page(viewport={'width':1360,'height':940})
        q=browser.new_page(viewport={'width':360,'height':740})
        errors=[]
        for page in [p,q]:
            page.set_default_timeout(4500)
            page.on('pageerror',lambda e: errors.append(str(e)))
        p.goto(url+'/example/#home')
        p.get_by_label('Action for PR #4').select_option('Review')
        expect(p.get_by_text('Save · 4 closures · 1 review',exact=True)).to_be_enabled()
        shot('example')
        p.locator('.impact-row summary').nth(3).click()
        reply=p.get_by_label('Unsent reply for PR #4')
        reply.fill('We are closing this today.')
        expect(p.get_by_text('Save · 4 closures · 1 review',exact=True)).to_be_disabled()
        reply.fill('Please check contrast on the dark theme.')
        p.get_by_label('Ask for evidence',exact=True).check()
        p.locator('input[name=plan]').first.check()
        p.locator('.impact-row summary').nth(3).click()
        expect(reply).to_have_value('Please check contrast on the dark theme.')
        p.get_by_text('Next',exact=True).click()
        expect(p.locator('h1')).to_contain_text('Keyboard focus')
        p.get_by_text('Previous',exact=True).click()
        expect(p.get_by_label('Action for PR #4')).to_have_value('Review')
        p.get_by_text('Save · 4 closures · 1 review',exact=True).click()
        expect(p.locator('main')).to_contain_text('D-1')
        assert state('/example')['groupHistory'][0]['plan']['rows'][3]['reply']=='Please check contrast on the dark theme.'
        assert not state()['groupHistory']
        for page in [p,q]:page.goto(url)
        expect(p.locator('.impact-row')).to_have_count(12)
        p.get_by_label('Action for Issue #1',exact=True).select_option('Ask')
        p.locator('.rows').get_by_text('More',exact=True).click()
        p.get_by_label('Action for PR #24',exact=True).select_option('Review')
        search=p.get_by_label('Search impact')
        search.fill('#500')
        p.get_by_label('Action for PR #500').select_option('Review')
        p.locator('.impact-row summary').click()
        p.get_by_label('Unsent reply for PR #500').fill('Please check the last export. '+'x'*2300)
        search.fill('#501')
        expect(p.locator('.locked')).to_have_text('No change')
        expect(p.locator('.impact-row select')).to_have_count(0)
        search.fill('')
        p.get_by_label('Filter impact').select_option(label='Changed')
        expect(p.locator('.impact-row')).to_have_count(3)
        shot('large')
        p.get_by_text('Save draft',exact=True).click()
        expect(p.locator('#status')).to_contain_text('draft saved')
        q.get_by_text('Save draft',exact=True).click()
        expect(q.locator('#status')).to_contain_text('Case changed')
        server.terminate();server.wait()
        server=start()
        q.reload()
        q.get_by_label('Search impact').fill('#500')
        expect(q.get_by_label('Action for PR #500')).to_have_value('Review')
        shot('large-mobile')
        with q.expect_request('**/case/record') as fired:
            q.get_by_text('Save · 2 reviews · 1 question · 497 kept open',exact=True).click()
        expect(q.locator('main')).to_contain_text('D-1')
        q.get_by_label('Search saved threads').fill('#500')
        q.get_by_text('PR #500 · Request review',exact=True).click()
        expect(q.locator('main')).to_contain_text('Please check the last export.')
        q.get_by_text('Decisions',exact=True).click()
        q.get_by_label('Find by issue').fill('#501')
        expect(q.locator('.card')).to_have_count(1)
        result=state()
        assert len(result['groupHistory'])==1 and not result['history']
        entry=result['groupHistory'][0]
        rows=entry['plan']['rows']
        assert len(rows)==501 and len(entry['pending'])==500
        assert [r['action'] for r in (rows[0],rows[23],rows[499],rows[500])]==['Ask','Review','Review','Untouched']
        assert result['inbox'][0]['packet']['id']==501
        assert not errors,errors
        print('Passed: 6-thread example; 51 scans, 501 rows, 500 pending, one protected; restart, filters, stale edit; POST bytes',len(fired.value.post_data_buffer))
        browser.close()
    finally:
        server.terminate();server.wait()
