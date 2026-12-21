"""Run from the project directory. LIVE=1 adds real GitHub and OpenClaw calls."""
import os,subprocess,tempfile,time,urllib.request,shutil,pathlib
from playwright.sync_api import sync_playwright
url='http://127.0.0.1:14318'
with tempfile.TemporaryDirectory() as tmp,sync_playwright() as pw:
    root=pathlib.Path(tmp)
    for f in pathlib.Path('.').iterdir():
        if f.suffix in ['.js','.css','.html','.json']: shutil.copy(f,root)
    env=dict(os.environ,PORT='14318',CLAWBACK_DB=tmp+'/test.sqlite')
    errors=[]
    def start():
        s=subprocess.Popen(['node','server.js'],env=env,cwd=tmp)
        for i in range(50):
            assert s.poll() is None
            try:
                urllib.request.urlopen(url).close()
                return s
            except OSError: time.sleep(.1)
        raise RuntimeError('No server')
    def reopen(path=''):
        global browser,p
        if browser:browser.close()
        browser=pw.chromium.launch_persistent_context(tmp+'/profile',viewport={'width':1280,'height':900})
        p=browser.pages[0]
        p.set_default_timeout(5000)
        p.on('pageerror',lambda e: errors.append(str(e)))
        p.goto(url+path)
    def click(label): p.get_by_role('button',name=label,exact=True).click()
    def see(label): p.get_by_text(label,exact=True).first.wait_for()
    def review():p.locator('button.primary').click()
    def layout():
        for width in [320,375,768,820,1280]:
            p.set_viewport_size({'width':width,'height':850})
            assert p.evaluate('document.documentElement.scrollWidth <= innerWidth'),width
    browser=None
    s=start()
    try:
        reopen()
        see('Try the sandbox');layout()
        p.route('**/models',lambda route:route.fulfill(json=[]))
        click('Set up GitHub or OpenClaw')
        see('No models found. Start Ollama with a chat model installed, then reopen Settings.')
        p.unroute('**/models')
        p.route('**/sample',lambda route:route.fulfill(status=404,body='Repository not found.'))
        p.locator('input[type=text]').fill('example/missing')
        click('Save settings');see('Repository not found. Settings unchanged.')
        p.unroute('**/sample')

        p.locator('input[type=text]').fill('invalid')
        click('Save settings');see('Enter owner/repository, not an issue link.')
        reopen()
        see('Try the sandbox')
        p.get_by_role('button',name='Try the sandbox').focus()
        p.keyboard.press('Enter')
        click('Settings')
        pending=[]
        p.route('**/sample',lambda route:pending.append(route))
        p.locator('input[type=text]').fill('example/pending')
        click('Save settings');see('Reading public titles from GitHub…')
        click('Cancel');see('Keep open')
        pending.pop().abort()
        click('Settings')
        assert p.locator('input[type=text]').input_value()==''
        p.locator('input[type=text]').fill('example/second')
        click('Save settings');see('Reading public titles from GitHub…')
        p.close()
        pending.pop().abort()
        reopen()
        see('Keep open')
        click('GitHub');see('Choose repository');p.go_back()
        click('Settings');layout()
        p.get_by_label('Explanation level').select_option('technical')
        p.go_back();see('Keep open');p.go_forward()
        assert p.get_by_label('Explanation level').input_value()=='plain'
        p.get_by_label('Explanation level').select_option('technical')
        click('Save settings')
        see('Keep open');layout()
        assert p.locator('select').count()==5
        click('Keep open')
        for i in range(1,6):p.get_by_label('Action for #'+str(i)).select_option('Untouched')
        see('Include at least one item.')
        assert p.locator('button.primary').is_disabled()
        click('Ask for evidence')
        for action in ['Keep','Ask','Close','Untouched','Review']:
            p.get_by_label('Action for #4').select_option(action)
        click('Keep shared styling')
        p.get_by_label('Action for #4').select_option('Review')
        p.locator('summary').filter(has_text='Edit reply').nth(3).click()
        p.locator('details[open] textarea').fill('Review contrast please.')
        p.get_by_role('checkbox').check()
        click('Keep open');click('Keep shared styling')
        reopen()
        see('Review · 4 close / 1 review / 1 untouched')
        p.get_by_label('Your rationale').fill(' ')
        assert p.locator('button.primary').is_disabled()
        p.get_by_label('Your rationale').fill('Keep shared styling; review contrast.')
        p.once('dialog',lambda d:d.dismiss());click('Discard draft')
        review();see('Review contrast please.');layout()
        p.go_back();see('Keep open');p.go_forward();see('Review contrast please.')
        click('Cancel and edit');see('Keep open')
        review();see('Review contrast please.')
        reopen('#sandbox-review');see('Review contrast please.')
        def lose_response(route):
            assert route.fetch().ok
            route.abort()
        p.route('**/save',lose_response)
        with p.expect_event('requestfailed',lambda r:r.url.endswith('/save')):
            click('Confirm simulation')
        reopen()
        see('Blocked · attempts 1');see('Review contrast please.')
        if os.getenv('RECALL'):
            out=subprocess.check_output(['node','cli.js','recall','What if I cannot see the button when pressing Tab?'],env=env,text=True,cwd=tmp)
            assert "D-0001 sandbox/studio" in out and "Unfinished simulation: #5" in out
        s.terminate();s.wait()
        click('Decisions');see('Reconnect')
        s=start();click('Reconnect')
        click('Resume unfinished simulation');see('Simulated · attempts 2')
        assert p.get_by_text('Simulated · attempts 1').count()==4
        click('Back to start');see('View saved decisions');layout()
        p.go_back();see('Back to start');p.go_forward();see('View saved decisions')
        click('Start another simulation');see('Review · 5 close / 1 untouched')
        click('Home');see('Try the sandbox');click('Try the sandbox');click('Ask for evidence')
        p.once('dialog',lambda d:d.accept());click('Discard draft')
        see('Review · 5 close / 1 untouched')
        print('Recovery passed',flush=True)
        if os.getenv('LIVE'):
            click('Settings')
            p.locator('input[type=text]').fill('https://github.com/octocat/Hello-World')
            p.get_by_label('Inference').select_option('qwen3.6:35b-a3b-nvfp4')
            click('Save settings')
            p.locator('main a').first.wait_for(timeout=60000)
            assert not p.locator('option:text-is("Close")').count()
            p.locator('main select').first.select_option('Propose closure')
            assert p.locator('button.primary').is_disabled()
            p.locator('summary').first.click()
            p.locator('details[open] textarea').fill('Already addressed in the linked change.')
            review();see('Already addressed in the linked change.');click('Cancel and edit')
            click('Ask for evidence');layout();review();click('Cancel and edit')
            see('Keep open');review();click('Save local preview');see('Preview only')
            print('GitHub passed',flush=True)
            click('Sandbox')
            p.route('**/analyze',lambda route:route.abort())
            click('Analyze with OpenClaw');see('Failed to fetch')
            p.unroute('**/analyze')
            click('Analyze with OpenClaw');click('Cancel analysis')
            see('Analysis canceled. Your draft is unchanged.')
            click('Analyze with OpenClaw')
            p.get_by_text("Checking the fictional case",exact=False).wait_for(state="hidden",timeout=370000)
            print(p.locator('section').first.inner_text()[:750],flush=True)
            see('OpenClaw proposal')
            click('OpenClaw proposal');layout()
            assert p.locator('select').count()==5
            print('OpenClaw passed',flush=True)
        assert not errors,errors
    except Exception:
        print(errors,p.locator('body').inner_text()[:900])
        raise
    finally:
        if browser: browser.close()
        s.terminate();s.wait()
    print('Browser smoke passed')
