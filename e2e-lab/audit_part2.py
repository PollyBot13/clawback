"""Real-browser E2E Audit — Part 2:
- Flow 3A: Verify against main on Secrets group (#8, #9, #10 [already fixed on main!], PR #20)
- Flow 3B: Single-thread #5 (PR #17 diff review + Live Close + Live Confirm Bar + Live Reopen) & #7 (Get OpenClaw advice)
- Flow 3C: Single-thread Split scope on #8 (creates real narrow follow-up issue #21 on GitHub + backlink)
- Flow 4:  Follow-up Workspace (#followup/1):
           (a) Author replied detection (real gh comment on #2 -> Check GitHub -> AUTHOR REPLIED)
           (b) Create + link real superseding PR -> merge PR on GitHub -> Check GitHub detects Merged to main -> Stage closures
           (c) Mixed batch commit (#1 Close Fixed on main + #13 Close PR Superseded + #2 Stop tracking locally + #14..16 Hold) + Live Confirm Bar
           (d) Rollback Reopen on #1 -> verify really reopened on GitHub
- Flow 5:  First-click Chat Handoff tab open (expect_page)
- Flow 6:  Decisions Recall (#history), Activity Log (#log), Light mode, Mobile 390px overflow check!
"""
import json, subprocess, time
from pathlib import Path
from playwright.sync_api import sync_playwright

BASE = "http://127.0.0.1:4318"
REPO = "PollyBot13/clawback-e2e-lab"
SECRETS_GROUP = "ee6dd3d4c4dacd24f7fa38b817ff8c6551bcdddc1eea7f0b37cd6d6bde9909c9"
WORKTREE = "/Volumes/PollyFast/OpenClawWork/projects/clawback/e2e-lab/worktree"
SHOTS = Path("/tmp/clawback-e2e-audit")
SHOTS.mkdir(parents=True, exist_ok=True)
REPORT = SHOTS / "part2_report.json"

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

def create_and_push_superseding_pr():
    """Create a real superseding Telegram PR on PollyBot13/clawback-e2e-lab so Follow-up can track & detect merge."""
    branch = "pr/e2e-unified-telegram-topics"
    run = lambda *args: subprocess.check_output(args, cwd=WORKTREE, text=True).strip()
    run("git", "checkout", "main")
    run("git", "checkout", "-B", branch)
    topics_file = Path(WORKTREE) / "src/telegram/topics.mjs"
    topics_file.write_text(
        "// Unified Telegram forum topic lifecycle (supersedes #13, #14, #15, #16; addresses #1, #2)\n"
        "export function listTopics(){ return [] }\n"
        "export function createTopic(name){ return { ok: true, name: String(name || '').trim() } }\n"
        "export function closeTopic(topicId){ return { ok: true, topicId, closed: true } }\n"
        "export function reopenTopic(topicId){ return { ok: true, topicId, closed: false } }\n"
        "export function deleteTopicConfirmed(topicId, confirmToken){\n"
        "  if(confirmToken !== 'DELETE:' + topicId) throw new Error('Exact administrator confirmation required')\n"
        "  return { ok: true, deleted: topicId, confirmed: true }\n"
        "}\n"
    )
    run("git", "add", "src/telegram/topics.mjs")
    run("git", "commit", "-m", "feat(telegram): unified forum topic lifecycle with admin delete confirmation")
    run("git", "push", "-u", "origin", branch, "--force")
    run("git", "checkout", "main")
    out = subprocess.check_output(
        [
            "gh", "api", f"repos/{REPO}/pulls", "-X", "POST",
            "-f", "title=feat(telegram): unified forum topic lifecycle with opt-in gate & admin confirmation",
            "-f", "body=Supersedes #13, #14, #15, and #16 with Co-authored-by attribution. Addresses #1 and #2.",
            "-f", f"head={branch}",
            "-f", "base=main",
        ],
        text=True,
    )
    pr = json.loads(out)
    return pr["number"], branch

def main():
    with sync_playwright() as p:
        browser = p.chromium.launch(headless=True)
        ctx = browser.new_context(viewport={"width": 1440, "height": 900})
        page = ctx.new_page()

        page.on("console", lambda m: console_errors.append({"type": m.type, "text": m.text}) if m.type == "error" else None)
        page.on("pageerror", lambda err: page_errors.append(str(err)))
        page.on("response", lambda r: failed_requests.append({"url": r.url, "status": r.status}) if r.status >= 400 else None)

        page.goto(f"{BASE}/#threads", wait_until="networkidle")
        time.sleep(0.5)
        clear_jobs_bar(page)
        mode_txt = page.locator(".mode").inner_text().strip()
        step("start_part2", f"mode='{mode_txt}'")
        assert REPO in mode_txt, f"Expected active repo {REPO}, got {mode_txt}"

        # =====================================================================
        # FLOW 3A: Verify against main on Secrets Group (contains #10 already fixed on main!)
        # =====================================================================
        sec_url = f"{BASE}/#group/{SECRETS_GROUP}"
        page.goto(sec_url, wait_until="networkidle")
        time.sleep(0.8)
        snap(page, "15_secrets_group_before_verify.png")

        verify_btn = page.get_by_role("button", name="Verify against main", exact=True)
        assert verify_btn.count() > 0, "Verify against main button missing on Secrets group"
        verify_btn.click()
        time.sleep(1.2)
        # Navigate away briefly to verify background job survives!
        page.goto(f"{BASE}/#threads", wait_until="networkidle")
        time.sleep(1.0)
        res_v = wait_job_complete(page, "Verify against main", timeout_s=240)
        step("verify_against_main_secrets", json.dumps(res_v))
        if res_v["ok"]:
            page.locator("#jobs-bar .jobs-quick-link").first.click()
            time.sleep(1.0)
        else:
            page.goto(sec_url, wait_until="networkidle")
            time.sleep(0.8)
        vdet = page.locator("details.verify-attach")
        if vdet.count():
            vdet.locator("summary").click()
            time.sleep(0.3)
        snap(page, "16_secrets_group_after_verify.png")
        adv_sec = page.locator(".advice-card").inner_text().strip() if page.locator(".advice-card").count() else ""
        step("secrets_advice_after_verify", adv_sec[:700].replace("\n", " | "))
        clear_jobs_bar(page)

        # =====================================================================
        # FLOW 3B: Single-thread #5 (PR #17 Diff Review + Live Close + Live Reopen)
        # =====================================================================
        issue5_url = f"{BASE}/#case/{REPO.lower().replace('/', '%2F')}%235"
        page.goto(issue5_url, wait_until="networkidle")
        time.sleep(0.8)
        snap(page, "17a_single_thread_5.png")

        # Test PR Diff Review via #5 -> Review PR #17 diff -> (or #7 -> PR #19)
        diff_link = page.locator("a").filter(has_text="diff →").first
        if not diff_link.count():
            issue7_url = f"{BASE}/#case/{REPO.lower().replace('/', '%2F')}%237"
            page.goto(issue7_url, wait_until="networkidle")
            time.sleep(0.8)
            diff_link = page.locator("a").filter(has_text="diff →").first
        if diff_link.count():
            diff_href = diff_link.get_attribute("href")
            diff_link.click()
            page.wait_for_selector(".filelist details", timeout=30000)
            time.sleep(0.6)
            page.locator(".filelist details summary").first.click()
            time.sleep(0.4)
            snap(page, "17_pr_diff_review.png")
            step("pr_diff_review", f"url={page.url} href={diff_href} files={page.locator('.filelist details').count()}")
        else:
            step("pr_diff_review", "No linked PR diff link visible on #5 or #7")

        # Return to #5: test Single-thread Live Close (No longer applicable) + Live Confirm Bar + Live Reopen!
        page.goto(issue5_url, wait_until="networkidle")
        time.sleep(0.8)
        page.locator(".choices button[data-name='Propose closure']").click()
        time.sleep(0.5)
        cat_sel = page.get_by_label("Closure reason")
        if cat_sel.count():
            cat_sel.select_option("No longer applicable")
            time.sleep(0.3)
        snap(page, "17b_single_close_form.png")
        page.locator(".editor footer button.primary").click()
        time.sleep(0.5)
        conf5 = page.locator(".editor .live-confirm-bar button.primary").first
        snap(page, "17c_single_live_confirm.png", full_page=False)
        conf5_lbl = conf5.inner_text().strip() if conf5.count() else "NONE"
        if conf5.count():
            conf5.click()
        page.wait_for_function("() => location.hash.startsWith('#decision/') || location.hash.startsWith('#thread-followup/')", timeout=40000)
        time.sleep(1.0)
        snap(page, "17d_single_closed_decision.png")
        gh5_closed = json.loads(subprocess.check_output(["gh", "issue", "view", "5", "--repo", REPO, "--json", "state,stateReason,comments"], text=True))
        step("single_5_live_closed", f"confirm_btn='{conf5_lbl}' landed={page.url} gh_state={gh5_closed['state']} reason={gh5_closed.get('stateReason')} comments={len(gh5_closed.get('comments',[]))}")

        # Test Reopen on #5 (via Edit decision -> Keep open -> Reopen & keep open OR direct Reopen button!)
        reopen_btn = page.get_by_role("button", name="Reopen", exact=True)
        if reopen_btn.count():
            reopen_btn.click()
            time.sleep(2.5)
        else:
            # Click Edit decision link on #decision/ page, choose Keep open, click Reopen & keep open + confirm
            edit_link = page.get_by_role("link", name="Edit decision")
            if edit_link.count():
                edit_link.click()
                time.sleep(0.8)
                page.locator(".choices button[data-name='Keep open']").click()
                time.sleep(0.4)
                reopen_cta = page.locator(".editor footer button.primary").first
                step("single_5_reopen_cta", f"label='{reopen_cta.inner_text().strip()}'")
                reopen_cta.click()
                time.sleep(0.5)
                rc = page.locator(".editor .live-confirm-bar button.primary").first
                if rc.count():
                    rc.click()
                time.sleep(3.0)
        gh5_reopened = json.loads(subprocess.check_output(["gh", "issue", "view", "5", "--repo", REPO, "--json", "state"], text=True))
        step("single_5_live_reopened", f"gh_state_after_reopen={gh5_reopened['state']}")

        # =====================================================================
        # FLOW 3C: Single-thread Split scope on #8 -> creates real narrow issue #21 on GitHub!
        # =====================================================================
        issue8_url = f"{BASE}/#case/{REPO.lower().replace('/', '%2F')}%238"
        page.goto(issue8_url, wait_until="networkidle")
        time.sleep(0.8)
        page.locator(".choices button[data-name='Split scope']").click()
        time.sleep(0.6)
        try:
            page.wait_for_function(
                "() => /Drafted by OpenClaw|Using default split/i.test(document.querySelector('.editor')?.textContent || '')",
                timeout=90000,
            )
        except Exception:
            pass
        time.sleep(0.4)
        snap(page, "18_split_scope_draft.png")
        split_title = page.get_by_label("New narrow issue title").input_value()
        step("split_scope_draft", f"title='{split_title}'")

        split_submit = page.locator(".editor footer button.primary").first
        split_btn_txt = split_submit.inner_text().strip()
        split_submit.click()
        time.sleep(0.6)
        has_split_confirm = page.locator(".editor .live-confirm-bar").count() > 0
        if has_split_confirm:
            page.locator(".editor .live-confirm-bar button.primary").first.click()
        page.wait_for_function("() => location.hash.startsWith('#thread-followup/') || location.hash.startsWith('#decision/')", timeout=40000)
        time.sleep(1.0)
        snap(page, "19_split_scope_created.png")
        gh_issues_after_split = json.loads(subprocess.check_output(["gh", "issue", "list", "--repo", REPO, "--state", "all", "--limit", "30", "--json", "number,title,state"], text=True))
        new_issues = [x for x in gh_issues_after_split if x["number"] > 20]
        gh8_comments = json.loads(subprocess.check_output(["gh", "issue", "view", "8", "--repo", REPO, "--json", "comments"], text=True)).get("comments", [])
        step("split_scope_github_verified", f"btn='{split_btn_txt}' had_live_confirm={has_split_confirm} landed={page.url} new_issues={new_issues} parent_comments={len(gh8_comments)}")

        # =====================================================================
        # FLOW 4: Follow-up Workspace (#followup/1) — Author Replied, Superseding PR Merge, Mixed Batch, Reopen!
        # =====================================================================
        subprocess.check_output([
            "gh", "issue", "comment", "2", "--repo", REPO,
            "--body", "Thanks for tracking this! Happy to keep quiet closeout opt-in and wait for the unified Telegram topic PR."
        ], text=True)
        step("gh_comment_2", "Posted real author reply comment on #2")

        page.goto(f"{BASE}/#followup/1", wait_until="networkidle")
        time.sleep(0.8)
        check_gh = page.get_by_role("button", name="Check GitHub", exact=True).first
        check_gh.click()
        time.sleep(4.0)
        snap(page, "20_followup_author_replied.png")
        fu_text_a = page.locator("main").inner_text()
        has_author_replied = "Author replied" in fu_text_a or "AUTHOR REPLIED" in fu_text_a
        step("followup_author_replied", f"detected={has_author_replied}")

        # (4B) Create & link a REAL superseding PR on PollyBot13/clawback-e2e-lab, then merge it!
        sup_pr_num, sup_branch = create_and_push_superseding_pr()
        step("created_superseding_pr", f"PR #{sup_pr_num} ({sup_branch})")

        pr_input = page.locator("input[placeholder*='#231400'], input[aria-label*='PR']").first
        pr_input.fill(f"#{sup_pr_num}")
        page.get_by_role("button", name="Link PR", exact=True).click()
        time.sleep(3.0)
        snap(page, "21_followup_pr_linked_open.png")
        step("followup_pr_linked", f"linked #{sup_pr_num}")

        # Squash-merge the superseding PR on GitHub!
        subprocess.check_output(["gh", "pr", "merge", str(sup_pr_num), "--squash", "--delete-branch", "--repo", REPO], text=True)
        step("merged_superseding_pr", f"Squash-merged PR #{sup_pr_num} on GitHub")
        time.sleep(2.0)

        # Click Check GitHub -> verify Merged to main + Stage N closures!
        page.get_by_role("button", name="Check GitHub", exact=True).first.click()
        time.sleep(4.0)
        snap(page, "22_followup_pr_merged_stage.png")
        merged_visible = "Merged to main" in page.locator("main").inner_text()
        stage_btn = page.locator("button").filter(has_text="Stage ").first
        step("followup_pr_merged_detected", f"merged_visible={merged_visible} stage_btn='{stage_btn.inner_text().strip() if stage_btn.count() else 'NONE'}'")

        # (4C) Stage closures -> customize mixed batch: #1 Close Fixed on main, #13 Close PR Superseded, #2 Stop tracking locally, #14..16 Hold!
        if stage_btn.count():
            stage_btn.click()
            time.sleep(0.6)
        fu_selects = page.locator("select[aria-label^='Action for']")
        fu_count = fu_selects.count()
        for i in range(fu_count):
            sel = fu_selects.nth(i)
            lbl = sel.get_attribute("aria-label") or ""
            if "#2 " in lbl or lbl.endswith("#2"):
                sel.select_option("stop_tracking")
            elif "#1 " in lbl or lbl.endswith("#1"):
                sel.select_option("close_fixed")
            elif "#13" in lbl:
                sel.select_option("close_superseded")
            elif any(f"#{n}" in lbl for n in [14, 15, 16]):
                sel.select_option("hold_pr")
        time.sleep(0.5)
        snap(page, "23_followup_mixed_staged.png")

        fu_cta = page.locator(".decision footer button.primary").last
        fu_cta_txt = fu_cta.inner_text().strip()
        fu_cta.click()
        time.sleep(0.6)
        fu_conf = page.locator(".live-confirm-bar button.primary").first
        snap(page, "23b_followup_live_confirm.png", full_page=False)
        fu_conf_lbl = fu_conf.inner_text().strip() if fu_conf.count() else "NONE"
        if fu_conf.count() and fu_conf.is_visible():
            fu_conf.click()
        time.sleep(5.0)
        snap(page, "24_followup_after_batch.png")

        st1 = json.loads(subprocess.check_output(["gh", "issue", "view", "1", "--repo", REPO, "--json", "state,stateReason"], text=True))
        st13 = json.loads(subprocess.check_output(["gh", "pr", "view", "13", "--repo", REPO, "--json", "state"], text=True))
        st2 = json.loads(subprocess.check_output(["gh", "issue", "view", "2", "--repo", REPO, "--json", "state"], text=True))
        step("followup_batch_github_verified", f"cta='{fu_cta_txt}' confirm='{fu_conf_lbl}' #1={st1} #13={st13} #2={st2}")

        # (4D) Test Reopen rollback on #1 from Closed disclosure!
        closed_det = page.locator("details").filter(has_text="Closed ·").first
        if closed_det.count():
            closed_det.locator("summary").click()
            time.sleep(0.4)
            reopen1 = closed_det.locator(".completed-row").filter(has_text="#1 ").get_by_role("button", name="Reopen")
            if not reopen1.count():
                reopen1 = closed_det.locator(".completed-row").filter(has_text="#1 ·").get_by_role("button", name="Reopen")
            if reopen1.count():
                reopen1.first.click()
                time.sleep(3.0)
                st1_after = json.loads(subprocess.check_output(["gh", "issue", "view", "1", "--repo", REPO, "--json", "state"], text=True))
                step("followup_reopen_1_verified", f"#1_after_reopen={st1_after}")
            else:
                step("followup_reopen_1_verified", "Could not locate Reopen button for #1 inside Closed disclosure")

        # =====================================================================
        # FLOW 5: First-Click Chat Handoff Tab Open (expect_page)
        # =====================================================================
        chat_btn = page.get_by_role("button", name="Open review chat ↗")
        if not chat_btn.count():
            chat_btn = page.locator("button").filter(has_text="Open review chat").first
        if chat_btn.count():
            try:
                with ctx.expect_page(timeout=20000) as new_pg_info:
                    chat_btn.first.click()
                new_pg = new_pg_info.value
                time.sleep(2.0)
                step("first_click_chat_handoff", f"opened tab cleanly -> {new_pg.url}")
                new_pg.close()
            except Exception as e:
                step("first_click_chat_handoff", f"FAILED on first click: {e}")

        # =====================================================================
        # FLOW 6: Decisions Recall (#history), Activity Log (#log), Light Mode, Mobile 390px
        # =====================================================================
        page.goto(f"{BASE}/#history", wait_until="networkidle")
        time.sleep(0.6)
        hist_search = page.locator("input[type='search']").first
        if hist_search.count():
            hist_search.fill("telegram")
            time.sleep(0.4)
        snap(page, "25_decisions_recall.png")
        step("decisions_recall", f"cards={page.locator('.card').count()}")

        page.goto(f"{BASE}/#log", wait_until="networkidle")
        time.sleep(0.8)
        first_log_row = page.locator(".log-list .log-child, .log-list .log-entry .log-row").first
        if first_log_row.count():
            first_log_row.click()
            time.sleep(0.3)
        snap(page, "26_activity_log_live.png")
        log_txt = page.locator("main").inner_text()
        has_executed = "Executed" in log_txt or "executed" in log_txt
        step("activity_log", f"has_executed={has_executed}")

        # Light Mode check on Follow-up
        page.goto(f"{BASE}/#settings", wait_until="networkidle")
        time.sleep(0.5)
        page.get_by_label("Color mode").select_option("light")
        time.sleep(0.4)
        page.goto(f"{BASE}/#followup/1", wait_until="networkidle")
        time.sleep(0.7)
        snap(page, "27_light_mode_followup.png")
        # Restore Dark mode!
        page.goto(f"{BASE}/#settings", wait_until="networkidle")
        time.sleep(0.4)
        page.get_by_label("Color mode").select_option("dark")
        time.sleep(0.3)

        # Mobile 390x844 overflow check across key screens
        page.set_viewport_size({"width": 390, "height": 844})
        overflows = {}
        for route, shot in [("#threads", "28a_mobile_threads.png"), ("#followup/1", "28b_mobile_followup.png"), ("#log", "28c_mobile_log.png"), ("#settings", "28d_mobile_settings.png")]:
            page.goto(f"{BASE}/{route}", wait_until="networkidle")
            time.sleep(0.6)
            ov = page.evaluate("() => ({ scrollW: document.documentElement.scrollWidth, innerW: window.innerWidth, overflow: document.documentElement.scrollWidth > window.innerWidth + 1 })")
            overflows[route] = ov
            if route in ("#followup/1", "#log"):
                snap(page, shot)
        step("mobile_390_overflow", json.dumps(overflows))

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
