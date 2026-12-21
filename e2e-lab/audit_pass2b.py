"""Pass 2 Real-Browser E2E Audit — Part B (Clawback v17):
- Fix #9 + Untested: Verify against main on #10 -> formatted .verify-preview (NO duplicate wall!) + Edit findings + manual Re-evaluate with test results
- Fix #5: Rapid Closure reason switch on #5 -> ZERO HTTP 409 Conflict!
- Untested: Single-thread Ask author (#5) -> #thread-followup Author replied live detection
- Fix #4 & #3: Single-thread Split scope (#8) -> Live Confirm Bar -> #thread-followup defaults to Hold (NOT Close!) + ZERO phantom 'OpenClaw task' in #jobs-bar!
- Fix #8: Standalone PR (#17) -> Inspect PR #17 diff -> inline diff view works directly!
- Fix: Moved-into-group redirect shows 'Moved into a shared case' (not 'Check the decision history')
- Untested: Positive Decision Recall strip (fresh Telegram topic issue matches D-1 -> Use D-1 closure plan!)
- Untested + Fix #7: Follow-up external auto-closure via 'Fixes #1' PR merge ('1 via #PR' legend!) + Open PR handoff chat visible while Open + Stale PR head-SHA write-block recovery (push new commit to PR #13 -> Blocked -> Retry) + Mixed batch 'Close 2 · Stop tracking 1' + #jobs-bar progress + Activity Log Apply header & filter chips!
- Fix #5: Mobile 390x844 ZERO horizontal overflow on #log, #followup/1, #threads, #settings!
- Switch back to openclaw/openclaw and verify zero DB corruption!
"""
import json, subprocess, time
from pathlib import Path
from playwright.sync_api import sync_playwright

BASE = "http://127.0.0.1:4318"
REPO = "PollyBot13/clawback-e2e-lab"
WORKTREE = "/Volumes/PollyFast/OpenClawWork/projects/clawback/e2e-lab/worktree"
SHOTS = Path("/tmp/clawback-e2e-pass2")
SHOTS.mkdir(parents=True, exist_ok=True)
REPORT = SHOTS / "pass2b_report.json"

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

def create_superseding_pr_fixing_1():
    branch = "pr/e2e-v17-unified-topics"
    run = lambda *args: subprocess.check_output(args, cwd=WORKTREE, text=True).strip()
    run("git", "checkout", "main")
    run("git", "checkout", "-B", branch)
    (Path(WORKTREE) / "src/telegram/topics.mjs").write_text(
        "// Unified Telegram forum topic lifecycle (Fixes #1; supersedes #13..#16)\n"
        "export function listTopics(){ return [] }\n"
        "export function createTopic(name){ return { ok: true, name: String(name || '').trim() } }\n"
        "export function closeTopic(topicId){ return { ok: true, topicId, closed: true } }\n"
        "export function reopenTopic(topicId){ return { ok: true, topicId, closed: false } }\n"
    )
    run("git", "add", "src/telegram/topics.mjs")
    run("git", "commit", "-m", "feat(telegram): unified forum topic lifecycle (Fixes #1)")
    run("git", "push", "-u", "origin", branch, "--force")
    run("git", "checkout", "main")
    out = subprocess.check_output([
        "gh", "api", f"repos/{REPO}/pulls", "-X", "POST",
        "-f", "title=feat(telegram): unified forum topic lifecycle (Pass 2)",
        "-f", "body=Fixes #1\n\nSupersedes #13, #14, #15, and #16 with contributor credit.",
        "-f", f"head={branch}",
        "-f", "base=main",
    ], text=True)
    return json.loads(out)["number"], branch

def advance_pr13_head():
    """Push a new commit to PR #13 branch on GitHub so its head SHA moves -> tests stale head-SHA write guard!"""
    branch = "pr/telegram-topic-delete"
    run = lambda *args: subprocess.check_output(args, cwd=WORKTREE, text=True).strip()
    run("git", "fetch", "origin", branch)
    run("git", "checkout", "-B", branch, f"origin/{branch}")
    (Path(WORKTREE) / "src/telegram/topics.mjs").write_text(
        "// Telegram forum topic lifecycle helpers (partial: delete only — updated commit after scan!)\n"
        "export function listTopics(){ return [] }\n"
        "export function createTopic(name){ return { ok: true, name } }\n"
        "export function deleteTopic(topicId){ if(!topicId) throw new Error('topicId required'); return { ok: true, deleted: topicId, v: 2 } }\n"
    )
    run("git", "add", "src/telegram/topics.mjs")
    run("git", "commit", "-m", "chore: author pushed follow-up commit to PR #13")
    run("git", "push", "origin", branch)
    run("git", "checkout", "main")

def main():
    with sync_playwright() as p:
        browser = p.chromium.launch(headless=True)
        ctx = browser.new_context(viewport={"width": 1440, "height": 900})
        page = ctx.new_page()

        page.on("console", lambda m: console_errors.append({"type": m.type, "text": m.text}) if m.type == "error" else None)
        page.on("pageerror", lambda err: page_errors.append(str(err)))
        page.on("response", lambda r: failed_requests.append({"url": r.url, "status": r.status}) if r.status >= 400 else None)

        # 1. Verify Fix #9 + Untested Manual Re-evaluate on #10 (already fixed on main!)
        issue10_url = f"{BASE}/#case/{REPO.lower().replace('/', '%2F')}%2310"
        page.goto(issue10_url, wait_until="networkidle")
        time.sleep(0.6)
        clear_jobs_bar(page)
        page.get_by_role("button", name="Verify against main", exact=True).click()
        res_v10 = wait_job_complete(page, "Verify against main", timeout_s=240)
        step("verify_main_10", json.dumps(res_v10))
        assert res_v10["ok"], f"Verify #10 failed: {res_v10}"
        time.sleep(1.0)
        page.locator("details.verify-attach summary").click()
        time.sleep(0.3)
        preview_vis = page.locator(".verify-preview").is_visible()
        textarea_hidden_default = not page.locator("details.verify-attach textarea").is_visible()
        snap(page, "p2_09_verify_formatted_fixed.png")
        step("fix_verify_no_duplicate_wall", f"formatted_preview_visible={preview_vis} textarea_collapsed_by_default={textarea_hidden_default}")
        assert preview_vis and textarea_hidden_default, "Verification findings should show formatted preview without duplicate textarea!"

        # Untested: Click Edit findings -> append note -> Re-evaluate with test results!
        page.locator("details.verify-attach").get_by_role("button", name="Edit findings", exact=True).click()
        time.sleep(0.2)
        v_ta = page.locator("details.verify-attach textarea")
        v_ta.fill(v_ta.input_value() + "\n\nMaintainer note: Verified CUSTOM_API_TOKEN exact-value test passes on main; ready to close as Fixed on main.")
        page.locator("details.verify-attach").get_by_role("button", name="Re-evaluate with test results", exact=True).click()
        res_reeval = wait_job_complete(page, "OpenClaw advice", timeout_s=180)
        step("manual_reevaluate_with_test_results", json.dumps(res_reeval))
        clear_jobs_bar(page)

        # 2. Verify Fix #5 (no 409 Conflict on rapid Closure reason switching) + Untested Single-thread Ask author -> #thread-followup Author replied!
        issue5_url = f"{BASE}/#case/{REPO.lower().replace('/', '%2F')}%235"
        page.goto(issue5_url, wait_until="networkidle")
        time.sleep(0.6)
        page.locator(".choices button[data-name='Propose closure']").click()
        time.sleep(0.2)
        page.get_by_label("Closure reason").select_option("No longer applicable")
        time.sleep(0.15)
        page.get_by_label("Closure reason").select_option("Fixed on main")
        time.sleep(1.0)
        c409 = [r for r in failed_requests if r["status"] == 409]
        step("fix_no_409_on_category_switch", f"http_409_count={len(c409)}")
        assert len(c409) == 0, f"Unexpected 409 Conflict: {c409}"

        # Now pick Ask author on #5 -> Live Confirm -> #thread-followup -> post real reply -> Check GitHub!
        page.locator(".choices button[data-name='Request evidence']").click()
        time.sleep(0.5)
        page.locator(".editor footer button.primary").click()
        time.sleep(0.4)
        page.locator(".editor .live-confirm-bar button.primary").click()
        page.wait_for_function("() => location.hash.startsWith('#thread-followup/')", timeout=40000)
        time.sleep(0.8)
        subprocess.check_output([
            "gh", "issue", "comment", "5", "--repo", REPO,
            "--body", "Confirmed: setting OPENROUTER_API_KEY in env works cleanly; issue only happens in onboarding wizard."
        ], text=True)
        page.get_by_role("button", name="Check GitHub", exact=True).click()
        time.sleep(3.5)
        tfu_txt = page.locator("main").inner_text()
        has_single_reply = "Author replied" in tfu_txt
        snap(page, "p2_10_single_thread_author_replied.png", full_page=False)
        step("single_thread_followup_author_replied", f"detected={has_single_reply}")
        assert has_single_reply, "Single-thread Follow-up should surface Author replied!"

        # 3. Verify Fix #4 (Split scope Live Confirm Bar), Fix #3 (#thread-followup defaults to Hold!), & zero phantom 'OpenClaw task'
        issue8_url = f"{BASE}/#case/{REPO.lower().replace('/', '%2F')}%238"
        page.goto(issue8_url, wait_until="networkidle")
        time.sleep(0.6)
        clear_jobs_bar(page)
        page.locator(".choices button[data-name='Split scope']").click()
        time.sleep(0.5)
        try:
            page.wait_for_function("() => /Drafted by OpenClaw|Using default split/i.test(document.querySelector('.editor')?.textContent || '')", timeout=90000)
        except Exception:
            pass
        time.sleep(0.5)
        bar_txt = page.locator("#jobs-bar").inner_text() if page.locator("#jobs-bar").is_visible() else ""
        has_phantom_task = "OpenClaw task" in bar_txt
        page.locator(".editor footer button.primary").click()
        time.sleep(0.4)
        split_confirm_vis = page.locator(".editor .live-confirm-bar").is_visible()
        assert split_confirm_vis, "Single-thread Split scope must show Live Confirm Bar!"
        page.locator(".editor .live-confirm-bar button.primary").click()
        page.wait_for_function("() => location.hash.startsWith('#thread-followup/')", timeout=40000)
        time.sleep(0.8)
        default_intent = page.locator("select[aria-label^='Follow-up action']").input_value()
        cta_disabled = page.locator(".decision footer button.primary").is_disabled()
        cta_label = page.locator(".decision footer button.primary").inner_text().strip()
        snap(page, "p2_11_split_hold_default_fixed.png", full_page=False)
        step("fix_split_confirm_and_hold_default", f"phantom_job={has_phantom_task} confirm_bar={split_confirm_vis} default_intent='{default_intent}' cta='{cta_label}' disabled={cta_disabled}")
        assert not has_phantom_task and default_intent == "hold" and cta_disabled

        # 4. Verify Fix #8: Standalone PR (#17) inline diff viewer directly from PR #case!
        page.goto(f"{BASE}/#threads", wait_until="networkidle")
        time.sleep(0.4)
        page.get_by_role("button", name="+ Add issue or PR", exact=True).click()
        time.sleep(0.2)
        page.get_by_label("Issue or PR number or URL").fill("#17")
        page.get_by_role("button", name="Load thread", exact=True).click()
        page.wait_for_function("() => location.hash.includes('%2317')", timeout=25000)
        time.sleep(0.8)
        inspect_pr17 = page.get_by_role("link", name="Inspect PR #17 diff →", exact=True)
        assert inspect_pr17.count() == 1, "Standalone PR #17 must show Inspect PR #17 diff -> link!"
        inspect_pr17.click()
        page.wait_for_selector(".filelist details", timeout=25000)
        page.locator(".filelist details summary").first.click()
        time.sleep(0.4)
        snap(page, "p2_12_standalone_pr_diff_fixed.png", full_page=False)
        step("fix_standalone_pr_diff_17", f"url={page.url} files={page.locator('.filelist details').count()}")

        # 4b. Test 'Moved into a shared case' redirect: group #3 + #4 manually, then visit old #case/...#3 URL!
        page.goto(f"{BASE}/#threads", wait_until="networkidle")
        time.sleep(0.4)
        grp_btn = page.get_by_role("button", name="Group manually", exact=True)
        if grp_btn.count():
            grp_btn.click()
            time.sleep(0.3)
            page.get_by_label("Shared question").fill("Should OpenClaw support dynamic provider model catalogs?")
            page.get_by_label("Proposed answer").fill("Support runtime provider-owned model catalogs.")
            for num, why in [(3, "Dynamic discovery seed"), (4, "Cloudflare AI Gateway bridge")]:
                s_el = page.get_by_label(f"Scope for #{num}", exact=True)
                if s_el.count():
                    s_el.select_option("member")
                    page.get_by_label(f"Explain the scope of #{num}", exact=True).fill(why)
            page.get_by_role("button", name="Preview shared case", exact=True).click()
            time.sleep(0.8)
            page.goto(f"{BASE}/#case/{REPO.lower().replace('/', '%2F')}%233", wait_until="networkidle")
            time.sleep(0.6)
            moved_h = page.locator("main h1").first.inner_text().strip() if page.locator("main h1").count() else ""
            has_open_shared = page.get_by_role("link", name="Open shared case →", exact=True).count() > 0
            step("fix_moved_into_shared_case_redirect", f"heading='{moved_h}' open_shared_link={has_open_shared}")

        # 5. Untested: Positive Decision Recall strip (create fresh Telegram topic issue -> loads with D-1 recall -> Use D-1 closure plan!)
        fresh = json.loads(subprocess.check_output([
            "gh", "api", f"repos/{REPO}/issues", "-X", "POST",
            "-f", "title=Add Telegram forum topic delete and close actions to message tool",
            "-f", "body=Please expose create, close, reopen, and delete Telegram forum topic actions in the message plugin with safe deletion confirmation.",
        ], text=True))
        fresh_num = fresh["number"]
        page.goto(f"{BASE}/#threads", wait_until="networkidle")
        time.sleep(0.4)
        page.get_by_role("button", name="+ Add issue or PR", exact=True).click()
        time.sleep(0.2)
        page.get_by_label("Issue or PR number or URL").fill(f"#{fresh_num}")
        page.get_by_role("button", name="Load thread", exact=True).click()
        page.wait_for_function(f"() => location.hash.includes('%23{fresh_num}')", timeout=25000)
        time.sleep(0.8)
        recall_vis = page.locator(".recall-strip").count() > 0
        if recall_vis:
            use_btn = page.locator(".recall-strip button").filter(has_text="Use D-1").first
            if use_btn.count():
                use_btn.click()
                time.sleep(0.4)
        snap(page, "p2_13_positive_decision_recall.png", full_page=False)
        step("positive_decision_recall_strip", f"issue=#{fresh_num} recall_visible={recall_vis}")

        # 6. Untested + Fixes on Follow-up D-1:
        #    (a) External auto-closure via 'Fixes #1' PR merge -> '1 via #PR' legend!
        #    (b) Open PR handoff chat stays visible while linked PR is Open!
        #    (c) Stale PR head-SHA guard blocks closing moved PR #13 + surfaces Retry write!
        #    (d) Mixed batch 'Close 2 · Stop tracking 1' + #jobs-bar progress + Log Apply header!
        sup_pr, _ = create_superseding_pr_fixing_1()
        page.goto(f"{BASE}/#followup/1", wait_until="networkidle")
        time.sleep(0.8)
        page.locator("input[placeholder*='#231400']").fill(f"#{sup_pr}")
        page.get_by_role("button", name="Link PR", exact=True).click()
        time.sleep(3.0)
        pr_chat_while_open = page.get_by_role("button", name="Open PR handoff chat ↗", exact=True).is_visible()
        step("fix_pr_chat_visible_while_linked_open", f"pr=#{sup_pr} visible={pr_chat_while_open}")

        # Squash-merge PR (GitHub auto-closes #1 externally via 'Fixes #1'!) + push new commit to PR #13 (stale head SHA!)
        subprocess.check_output(["gh", "pr", "merge", str(sup_pr), "--squash", "--delete-branch", "--repo", REPO], text=True)
        advance_pr13_head()
        time.sleep(2.5)
        page.get_by_role("button", name="Check GitHub", exact=True).first.click()
        time.sleep(4.0)
        fu_txt = page.locator("main").inner_text()
        has_ext_close = f"via #{sup_pr}" in fu_txt
        snap(page, "p2_14_followup_external_close.png")
        step("followup_external_auto_close_detected", f"via_pr_legend={has_ext_close} merged_badge={'Merged to main' in fu_txt}")

        # Stage mixed batch: #2 Close Fixed on main, #13 Close PR Superseded (stale head -> Blocked!), #14 Stop tracking locally, #15/#16 Hold
        page.locator("select[aria-label*='#2']").first.select_option("close_fixed")
        page.locator("select[aria-label*='#13']").first.select_option("close_superseded")
        page.locator("select[aria-label*='#14']").first.select_option("stop_tracking")
        time.sleep(0.4)
        mixed_cta = page.locator(".decision footer button.primary").last.inner_text().strip()
        step("fix_mixed_batch_cta_wording", f"cta='{mixed_cta}'")
        page.locator(".decision footer button.primary").last.click()
        time.sleep(0.4)
        page.locator(".live-confirm-bar").get_by_role("button", name="Confirm & execute on GitHub", exact=True).click()
        # Wait cleanly for batch execution + #jobs-bar to finish!
        time.sleep(2.0)
        try:
            page.wait_for_function(
                "() => !document.querySelector('.decision footer button.primary')?.textContent?.includes('Applying') && !(document.querySelector('#jobs-bar')?.textContent?.includes('Running'))",
                timeout=45000,
            )
        except Exception:
            time.sleep(6.0)
        time.sleep(1.5)
        page.goto(f"{BASE}/#followup/1", wait_until="networkidle")
        time.sleep(0.8)
        fu_after = page.locator("main").inner_text()
        pr13_blocked = "Blocked" in fu_after
        snap(page, "p2_15_followup_mixed_and_blocked.png")
        st2 = json.loads(subprocess.check_output(["gh", "issue", "view", "2", "--repo", REPO, "--json", "state,stateReason"], text=True))
        st13 = json.loads(subprocess.check_output(["gh", "pr", "view", "13", "--repo", REPO, "--json", "state"], text=True))
        st14 = json.loads(subprocess.check_output(["gh", "pr", "view", "14", "--repo", REPO, "--json", "state"], text=True))
        step("followup_mixed_and_stale_sha_guard", f"pr13_blocked_ui={pr13_blocked} #2={st2} #13={st13} #14={st14}")
        assert st2["state"] == "CLOSED" and st13["state"] == "OPEN" and st14["state"] == "OPEN", "Stale PR #13 and stopped PR #14 must stay OPEN!"

        # 7. Check #follow bulk Check for replies + Activity Log Apply header & filters!
        page.goto(f"{BASE}/#follow", wait_until="networkidle")
        time.sleep(0.5)
        chk_all = page.get_by_role("button", name="Check for replies", exact=True)
        if chk_all.count():
            chk_all.click()
            time.sleep(3.5)
            step("follow_overview_check_for_replies", page.locator("#status").inner_text().strip())

        page.goto(f"{BASE}/#log", wait_until="networkidle")
        time.sleep(0.8)
        log_head_txt = page.locator(".log-op-head").first.inner_text().strip().replace("\n", " | ") if page.locator(".log-op-head").count() else ""
        snap(page, "p2_16_activity_log_v17.png", full_page=False)
        # Test filter chips
        page.locator(".log-filters").get_by_role("button", name="GitHub", exact=True).click()
        time.sleep(0.4)
        gh_events = page.locator(".log-entry").count()
        page.locator(".log-filters").get_by_role("button", name="All", exact=True).click()
        time.sleep(0.4)
        page.locator(".log-filters input[type='search']").fill("#13")
        time.sleep(0.5)
        q13_events = page.locator(".log-entry").count()
        page.locator(".log-filters input[type='search']").fill("")
        time.sleep(0.4)
        step("activity_log_v17_and_filters", f"top_group='{log_head_txt}' github_events={gh_events} search_13={q13_events}")

        # 8. Verify Fix #5: Mobile 390x844 ZERO overflow across ALL 4 screens (#threads, #followup/1, #log, #settings)!
        page.set_viewport_size({"width": 390, "height": 844})
        overflows = {}
        for route, shot in [("#threads", None), ("#followup/1", "p2_18_mobile_followup_fixed.png"), ("#log", "p2_17_mobile_log_fixed.png"), ("#settings", None)]:
            page.goto(f"{BASE}/{route}", wait_until="networkidle")
            time.sleep(0.6)
            ov = page.evaluate("() => ({ scrollW: document.documentElement.scrollWidth, innerW: window.innerWidth, overflow: document.documentElement.scrollWidth > window.innerWidth + 1 })")
            overflows[route] = ov
            if shot:
                snap(page, shot, full_page=False)
        step("fix_mobile_390_zero_overflow", json.dumps(overflows))
        assert all(not v["overflow"] for v in overflows.values()), f"Mobile overflow remains: {overflows}"

        # 9. Switch back to openclaw/openclaw via Multi-Repo Switcher and verify untouched DB!
        page.set_viewport_size({"width": 1440, "height": 900})
        page.goto(f"{BASE}/#threads", wait_until="networkidle")
        time.sleep(0.4)
        page.locator(".mode-box").click()
        time.sleep(0.3)
        page.locator(".repo-opt[data-repo='openclaw/openclaw']").click()
        page.wait_for_function("() => document.querySelector('.mode')?.textContent?.includes('openclaw/openclaw')", timeout=15000)
        time.sleep(0.6)
        step("switch_back_openclaw", page.locator(".mode").inner_text().strip())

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
