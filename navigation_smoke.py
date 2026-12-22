"""First-click and recovery checks against a disposable Clawback desk."""
import os
from pathlib import Path
import subprocess
import tempfile
import time
import urllib.request

from playwright.sync_api import expect, sync_playwright


ROOT = Path(os.getenv("PLUGIN_ROOT", "template/plugin")).resolve()
TOKEN = "a1b2c3d4e5f60718293a4b5c6d7e8f90a1b2c3d4e5f60718"
URL = "http://127.0.0.1:14368/practice/#token=" + TOKEN
HEALTH_URL = "http://127.0.0.1:14368/health"
QUEUE = "**/practice/queue"
FIRST = "Which format should invoice downloads use by default?"
SECOND = "Should a timed-out job retry automatically?"


def check_view(page, title, name):
    expect(page.locator("h1")).to_have_text(title)
    expect(page.locator("h1")).to_be_in_viewport()
    assert page.evaluate("document.documentElement.scrollWidth <= innerWidth"), name
    if directory := os.getenv("SHOT_DIR"):
        page.screenshot(path=Path(directory) / f"{name}-{page.viewport_size['width']}.png")


def walkthrough(browser, width):
    phone = width <= 390
    page = browser.new_page(viewport={"width": width, "height": 780}, has_touch=phone)
    page.set_default_timeout(4000)
    errors = []
    page.on("pageerror", lambda e: errors.append(str(e)))
    page.goto(URL)
    check_view(page, FIRST, "entry")
    previous = page.get_by_role("button", name="Previous", exact=True)
    forward = page.get_by_role("button", name="Next", exact=True)
    expect(previous).to_be_disabled()
    expect(forward).to_be_enabled()
    page.evaluate("""() => {
      window.blankFrames = 0
      function inspect() {
        if (!document.querySelector('main').innerText.trim()) window.blankFrames++
        requestAnimationFrame(inspect)
      }
      requestAnimationFrame(inspect)
    }""")

    # Never let an eventually-correct heading mask an empty intermediate screen.
    held = []
    page.route(QUEUE, lambda route: held.append(route))
    forward.tap() if phone else forward.click()
    page.wait_for_function("location.hash.startsWith('#group/')")
    page.evaluate("new Promise(done => requestAnimationFrame(() => requestAnimationFrame(() => done())))")
    assert page.evaluate("window.blankFrames === 0"), "Empty main area after first Next"
    check_view(page, SECOND, "next")
    expect(page.locator(".impact-row")).to_have_count(3)
    expect(page.locator(".impact-title span")).to_have_text("1 separate")
    expect(forward).to_be_disabled()
    expect(previous).to_be_enabled()
    expect(page.locator("main")).to_be_focused()
    previous.press("Enter")
    check_view(page, FIRST, "previous")
    page.get_by_label("Current case").select_option(index=1)
    check_view(page, SECOND, "picker")
    page.go_back()
    check_view(page, FIRST, "back")
    page.go_forward()
    check_view(page, SECOND, "forward")
    assert not held, "Switching loaded practice cases waited for another queue read"

    with page.expect_request(QUEUE):
        page.locator("nav a[href='#history']").click()
    expect(page.locator("main")).to_have_attribute("aria-busy", "true")
    expect(page.locator("#status")).to_be_in_viewport()
    expect(page.locator("#status")).to_contain_text("Loading")
    check_view(page, SECOND, "pending")
    assert page.locator("main").evaluate("node => node.inert")
    held.pop().fulfill(status=503, body="Unavailable")
    reconnect = page.get_by_role("button", name="Reconnect")
    expect(reconnect).to_be_visible()
    expect(reconnect).to_be_in_viewport()
    expect(page.locator("main")).to_contain_text("unavailable")
    check_view(page, "Couldn’t load this page", "error")
    page.unroute(QUEUE)
    reconnect.click()
    check_view(page, "Decisions", "history")
    expect(page.locator(".card")).to_have_count(2)
    page.locator(".card").first.click()
    check_view(page, SECOND, "saved")
    page.route(QUEUE, lambda route: held.append(route))
    forward.click()
    check_view(page, FIRST, "saved-next")
    page.get_by_label("Current decision").select_option(index=0)
    check_view(page, SECOND, "saved-picker")
    assert not held

    # A slow response for the old tab must not replace the new page.
    with page.expect_request(QUEUE):
        page.locator("nav a[href='#follow']").click()
    expect(page.locator("main")).to_have_attribute("aria-busy", "true")
    slow = held.pop()
    page.route(QUEUE, lambda route: route.continue_(), times=1)
    page.locator("nav a[href='#settings']").click()
    check_view(page, "Settings", "settings")
    with page.expect_response(QUEUE):
        slow.fulfill(status=503)
    page.unroute(QUEUE)
    check_view(page, "Settings", "still-settings")
    expect(page.locator("#status")).to_be_empty()
    page.locator("nav a[href='#home']").click()
    check_view(page, FIRST, "return")
    assert not page.evaluate("window.blankFrames"), "A blank frame was painted"
    page.route(QUEUE, lambda r: r.fulfill(status=403), times=1)
    page.reload()
    expect(page.locator("main")).to_contain_text("Reopen Clawback")
    reconnect.click()
    check_view(page, FIRST, "recovered")
    assert not errors, errors
    page.close()
    print(f"Passed at {width}px: first Next, Previous, pickers, history, slow/error/retry, stale response, no blank frames")


with tempfile.TemporaryDirectory() as tmp, sync_playwright() as pw:
    env = dict(os.environ, PORT="14368", CLAWBACK_DIR=tmp, CLAWBACK_ENABLE_FIXTURE_ROUTES="1", CLAWBACK_PORTAL_TOKEN=TOKEN)
    server = subprocess.Popen(["node", str(ROOT / "portal.js")], env=env)
    try:
        for _ in range(60):
            assert server.poll() is None
            try:
                urllib.request.urlopen(HEALTH_URL, timeout=1).close()
                break
            except OSError:
                time.sleep(.1)
        else:
            raise TimeoutError("No desk")
        browser = pw.chromium.launch()
        for size in (1050, 390, 600, 320):
            walkthrough(browser, size)
        browser.close()
    finally:
        server.terminate()
        server.wait()
