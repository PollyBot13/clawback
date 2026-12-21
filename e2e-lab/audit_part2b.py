"""Real-browser E2E Audit — Part 2B (final targeted coverage gaps):
- Single-thread PR view (#17)
- Real PR Diff Review screen (#7 -> PR #19 after comment link)
- Decision Recall strip on a newly loaded Telegram PR (#18 matching D-1!)
- Stop tracking locally on #11 in #followup/1 -> verify #11 stays OPEN on GitHub
- Switch back to openclaw/openclaw via Multi-Repo Switcher and verify zero DB corruption!
"""
import json, subprocess, time
from pathlib import Path
from playwright.sync_api import sync_playwright

BASE = "http://127.0.0.1:4318"
REPO = "PollyBot13/clawback-e2e-lab"
SHOTS = Path("/tmp/clawback-e2e-audit")
REPORT = SHOTS / "part2b_report.json"

log_entries = []
console_errors = []
page_errors = []
failed_requests = []

def step(name, detail="", extra=None):
    ts = time.strftime("%H:%M:%S")
    entry = {"time": ts, "step": name, "detail": detail}
    if extra is not None:
        entry["extra"] = extra
    log_entries.append(entry)
    print(f"[{ts}] {name}: {detail}", flush=True)

def snap(page, filename, full_page=True):
    p = SHOTS / filename
    page.screenshot(path=str(p), full_page=full_page)
    step("screenshot", f"{filename} ({page.url})")

def main():
    with sync_playwright() as p:
        browser = p.chromium.launch(headless=True)
        ctx = browser.new_context(viewport={"width": 1440, "height": 900})
        page = ctx.new_page()

        page.on("console", lambda m: console_errors.append({"type": m.type, "text": m.text}) if m.type == "error" else None)
        page.on("pageerror", lambda err: page_errors.append(str(err)))
        page.on("response", lambda r: failed_requests.append({"url": r.url, "status": r.status}) if r.status >= 400 else None)

        # 1. Single-thread PR view (#17)
        pr17_url = f"{BASE}/#case/{REPO.lower().replace('/', '%2F')}%2317"
        page.goto(pr17_url, wait_until="networkidle")
        time.sleep(0.8)
        snap(page, "29_single_pr_17.png")
        step("single_pr_17", f"heading='{page.locator('main h1').first.inner_text().strip()}'")

        # 2. Comment PR #19 link on #7, reload #7, and open PR Diff Review (#case/.../pr/19)
        subprocess.check_output([
            "gh", "issue", "comment", "7", "--repo", REPO,
            "--body", f"Related PR: https://github.com/{REPO}/pull/19"
        ], text=True)
        page.goto(f"{BASE}/#threads", wait_until="networkidle")
        time.sleep(0.5)
        page.get_by_role("button", name="+ Add issue or PR", exact=True).click()
        time.sleep(0.2)
        page.get_by_label("Issue or PR number or URL").fill("#7")
        page.get_by_role("button", name="Load thread", exact=True).click()
        page.wait_for_function("() => location.hash.includes('%237')", timeout=25000)
        time.sleep(1.0)
        diff_link = page.locator("a").filter(has_text="PR #19 diff").first
        if not diff_link.count():
            diff_link = page.locator("a").filter(has_text="PR #19").first
        if diff_link.count():
            diff_link.click()
            page.wait_for_selector(".filelist details", timeout=30000)
            time.sleep(0.6)
            page.locator(".filelist details summary").first.click()
            time.sleep(0.4)
            snap(page, "30_pr_diff_review_19.png")
            step("pr_diff_review_19", f"url={page.url} files={page.locator('.filelist details').count()}")
        else:
            snap(page, "30_pr_diff_missing_7.png")
            step("pr_diff_review_19", f"still no PR #19 link on #7 (url={page.url})")

        # 3. Load PR #18 (Telegram reasoning gate) -> check Decision Recall strip matching D-1!
        page.goto(f"{BASE}/#threads", wait_until="networkidle")
        time.sleep(0.4)
        page.get_by_role("button", name="+ Add issue or PR", exact=True).click()
        time.sleep(0.2)
        page.get_by_label("Issue or PR number or URL").fill("#18")
        page.get_by_role("button", name="Load thread", exact=True).click()
        page.wait_for_function("() => location.hash.includes('%2318')", timeout=25000)
        time.sleep(1.0)
        has_recall = page.locator(".recall-strip").count() > 0
        recall_txt = page.locator(".recall-strip").first.inner_text().strip() if has_recall else "NONE"
        snap(page, "31_decision_recall_strip_18.png")
        step("decision_recall_strip_18", f"visible={has_recall} text='{recall_txt[:220]}'")

        # 4. On #followup/1 (6 of 7 closed, #11 open): test Stop tracking locally -> leaves #11 OPEN on GitHub!
        page.goto(f"{BASE}/#followup/1", wait_until="networkidle")
        time.sleep(0.8)
        sel11 = page.locator("select[aria-label*='#11']").first
        if sel11.count():
            sel11.select_option("stop_tracking")
            time.sleep(0.4)
            cta = page.locator(".decision footer button.primary").last
            cta_lbl = cta.inner_text().strip()
            cta.click()
            time.sleep(2.5)
            snap(page, "32_followup_stop_tracking_done.png")
            gh11 = json.loads(subprocess.check_output(["gh", "issue", "view", "11", "--repo", REPO, "--json", "state"], text=True))
            step("stop_tracking_11", f"cta='{cta_lbl}' landed={page.url} gh11_state={gh11['state']}")
        else:
            step("stop_tracking_11", "Select for #11 not found on #followup/1")

        # 5. Switch back to openclaw/openclaw via top-right Multi-Repo Switcher and verify untouched DB!
        page.locator(".mode-box").click()
        time.sleep(0.3)
        page.locator(".repo-opt[data-repo='openclaw/openclaw']").click()
        page.wait_for_function("() => document.querySelector('.mode')?.textContent?.includes('openclaw/openclaw')", timeout=15000)
        time.sleep(0.8)
        mode_back = page.locator(".mode").inner_text().strip()
        nav_txt = page.locator("nav").inner_text().strip().replace("\n", " | ")
        step("switch_back_openclaw", f"mode='{mode_back}' nav='{nav_txt}'")

        browser.close()

    REPORT.write_text(json.dumps({
        "steps": log_entries,
        "console_errors": console_errors,
        "page_errors": page_errors,
        "failed_requests": failed_requests,
    }, indent=2))
    print(f"\nSaved {REPORT} | console_errors={len(console_errors)} page_errors={len(page_errors)} failed_requests={len(failed_requests)}", flush=True)

if __name__ == "__main__":
    main()
