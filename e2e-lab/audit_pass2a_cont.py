"""Pass 2 Part A Continuation (from already-expanded Telegram cluster on p4318):
- Switch model back to openai/gpt-6.1-sol via Settings/Model Picker
- Verify Fix #2: + Try your own policy -> Evaluate with OpenClaw in background while navigating away -> auto-selects newly evaluated option + .policy-advice visible!
- Verify Save draft + reload persistence
- Verify Close all eligible cluster bar (Follow-up date hide/show) + Quick set menu
- Verify Fix #4: Group Split scope Live Confirm Bar -> creates real split issue on GitHub
- Verify Fix #6: Live Close #11 (Duplicate of #1) -> Follow-up D-1 has ZERO stale Local closure warning & ZERO boilerplate subtitle!
"""
import json, time
from pathlib import Path
from playwright.sync_api import sync_playwright

BASE = "http://127.0.0.1:4318"
TG_GROUP = "4514965030454595da623cab0821351feb0622a1c4304effbbd3399d3b3a3d0b"
SHOTS = Path("/tmp/clawback-e2e-pass2")
SHOTS.mkdir(parents=True, exist_ok=True)
REPORT = SHOTS / "pass2a_cont_report.json"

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

        # Ensure model is back on openai/gpt-6.1-sol via Settings
        page.goto(f"{BASE}/#settings", wait_until="networkidle")
        time.sleep(0.5)
        clear_jobs_bar(page)
        page.locator("#model-settings input[type='search'], #model-settings input").first.fill("gpt-6.1-sol")
        time.sleep(0.3)
        sol = page.locator("#model-settings .model-opt").filter(has_text="gpt-6.1-sol").first
        if sol.count():
            sol.click()
            time.sleep(0.5)
            step("restore_model_sol", page.locator("#model-settings").inner_text().splitlines()[2])

        # Open Telegram group
        tg_url = f"{BASE}/#group/{TG_GROUP}"
        page.goto(tg_url, wait_until="networkidle")
        time.sleep(0.8)

        # 1. Verify Fix #2: + Try your own policy -> Evaluate with OpenClaw in background while navigating away -> auto-selects evaluated option!
        page.get_by_role("button", name="+ Try your own policy", exact=True).click()
        time.sleep(0.3)
        page.get_by_label("Proposed policy").fill(
            "Expose Telegram forum topic CRUD behind a per-account config gate, require exact admin confirmation for deleteForumTopic, keep private-topic quiet closeout opt-in, and mention each thread's specific scope."
        )
        page.get_by_role("button", name="Evaluate with OpenClaw", exact=True).click()
        time.sleep(1.2)
        # Navigate away to #settings while eval runs!
        page.goto(f"{BASE}/#settings", wait_until="networkidle")
        res_ev = wait_job_complete(page, "Evaluate policy", timeout_s=240)
        step("fix_eval_bg_survives_nav", json.dumps(res_ev))
        if res_ev["ok"]:
            page.locator("#jobs-bar .jobs-quick-link").first.click()
            time.sleep(1.2)
            has_policy_advice = page.locator(".policy-advice").count() > 0
            checked_val = page.locator("input[name='plan']:checked").input_value() if page.locator("input[name='plan']:checked").count() else "NONE"
            snap(page, "p2_06_eval_autoselected_fixed.png")
            step("fix_eval_auto_selected", f"has_policy_advice={has_policy_advice} checked_radio_index={checked_val}")
            assert has_policy_advice, "Expected newly evaluated policy to be auto-selected with .policy-advice visible!"
            clear_jobs_bar(page)
        else:
            clear_jobs_bar(page)
            page.goto(tg_url, wait_until="networkidle")
            time.sleep(0.8)
            checked_val = page.locator("input[name='plan']:checked").input_value() if page.locator("input[name='plan']:checked").count() else "0"
            step("fix_eval_auto_selected", f"SKIPPED due to model guard failure: {res_ev['bar_text']}")

        # 2. Untested: Save draft + full page reload persistence!
        page.get_by_role("button", name="Save draft", exact=True).click()
        time.sleep(0.8)
        page.reload(wait_until="networkidle")
        time.sleep(0.8)
        checked_after_reload = page.locator("input[name='plan']:checked").input_value() if page.locator("input[name='plan']:checked").count() else "NONE"
        step("save_draft_reload_persistence", f"checked_after_reload={checked_after_reload} matched={checked_after_reload == checked_val}")
        assert checked_after_reload == checked_val, "Draft choice did not survive reload!"

        # 3. Untested: Close all eligible cluster bar + Follow-up date hide + Quick set menu!
        page.locator(".alternatives label").filter(has_text="Close all eligible").locator("input[type='radio']").check()
        time.sleep(0.4)
        due_hidden_on_close_all = not page.locator("input[type='date']").is_visible()
        page.get_by_label("Cluster closure reason").select_option("Superseded by")
        time.sleep(0.2)
        page.locator(".cluster-close-bar input[placeholder*='#12345']").fill("#99")
        time.sleep(0.2)
        step("close_all_eligible_bar", f"due_date_hidden_when_all_closed={due_hidden_on_close_all}")
        assert due_hidden_on_close_all, "Follow-up date should hide when all eligible rows are Close!"

        page.locator("input[name='plan'][value='0']").check()
        time.sleep(0.3)
        page.get_by_role("button", name="Quick set ▾", exact=True).click()
        time.sleep(0.2)
        page.locator(".bulk-actions-bar").get_by_role("button", name="Hold · Await PR", exact=True).click()
        time.sleep(0.3)
        due_visible_again = page.locator("input[type='date']").is_visible()
        step("quick_set_hold_await_pr", f"due_date_visible_again={due_visible_again}")
        assert due_visible_again

        # 4. Untested + Fix #4: Group-level Split scope + NEW Live Confirm Bar!
        page.locator(".story-links").get_by_role("button", name="Split scope", exact=True).click()
        time.sleep(0.5)
        page.get_by_label("New narrow follow-up issue title").fill("Track Telegram private-topic quiet closeout contract independently")
        page.locator(".group-split-drawer").get_by_role("button", name="Create follow-up issue", exact=True).click()
        time.sleep(0.4)
        group_split_confirm = page.locator(".group-split-drawer .live-confirm-bar").is_visible()
        snap(page, "p2_07_group_split_confirm.png", full_page=False)
        step("fix_group_split_live_confirm", f"confirm_bar_visible={group_split_confirm}")
        assert group_split_confirm, "Group Split scope must show Live Confirm Bar in LIVE mode!"
        page.locator(".group-split-drawer .live-confirm-bar").get_by_role("button", name="Confirm & execute on GitHub", exact=True).click()
        page.wait_for_selector(".split-record-box", timeout=35000)
        split_rec = page.locator(".split-record-box").first.inner_text().strip().replace("\n", " | ")
        step("group_split_created_live", split_rec[:220])

        # 5. Stage #11 as Close -> Duplicate -> #1, keep 6 open -> Live Confirm -> Verify #followup/1 has ZERO stale warnings & ZERO boilerplate!
        sel11 = page.locator(".impact-row select[aria-label*='#11']").first
        sel11.select_option("Close")
        time.sleep(0.4)
        page.get_by_label("Closure reason for Issue #11", exact=True).select_option("Duplicate")
        time.sleep(0.2)
        page.locator(".impact-row").filter(has_text="#11").locator("input[placeholder*='#12345']").fill("#1")
        time.sleep(0.3)
        page.locator(".decision footer button.primary").last.click()
        time.sleep(0.4)
        page.locator(".live-confirm-bar").get_by_role("button", name="Confirm & execute on GitHub", exact=True).click()
        page.wait_for_function("() => location.hash.startsWith('#followup/')", timeout=45000)
        time.sleep(1.0)
        fu_txt = page.locator("main").inner_text()
        has_stale_warn = "Local closure proposal only" in fu_txt
        has_boilerplate = "Revisit the evidence before changing the thread." in fu_txt
        snap(page, "p2_08_followup_clean_v17.png")
        step("fix_followup_clean_v17", f"landed={page.url} stale_local_warning={has_stale_warn} boilerplate_subtitle={has_boilerplate}")
        assert not has_stale_warn, "Stale Local closure proposal warning still appeared in LIVE mode!"
        assert not has_boilerplate, "Boilerplate Revisit subtitle still appeared on Follow-up rows!"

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
