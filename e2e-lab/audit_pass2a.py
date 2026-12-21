"""Pass 2 Real-Browser E2E Audit — Part A (Clawback v17):
- Pinned portal (p4319) parity check
- p4318: Remove & re-add repo, LIVE dot consistency, popover layout, Settings Sort order & Scan issues & PRs
- Custom TweakCN theme import & reset check
- Fix #8: Timeline cross-ref PR lead (#7 auto-shows Review PR #19 diff -> with 0 manual comments)
- Fix #1: Cold Find related cases drawer survives onJobCompleted (no wipe!) + full-width drawer
- Untested: Group manually + Compare options with OpenClaw (background job!) + Set aside AI proposal
- Fix #2, #6, P3: Telegram Load & expand -> Get OpenClaw advice (0 spurious Changed badges, Record & track CTA, no liveVerification leak, clipped #jobs-bar)
- Untested: Inline Model switcher rerun + Evaluate with OpenClaw in background while navigating away -> auto-selects new option + Save draft across reload + Quick set + Close all eligible (Follow-up date hide/show)
- Fix #4: Group Split scope Live Confirm Bar -> creates real split issue on GitHub
- Fix #6: Live Close #11 (Duplicate of #1) -> Follow-up D-1 has ZERO stale Local closure proposal warning & ZERO boilerplate subtitle!
"""
import json, subprocess, time
from pathlib import Path
from playwright.sync_api import sync_playwright

BASE = "http://127.0.0.1:4318"
PINNED = "http://127.0.0.1:4319"
REPO = "PollyBot13/clawback-e2e-lab"
WORKTREE = "/Volumes/PollyFast/OpenClawWork/projects/clawback/e2e-lab/worktree"
SHOTS = Path("/tmp/clawback-e2e-pass2")
SHOTS.mkdir(parents=True, exist_ok=True)
REPORT = SHOTS / "pass2a_report.json"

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

        # 1. Pinned portal (p4319) parity check
        page.goto(f"{PINNED}/#settings", wait_until="networkidle")
        time.sleep(0.5)
        pinned_editable = page.locator("#field-github-repo").is_editable()
        has_repo_list = page.locator(".settings-repo-list").count()
        snap(page, "p2_01_pinned_p4319.png", full_page=False)
        step("pinned_p4319_parity", f"repo_editable={pinned_editable} multi_repo_list={has_repo_list} (NOTE: backend rejects other repos, UI input should be readonly when pinned)")
        assert has_repo_list == 0, "Pinned portal must not show multi-repo switcher"

        # 2. p4318 Settings: test Remove repo + re-add PollyBot13/clawback-e2e-lab
        page.goto(f"{BASE}/#settings", wait_until="networkidle")
        time.sleep(0.5)
        e2e_row = page.locator(".settings-repo-row").filter(has_text=REPO)
        if e2e_row.count():
            e2e_row.get_by_role("button", name="Remove", exact=True).click()
            time.sleep(0.7)
            step("remove_repo", f"still_present={page.locator('.settings-repo-row').filter(has_text=REPO).count()}")
        page.fill("#field-github-repo", REPO)
        page.get_by_role("button", name="Connect", exact=True).click()
        page.wait_for_function("(r) => document.querySelector('.mode')?.textContent?.includes(r)", arg=REPO, timeout=30000)
        time.sleep(0.5)

        # Configure per-repo Verification prompt
        vprompt = (
            f"Inspect the clean local checkout of main at {WORKTREE}. "
            "Read relevant files under src/ and test/ and run `node --test` there "
            "to verify whether the reported issue still reproduces on main or is already fixed on main. "
            "Do not edit files. Return concise findings with main commit SHA, files checked, and exact test output."
        )
        page.get_by_label("Prompt for Verify against main").fill(vprompt)
        page.get_by_role("button", name="Save prompt", exact=True).click()
        time.sleep(0.4)

        # Check popover single-row footer + unified red LIVE dot
        page.locator(".mode-box").click()
        time.sleep(0.3)
        snap(page, "p2_01b_popover_and_settings_v17.png", full_page=False)
        page.locator(".mode-box").click()
        time.sleep(0.2)

        # Test Custom TweakCN theme import & reset (best-effort network check)
        tweak_in = page.locator("#field-tweakcn-url")
        if tweak_in.count():
            tweak_in.fill("https://tweakcn.com/themes/amethyst-haze")
            page.get_by_role("button", name="Import theme", exact=True).click()
            time.sleep(3.0)
            rm_theme = page.get_by_role("button", name="Remove custom theme", exact=True)
            if rm_theme.count():
                step("custom_theme_import", "Imported amethyst-haze successfully; now removing to restore Claw")
                rm_theme.click()
                time.sleep(0.6)
            else:
                st_txt = page.locator(".theme-import-box p").last.inner_text().strip()
                step("custom_theme_import", f"status='{st_txt}'")

        # Verify updated Settings labels: Sort order + Scan issues & PRs
        page.get_by_label("Sort order").select_option("oldest")
        page.get_by_label("Scan scope").select_option("mixed")
        page.get_by_label("Threads per scan").fill("10")
        scan_btn = page.get_by_role("button", name="Scan issues & PRs", exact=True)
        assert scan_btn.count() == 1, "Expected Scan issues & PRs button when Scan scope is Issues and PRs"
        scan_btn.click()
        page.wait_for_function("() => location.hash.startsWith('#home') || location.hash.startsWith('#threads')", timeout=35000)
        time.sleep(1.0)
        step("initial_scan_v17", f"landed={page.url}")

        # 3. Verify Fix #8: Timeline cross-ref PR lead auto-discovered on Issue #7 with ZERO manual comments!
        page.goto(f"{BASE}/#case/{REPO.lower().replace('/', '%2F')}%237", wait_until="networkidle")
        time.sleep(0.8)
        pr19_link = page.locator("a").filter(has_text="Review PR #19 diff →")
        snap(page, "p2_02_issue7_auto_pr_lead.png", full_page=False)
        step("fix_timeline_pr_lead_7", f"auto_pr19_diff_visible={pr19_link.count() > 0}")

        # 4. Verify Fix #1: COLD Find related cases survives onJobCompleted (NO wipe!) + full-width drawer!
        page.goto(f"{BASE}/#threads", wait_until="networkidle")
        time.sleep(0.6)
        clear_jobs_bar(page)
        page.get_by_role("button", name="Find related cases", exact=True).click()
        res_sug = wait_job_complete(page, "Find related cases", timeout_s=150)
        # Wait an extra 3.5s so any delayed poll/onJobCompleted would have fired!
        time.sleep(3.5)
        cards_after = page.locator(".cluster-card").count()
        drawer_box = page.locator(".inbox-drawer:not([hidden])").first.bounding_box() if page.locator(".inbox-drawer:not([hidden])").count() else None
        card_box = page.locator(".list .card").first.bounding_box() if page.locator(".list .card").count() else None
        snap(page, "p2_03_suggest_cold_fixed.png", full_page=False)
        step("fix_suggest_cold_run", f"job={res_sug} cards_after_3.5s={cards_after} drawer_w={drawer_box and round(drawer_box['width'])} card_w={card_box and round(card_box['width'])}")
        assert cards_after > 0, "Cold Find related cases drawer was wiped!"
        clear_jobs_bar(page)

        # 5. Untested: Group manually (#3, #4, #5) + Compare options with OpenClaw (background job!) + Set aside AI proposal
        page.get_by_role("button", name="Group manually", exact=True).click()
        time.sleep(0.4)
        page.get_by_label("Shared question").fill("How should OpenClaw handle dynamic model discovery across providers?")
        for num, scope, why in [(3, "member", "Core dynamic model catalog request"), (4, "member", "Cloudflare AI Gateway multi-provider bridge"), (5, "exception", "OpenRouter 401/403 auth bug is separate")]:
            page.get_by_label(f"Scope for #{num}", exact=True).select_option(scope)
            page.get_by_label(f"Explain the scope of #{num}", exact=True).fill(why)
        page.get_by_role("button", name="Compare options with OpenClaw", exact=True).click()
        time.sleep(1.2)
        # Navigate away to #settings while Compare options runs in background!
        page.goto(f"{BASE}/#settings", wait_until="networkidle")
        res_cmp = wait_job_complete(page, "Compare options", timeout_s=240)
        step("compare_options_bg", json.dumps(res_cmp))
        if res_cmp["ok"]:
            page.locator("#jobs-bar .jobs-quick-link").first.click()
            time.sleep(1.0)
            snap(page, "p2_04_compare_options_bg.png")
            set_aside = page.get_by_role("button", name="Set aside AI proposal", exact=True)
            has_aside = set_aside.count() > 0
            step("prepared_case_opened", f"url={page.url} has_set_aside={has_aside}")
            if has_aside:
                set_aside.click()
                time.sleep(0.8)
                step("set_aside_ai_proposal", f"landed={page.url}")
        clear_jobs_bar(page)

        # 6. Load & expand #1 (Telegram 7-thread case) -> verify toggle button has no '✓ +'
        page.goto(f"{BASE}/#threads", wait_until="networkidle")
        time.sleep(0.5)
        add_btn = page.get_by_role("button", name="+ Add issue or PR", exact=True)
        add_btn.click()
        time.sleep(0.3)
        page.get_by_label("Issue or PR number or URL").fill("#1")
        page.get_by_role("button", name="Load & expand related threads", exact=True).click()
        res_exp = wait_job_complete(page, "Expand", timeout_s=150)
        step("expand_seed_1_p2", json.dumps(res_exp))
        assert res_exp["ok"], f"Expand #1 failed: {res_exp}"
        page.locator("#jobs-bar .jobs-quick-link").first.click()
        time.sleep(1.0)
        tg_url = page.url
        clear_jobs_bar(page)

        # 7. Get OpenClaw advice -> verify 0 spurious red 'Changed' badges, 'Record & track' CTA, no 'liveVerification' leak!
        page.get_by_role("button", name="Get OpenClaw advice").first.click()
        res_adv = wait_job_complete(page, "closure plan", timeout_s=210)
        step("telegram_advice_p2", json.dumps(res_adv))
        assert res_adv["ok"], f"Telegram advice failed: {res_adv}"
        time.sleep(1.0)
        changed_badges = page.locator(".impact-row .changed").evaluate_all("els => els.filter(e => e.textContent.trim()).length")
        cta_txt = page.locator(".decision footer button.primary").last.inner_text().strip()
        adv_txt = page.locator(".advice-card").inner_text()
        leaked_internal = "liveVerification" in adv_txt or "mainCheck" in adv_txt
        snap(page, "p2_05_telegram_v17_fixed.png")
        step("verify_v17_case_desk_fixes", f"spurious_changed={changed_badges} cta='{cta_txt}' leaked_internal={leaked_internal}")
        clear_jobs_bar(page)

        # 8. Untested: Inline Model switcher rerun (switch model -> Refresh advice -> confirm Generated by updates -> switch back!)
        model_btn = page.locator(".advice-card .inline-model-btn, .advice-card button").filter(has_text="Next run:").first
        if model_btn.count():
            model_btn.click()
            time.sleep(0.4)
            # Pick a fast local or Gemini model if available
            alt_opt = page.locator(".model-opt").filter(has_text="Gemini 3.5 Flash-Lite").first
            if not alt_opt.count():
                alt_opt = page.locator(".model-opt").filter(has_text="Qwen 3.6").first
            if alt_opt.count():
                alt_name = alt_opt.inner_text().split("\n")[0].strip()
                alt_opt.click()
                time.sleep(0.5)
                page.get_by_role("button", name="Refresh advice", exact=True).click()
                res_m = wait_job_complete(page, "closure plan", timeout_s=180)
                time.sleep(1.0)
                gen_by = page.locator(".advice-card-foot").inner_text().strip().replace("\n", " | ")
                step("inline_model_switch_rerun", f"picked='{alt_name}' job_ok={res_m['ok']} foot='{gen_by}'")
                clear_jobs_bar(page)
                # Switch back to openai/gpt-6.1-sol
                page.locator(".advice-card button").filter(has_text="Next run:").first.click()
                time.sleep(0.3)
                sol_opt = page.locator(".model-opt").filter(has_text="gpt-6.1-sol").first
                if sol_opt.count():
                    sol_opt.click()
                    time.sleep(0.4)

        # 9. Verify Fix #2: + Try your own policy -> Evaluate with OpenClaw in background while navigating away -> auto-selects evaluated option!
        page.get_by_role("button", name="+ Try your own policy", exact=True).click()
        time.sleep(0.3)
        page.get_by_label("Proposed policy").fill(
            "Ship unified Telegram forum topic CRUD behind an opt-in gate in one superseding PR, require exact admin delete confirmation, and close duplicate #11 immediately."
        )
        page.get_by_role("button", name="Evaluate with OpenClaw", exact=True).click()
        time.sleep(1.2)
        # Navigate away to #settings while 80s eval runs!
        page.goto(f"{BASE}/#settings", wait_until="networkidle")
        res_ev = wait_job_complete(page, "Evaluate policy", timeout_s=240)
        step("fix_eval_bg_survives_nav", json.dumps(res_ev))
        assert res_ev["ok"], f"Evaluate policy failed: {res_ev}"
        page.locator("#jobs-bar .jobs-quick-link").first.click()
        time.sleep(1.2)
        has_policy_advice = page.locator(".policy-advice").count() > 0
        checked_val = page.locator("input[name='plan']:checked").input_value() if page.locator("input[name='plan']:checked").count() else "NONE"
        snap(page, "p2_06_eval_autoselected_fixed.png")
        step("fix_eval_auto_selected", f"has_policy_advice={has_policy_advice} checked_radio_index={checked_val}")
        assert has_policy_advice, "Expected newly evaluated policy to be auto-selected with .policy-advice visible!"
        clear_jobs_bar(page)

        # 10. Untested: Save draft + full page reload persistence!
        page.get_by_role("button", name="Save draft", exact=True).click()
        time.sleep(0.8)
        page.reload(wait_until="networkidle")
        time.sleep(0.8)
        checked_after_reload = page.locator("input[name='plan']:checked").input_value() if page.locator("input[name='plan']:checked").count() else "NONE"
        step("save_draft_reload_persistence", f"checked_after_reload={checked_after_reload} matched={checked_after_reload == checked_val}")

        # 11. Untested: Close all eligible cluster bar + Follow-up date hide + Quick set menu!
        page.locator(".alternatives label").filter(has_text="Close all eligible").locator("input[type='radio']").check()
        time.sleep(0.4)
        due_hidden_on_close_all = not page.locator("input[type='date']").is_visible()
        page.get_by_label("Cluster closure reason").select_option("Superseded by")
        time.sleep(0.2)
        page.locator(".cluster-close-bar input[placeholder*='#12345']").fill("#99")
        time.sleep(0.2)
        step("close_all_eligible_bar", f"due_date_hidden_when_all_closed={due_hidden_on_close_all}")
        # Switch back to Option 0 (Starting direction) & test Quick set -> Hold · Await PR
        page.locator("input[name='plan'][value='0']").check()
        time.sleep(0.3)
        page.get_by_role("button", name="Quick set ▾", exact=True).click()
        time.sleep(0.2)
        page.locator(".bulk-actions-bar").get_by_role("button", name="Hold · Await PR", exact=True).click()
        time.sleep(0.3)
        due_visible_again = page.locator("input[type='date']").is_visible()
        step("quick_set_hold_await_pr", f"due_date_visible_again={due_visible_again}")

        # 12. Untested + Fix #4: Group-level Split scope + NEW Live Confirm Bar!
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

        # 13. Stage #11 as Close -> Duplicate -> #1, keep 6 open -> Live Confirm -> Verify #followup/1 has ZERO stale warnings & ZERO boilerplate!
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
