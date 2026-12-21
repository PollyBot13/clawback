"""Run after loading a two-issue preview. All mutations use a temporary copy."""
import os, sqlite3, subprocess, tempfile, time, urllib.request
from playwright.sync_api import sync_playwright
with tempfile.TemporaryDirectory() as tmp,sync_playwright() as pw:
    with sqlite3.connect('file:.data/clawback/queue.sqlite?mode=ro',uri=True) as src, sqlite3.connect(tmp+'/queue.sqlite') as dest:
        src.backup(dest)
    s=subprocess.Popen(['node','template/plugin/portal.js'],env=dict(os.environ,PORT='14320',PUBLIC_URL='https://desk.example:8443/',CLAWBACK_DIR=tmp))
    url='http://127.0.0.1:14320'
    try:
        for i in range(50):
            assert s.poll() is None
            try: urllib.request.urlopen(url).close();break
            except OSError: time.sleep(.1)
        import http.client
        def probe(host,origin=None):
            conn=http.client.HTTPConnection('127.0.0.1',14320,timeout=3)
            try:
                headers={'Host':host,'Content-Type':'application/json'}
                if origin: headers['Origin']=origin
                conn.request('POST' if origin else 'GET','/unknown' if origin else '/queue',b'{}',headers)
                return conn.getresponse().status
            finally: conn.close()
        assert probe('localhost:14320')==200
        assert probe('localhost:14321')==403
        assert probe('foreign.example:14320')==403
        assert probe('localhost:14320','https://foreign.example')==403
        assert probe('localhost:14320','https://desk.example:8443')==404
        browser=pw.chromium.launch()
        p=browser.new_page(viewport={'width':360,'height':740})
        q=browser.new_page()
        def layout():
            assert p.evaluate('document.documentElement.scrollWidth<=innerWidth')
        for page in [p,q]:
            page.goto(url)
            page.locator('.card').first.click()
            page.get_by_label('Rationale').wait_for()
        layout()
        p.locator('summary').click();layout()
        p.get_by_label('Rationale').fill('Review with keyboard users.')
        p.get_by_role('button',name='Save draft').click()
        p.locator('.card').first.wait_for()
        q.get_by_role('button',name='Save draft').click()
        q.get_by_text('Decision changed.',exact=False).wait_for()
        q.reload()
        assert q.get_by_label('Rationale').input_value()=='Review with keyboard users.'
        p.locator('.card').first.click()
        p.get_by_text('Review decision').click();layout()
        p.get_by_text('Edit',exact=True).click()
        p.get_by_text('Review decision').click()
        p.get_by_text('Confirm locally').click()
        p.locator('.card').first.wait_for()
        p.get_by_text('History',exact=True).click()
        p.locator('.card').first.click()
        p.get_by_text('LOCAL DECISION').wait_for()
        p.get_by_text('Settings',exact=True).click()
        p.get_by_label('Open issues').select_option('active');layout()
        p.go_back();p.get_by_text('LOCAL DECISION').wait_for()
        print('Mobile, history, stale edit and cross-browser handoff passed')
        browser.close()
    finally:s.terminate();s.wait()
