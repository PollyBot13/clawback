"""Real-browser E2E Audit — Part 1B (continuation from Telegram cluster already expanded):
- Reproduce & document Find related cases drawer wipe on job completion
- Refresh & expand background job
- Telegram cluster: Get OpenClaw advice while navigating away (zero cancellation!)
- + Try your own policy -> Evaluate with OpenClaw (watch if option sticks after job completion!)
- Inline row overrides (#11 Close Duplicate of #1, others Keep), Expand all replies, Live Confirm Bar
- Real live GitHub execution + gh issue view 11 proof!
"""
import json, subprocess, time
from pathlib import Path
from playwright.sync_api import sync_playwright

BASE = "http://127.0.0.1:4318"
REPO = "PollyBot13/clawback-e2e-lab"
TG_GROUP = "4514965030454595da623cab0821351feb0622a1c4304effbbd3399d3b3a3d0b"
SHOTS = Path("/tmp/clawback-e2e-audit")
SHOTS.mkdir(parents=True, exist_ok=True)
REPORT = SHOTS / "part1b_report.json"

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
    return str(p)

def wait_job_complete(page, match_text="", timeout_s=240):
    t0 = time.time()
    seen_running = False
    while time.time() - t0 < timeout_s:
        bar = page.locator("#jobs-bar")
        if bar.count() and bar.is_visible():
            txt = bar.inner_text()
            if "Running" in txt or "running" in txt:
                seen_running = True
            if ("Complete" in txt or "complete" in txt) and ("Running" not in txt and "running" not in txt):
                if not match_text or match_text.lower() in txt.lower():
                    return {"ok": True, "elapsed_s": round(time.time() - t0, 1), "seen_running": seen_running, "bar_text": txt.strip()}
            if "Failed" in txt and "Running" not in txt:
                return {"ok": False, "elapsed_s": round(time.time() - t0, 1), "seen_running": seen_running, "bar_text": txt.strip()}
        time.sleep(1.5)
    txt = page.locator("#jobs-bar").inner_text() if page.locator("#jobs-bar").count() else ""
    return {"ok": False, "elapsed_s": round(time.time() - t0, 1), "seen_running": seen_running, "bar_text": f"TIMEOUT: {txt.strip()}"}

def clear_jobs_bar(page):
    clear_btn = page.locator("#jobs-bar").get_by_role("button", name="Clear")
    if clear_btn.count():
        clear_btn.click()
        time.sleep(0.3)

def main():
    with sync_playwright() as p:
        browser = p.chromium.launch(headless=True)
        ctx = browser.new_context(viewport={"width": 1440, "height": 900})
        page = ctx.new_page()

        page.on("console", lambda m: console_errors.append({"type": m.type, "text": m.text}) if m.type == "error" else None)
        page.on("pageerror", lambda err: page_errors.append(str(err)))
        page.on("response", lambda r: failed_requests.append({"url": r.url, "status": r.status}) if r.status >= 400 else None)

        # 1. Verify BUG: Find related cases drawer wiped on onJobCompleted re-render
        page.goto(f"{BASE}/#threads", wait_until="networkidle")
        time.sleep(0.5)
        clear_jobs_bar(page)
        suggest_btn = page.get_by_role("button", name="Find related cases", exact=True)
        if suggest_btn.count():
            suggest_btn.click()
            res_sug = wait_job_complete(page, "Find related cases", timeout_s=120)
            time.sleep(1.2)
            drawer_vis = page.locator(".cluster-results").is_visible() if page.locator(".cluster-results").count() else False
            cards = page.locator(".cluster-card").count()
            step("suggest_cases_bug_check", f"job={res_sug} drawer_visible_after_complete={drawer_vis} cluster_cards={cards}")
            snap(page, "08_suggest_cases_after_complete.png", full_page=False)
            clear_jobs_bar(page)

        # 2. Test Refresh & expand background job
        ref_btn = page.get_by_role("button", name="Refresh & expand", exact=True)
        if ref_btn.count():
            ref_btn.click()
            time.sleep(0.8)
            res_ref = wait_job_complete(page, "Refresh", timeout_s=150)
            step("refresh_and_expand", json.dumps(res_ref))
            clear_jobs_bar(page)

        # 3. Telegram cluster -> Get OpenClaw advice -> Navigate away while running!
        tg_url = f"{BASE}/#group/{TG_GROUP}"
        page.goto(tg_url, wait_until="networkidle")
        time.sleep(0.8)
        advise_btn = page.get_by_role("button", name="Get OpenClaw advice")
        if not advise_btn.count():
            advise_btn = page.get_by_role("button", name="Refresh advice")
        advise_btn.first.click()
        time.sleep(1.2)
        # Immediately navigate away to #settings to prove background job survives!
        page.goto(f"{BASE}/#settings", wait_until="networkidle")
        time.sleep(1.0)
        bar_mid = page.locator("#jobs-bar").inner_text().strip() if page.locator("#jobs-bar").count() else ""
        step("bg_job_while_navigated_away", f"at #settings, jobs-bar='{bar_mid}'")
        snap(page, "09_bg_job_navigating_away.png", full_page=False)

        res_adv = wait_job_complete(page, "closure plan", timeout_s=210)
        step("telegram_advice_complete", json.dumps(res_adv))
        assert res_adv["ok"], f"Telegram advice job failed: {res_adv}"

        # Click completion link in #jobs-bar to jump back directly to the Telegram case!
        page.locator("#jobs-bar .jobs-quick-link").first.click()
        time.sleep(1.0)
        snap(page, "10_telegram_with_advice.png")
        advice_text = page.locator(".advice-card").inner_text().strip() if page.locator(".advice-card").count() else ""
        step("telegram_advice_rendered", advice_text[:600].replace("\n", " | "))
        clear_jobs_bar(page)

        # 4. + Try your own policy -> Evaluate with OpenClaw
        try_policy = page.get_by_role("button", name="+ Try your own policy", exact=True)
        if try_policy.count():
            try_policy.click()
            time.sleep(0.3)
            page.get_by_label("Proposed policy").fill(
                "Ship unified Telegram forum topic CRUD behind opt-in config gate in one superseding PR, "
                "require exact admin confirmation for destructive deletes, close duplicate issue #11 immediately, "
                "and keep partial PRs on hold until the unified PR merges."
            )
            t0 = time.time()
            page.get_by_role("button", name="Evaluate with OpenClaw", exact=True).click()
            res_eval = wait_job_complete(page, "Evaluate", timeout_s=210)
            time.sleep(1.5)
            has_pa = page.locator(".policy-advice").count() > 0
            opt_count = page.locator("input[name='choice']").count()
            pa_preview = page.locator(".policy-advice").inner_text().strip()[:350] if has_pa else "NONE"
            step("evaluate_custom_policy", f"job={res_eval} has_policy_advice={has_pa} radio_options={opt_count}", {"preview": pa_preview})
            snap(page, "11_custom_policy_evaluated.png")
            clear_jobs_bar(page)

        # 5. Inline row overrides + Canonical Duplicate of #1 + Live Confirm Bar + REAL GitHub execution!
        row_selects = page.locator(".impact-row select[aria-label^='Action for']")
        rcount = row_selects.count()
        before_rows = []
        for i in range(rcount):
            sel = row_selects.nth(i)
            before_rows.append({"label": sel.get_attribute("aria-label"), "action": sel.input_value()})
        step("rows_before_edit", json.dumps(before_rows))

        # Re-query selects carefully because changing a select re-renders that row!
        for target_id in [11, 1, 2, 13, 14, 15, 16]:
            sel = page.locator(f".impact-row select[aria-label*='#{target_id} ']").first
            if not sel.count():
                sel = page.locator(f".impact-row select[aria-label$='#{target_id}']").first
            if not sel.count():
                continue
            if target_id == 11:
                sel.select_option("Close")
                time.sleep(0.5)
                cr = page.locator("select[aria-label*='#11'][aria-label*='Closure reason']").first
                if cr.count():
                    cr.select_option("Duplicate")
                    time.sleep(0.3)
                    det = cr.locator("xpath=ancestor::details[1]")
                    ref_in = det.locator("input[placeholder*='#12345']")
                    if ref_in.count():
                        ref_in.fill("#1")
                        time.sleep(0.3)
            else:
                if sel.input_value() not in ("Keep", "Untouched"):
                    sel.select_option("Keep")
                    time.sleep(0.3)

        # Check Expand all replies
        exp_all = page.get_by_role("button", name="Expand all replies")
        if exp_all.count():
            exp_all.click()
            time.sleep(0.4)

        has_due = page.locator("input[type='date']").count() > 0
        step("staged_telegram_plan", f"has_due_date={has_due}")
        snap(page, "12_telegram_staged_actions.png")

        # Click primary CTA -> Live Confirm Bar
        cta = page.locator(".decision button.primary").last
        cta_label = cta.inner_text().strip()
        step("click_primary_cta", f"label='{cta_label}'")
        cta.click()
        time.sleep(0.6)

        confirm_btn = page.get_by_role("button", name="Confirm & send to GitHub")
        if not confirm_btn.count():
            confirm_btn = page.locator("button").filter(has_text="Confirm").first
        snap(page, "13_live_confirm_bar.png")
        confirm_label = confirm_btn.inner_text().strip() if confirm_btn.count() else "NONE"
        step("live_confirm_bar", f"confirm_btn='{confirm_label}'")

        if confirm_btn.count():
            confirm_btn.click()
            page.wait_for_function("() => location.hash.startsWith('#followup/') || location.hash.startsWith('#saved/')", timeout=45000)
            time.sleep(1.2)
            snap(page, "14_followup_after_live_exec.png")
            step("live_execution_done", f"landed at {page.url}")

        # Verify on REAL GitHub via gh CLI that #11 is closed with Clawback comment!
        gh_11 = json.loads(subprocess.check_output(
            ["gh", "issue", "view", "11", "--repo", REPO, "--json", "state,stateReason,comments"],
            text=True,
        ))
        step("github_verify_11", f"state={gh_11['state']} reason={gh_11.get('stateReason')} comments={len(gh_11.get('comments',[]))}", gh_11)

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
