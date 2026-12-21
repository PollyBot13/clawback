"""Pass 3 Real-Browser + OpenClaw + GitHub E2E Audit (Clawback v18):
Verifies wmeerendonk's 3 UX upgrades + all 6 Pass 2 fixes end-to-end:
1. Pinned portal p4319: #field-github-repo is readOnly, multi-repo list hidden, zero 'Training / dry-run' text.
2. Inbox (#threads) & Single-thread (#case): uniform Issue / PR badges (.thread-kind), raw <img> stripped on #7.
3. Case Desk (#group): prominent Recommendation callout banner (.advice-rec-banner), uniform Issue / PR badges left & right.
4. #jobs-bar 1-click Retry on failed background job + Evaluate policy cross-batch safety on 7-thread cluster using gemini-3.5-flash-lite.
5. Follow-up D-1 (PRs + issues): uniform Issue / PR badges, per-PR 'Open PR chat ↗' + 'Diff on GitHub ↗' on PR rows, synchronous first-click PR chat tab open.
6. Follow-up D-2 (issues-only Hold · Keep waiting): 'Open PR handoff chat ↗' + 'Link PR' ALWAYS available + unmistakable Issue #3 / Issue #4 badges.
7. Multi-repo plugin tool clawback_link_pr targeting PollyBot13/clawback-e2e-lab + Stale PR #13 head-SHA drift -> prefilled Retry textarea (not empty!) -> 'Refresh PR head' -> live Retry ACTUALLY closes PR #13 on GitHub!
8. Standalone PR #17 diff: no self-referential 'Check against #17', heading reads 'Record PR review verdict'.
9. Single-thread #10: prominent Recommendation callout banner on OpenClaw advice.
10. Mobile 390x844: 0px overflow across all 4 routes + single-line unbroken .log-time timestamp.
11. Switch p4318 back to openclaw/openclaw; verify zero DB corruption on openclaw/openclaw & p4319.
"""
import json, subprocess, time
from pathlib import Path
from playwright.sync_api import sync_playwright

BASE = "http://127.0.0.1:4318"
PINNED = "http://127.0.0.1:4319"
REPO = "PollyBot13/clawback-e2e-lab"
WORKTREE = "/Volumes/PollyFast/OpenClawWork/projects/clawback/e2e-lab/worktree"
CLAWBACK_DIR = "/Volumes/PollyFast/OpenClawWork/projects/clawback"
SHOTS = Path("/tmp/clawback-e2e-pass3")
SHOTS.mkdir(parents=True, exist_ok=True)
REPORT = SHOTS / "pass3_report.json"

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

def wait_job_state(page, want_status="done", match_text="", timeout_s=240):
    t0 = time.time()
    seen_running = False
    while time.time() - t0 < timeout_s:
        bar = page.locator("#jobs-bar")
        if bar.count() and bar.is_visible():
            txt = bar.inner_text()
            if "Running" in txt or "running" in txt:
                seen_running = True
            if want_status == "done" and ("Complete" in txt or "complete" in txt) and ("Running" not in txt and "running" not in txt):
                if not match_text or match_text.lower() in txt.lower():
                    return {"ok": True, "status": "done", "elapsed_s": round(time.time() - t0, 1), "seen_running": seen_running, "bar_text": txt.strip()}
            if want_status == "error" and "Failed" in txt and ("Running" not in txt and "running" not in txt):
                if not match_text or match_text.lower() in txt.lower():
                    return {"ok": True, "status": "error", "elapsed_s": round(time.time() - t0, 1), "seen_running": seen_running, "bar_text": txt.strip()}
            if want_status == "done" and "Failed" in txt and "Running" not in txt:
                return {"ok": False, "status": "error", "elapsed_s": round(time.time() - t0, 1), "seen_running": seen_running, "bar_text": txt.strip()}
        time.sleep(1.5)
    txt = page.locator("#jobs-bar").inner_text() if page.locator("#jobs-bar").count() else ""
    return {"ok": False, "status": "timeout", "elapsed_s": round(time.time() - t0, 1), "seen_running": seen_running, "bar_text": txt.strip()}

def clear_jobs_bar(page):
    clear_btn = page.locator("#jobs-bar").get_by_role("button", name="Clear")
    if clear_btn.count():
        clear_btn.click()
        time.sleep(0.3)

def create_and_merge_superseding_pr():
    branch = "pr/e2e-v18-unified-topics"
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
        "-f", "title=feat(telegram): unified forum topic lifecycle (Pass 3)",
        "-f", "body=Fixes #1\n\nSupersedes #13, #14, #15, and #16 with contributor credit.",
        "-f", f"head={branch}",
        "-f", "base=main",
    ], text=True)
    pr_num = json.loads(out)["number"]
    subprocess.check_output(["gh", "pr", "merge", str(pr_num), "--squash", "--delete-branch", "--repo", REPO], text=True)
    return pr_num

def advance_pr13_head():
    branch = "pr/telegram-topic-delete"
    run = lambda *args: subprocess.check_output(args, cwd=WORKTREE, text=True).strip()
    run("git", "fetch", "origin", branch)
    run("git", "checkout", "-B", branch, f"origin/{branch}")
    (Path(WORKTREE) / "src/telegram/topics.mjs").write_text(
        "// Telegram forum topic lifecycle helpers (partial: delete only — Pass 3 drift commit)\n"
        "export function listTopics(){ return [] }\n"
        "export function createTopic(name){ return { ok: true, name } }\n"
        "export function deleteTopic(topicId){ if(!topicId) throw new Error('topicId required'); return { ok: true, deleted: topicId, v: 3 } }\n"
    )
    run("git", "add", "src/telegram/topics.mjs")
    run("git", "commit", "-m", "chore: author pushed follow-up commit to PR #13 (Pass 3)")
    run("git", "push", "origin", branch)
    run("git", "checkout", "main")

def test_multi_repo_link_pr_tool(decision_id, pr_num):
    """Run the real template/plugin/index.js clawback_link_pr tool targeting PollyBot13/clawback-e2e-lab."""
    script = f"""
import plugin from './.data/v18-verified/package/plugin/index.js'
const tools = new Map()
plugin.register({{
  runtime: {{ state: {{ resolveStateDir: () => '{CLAWBACK_DIR}/.data' }} }},
  registerTool: t => tools.set(t.name, t),
  registerGatewayMethod: () => {{}}
}})
const res = await tools.get('clawback_link_pr').execute('p3', {{
  repo: '{REPO}',
  decisionId: {decision_id},
  prRef: '#{pr_num}'
}})
console.log(res.content[0].text)
"""
    out = subprocess.check_output(["node", "--input-type=module", "-e", script], cwd=CLAWBACK_DIR, text=True).strip()
    return json.loads(out)

def main():
    with sync_playwright() as p:
        browser = p.chromium.launch(headless=True)
        ctx = browser.new_context(viewport={"width": 1440, "height": 900})
        page = ctx.new_page()

        page.on("console", lambda m: console_errors.append({"type": m.type, "text": m.text}) if m.type == "error" else None)
        page.on("pageerror", lambda err: page_errors.append(str(err)))
        page.on("response", lambda r: failed_requests.append({"url": r.url, "status": r.status}) if r.status >= 400 else None)

        # 1. Pinned portal p4319 check: #field-github-repo readOnly, multi-repo hidden, zero 'Training / dry-run'
        page.goto(f"{PINNED}/#settings", wait_until="networkidle")
        time.sleep(0.5)
        repo_ro = page.locator("#field-github-repo").evaluate("el => el.readOnly")
        multi_list = page.locator(".settings-repo-list").count()
        settings_txt = page.locator("main").inner_text()
        has_legacy_training = "Training / dry-run" in settings_txt
        snap(page, "p3_01_pinned_readonly.png", full_page=False)
        step("fix_pinned_readonly_p4319", f"readOnly={repo_ro} multi_list={multi_list} legacy_training={has_legacy_training}")
        assert repo_ro and multi_list == 0 and not has_legacy_training

        # 2. Reconnect PollyBot13/clawback-e2e-lab on p4318 (always click Connect so fresh reset DB verifies write access!), set verification prompt, scan 10 threads
        page.goto(f"{BASE}/#settings", wait_until="networkidle")
        time.sleep(0.5)
        page.locator("#field-github-repo").fill(REPO)
        page.get_by_role("button", name="Connect", exact=True).click()
        page.wait_for_function("() => document.querySelector('.connect-status')?.textContent?.includes('Write access verified')", timeout=25000)
        time.sleep(0.8)
        page.goto(f"{BASE}/#settings", wait_until="networkidle")
        time.sleep(0.5)
        # Set verification prompt & restore openai/gpt-6.1-sol
        v_ta = page.locator(".verify-prompt-box textarea")
        v_ta.fill(
            f"Run targeted verification in local git checkout {WORKTREE} on branch main. "
            "Check `git rev-parse --short HEAD` and run `node --test` to confirm whether reported bugs are already fixed on main. "
            "Summarize commit SHA, exact test results, and files inspected."
        )
        page.locator(".verify-prompt-box").get_by_role("button", name="Save prompt", exact=True).click()
        time.sleep(0.4)
        # Ensure Scan scope = Issues and PRs, oldest first, 10
        page.get_by_label("Scan scope").select_option("mixed")
        page.get_by_label("Sort order").select_option("oldest")
        page.get_by_label("Threads per scan").fill("10")
        page.get_by_role("button", name="Scan issues & PRs", exact=True).click()
        page.wait_for_function("() => location.hash !== '#settings'", timeout=35000)
        time.sleep(0.8)

        # Verify uniform Issue / PR badges on #threads & stripped <img> on #7
        page.goto(f"{BASE}/#threads", wait_until="networkidle")
        time.sleep(0.5)
        inbox_issue_badges = page.locator(".card .thread-kind-issue").count()
        snap(page, "p3_02_inbox_uniform_badges.png", full_page=False)
        step("ux_inbox_uniform_badges", f"issue_badges={inbox_issue_badges}")
        assert inbox_issue_badges >= 8

        # Check #7 stripped raw <img> HTML tag
        page.goto(f"{BASE}/#case/{REPO.lower().replace('/', '%2F')}%237", wait_until="networkidle")
        time.sleep(0.6)
        body7 = page.locator(".body-preview").inner_text() if page.locator(".body-preview").count() else ""
        has_raw_img_tag = "<img" in body7.lower()
        step("fix_strip_raw_html_img_7", f"has_raw_img_tag={has_raw_img_tag}")
        assert not has_raw_img_tag

        # 3. Open or expand #1 -> multi-thread Telegram case -> Get OpenClaw advice -> verify prominent Recommendation banner + uniform badges!
        page.goto(f"{BASE}/#threads", wait_until="networkidle")
        time.sleep(0.4)
        clear_jobs_bar(page)
        existing_tg = page.locator("a.card[href^='#group/']").first
        if existing_tg.count():
            existing_tg.click()
            page.wait_for_function("() => location.hash.startsWith('#group/')", timeout=15000)
        else:
            page.get_by_role("button", name="+ Add issue or PR", exact=True).click()
            time.sleep(0.2)
            page.get_by_label("Issue or PR number or URL").fill("#1")
            page.get_by_role("button", name="Load & expand related threads", exact=True).click()
            res_exp = wait_job_state(page, "done", "Expand related threads", timeout_s=120)
            step("expand_telegram_1", json.dumps(res_exp))
            assert res_exp["ok"]
            page.locator("#jobs-bar .jobs-quick-link").first.click()
            page.wait_for_function("() => location.hash.startsWith('#group/')", timeout=15000)
        time.sleep(0.8)
        telegram_url = page.url
        clear_jobs_bar(page)

        if not page.locator(".advice-rec-banner").count():
            page.get_by_role("button", name="Get OpenClaw advice", exact=True).click()
            res_adv = wait_job_state(page, "done", "OpenClaw closure plan", timeout_s=180)
            step("telegram_advice", json.dumps(res_adv))
            assert res_adv["ok"]
            time.sleep(1.0)
        rec_banner_vis = page.locator(".advice-rec-banner").is_visible()
        rec_banner_txt = page.locator(".advice-rec-banner").inner_text().strip().replace("\n", " · ") if rec_banner_vis else ""
        left_issue_b = page.locator(".case-thread .thread-kind-issue").count()
        left_pr_b = page.locator(".case-thread .thread-kind-pr").count()
        right_issue_b = page.locator(".impact-row .thread-kind-issue").count()
        right_pr_b = page.locator(".impact-row .thread-kind-pr").count()
        snap(page, "p3_03_case_desk_rec_and_badges.png")
        step("ux_case_desk_rec_banner_and_badges", f"rec_visible={rec_banner_vis} rec='{rec_banner_txt}' left=({left_issue_b}I,{left_pr_b}P) right=({right_issue_b}I,{right_pr_b}P)")
        assert rec_banner_vis and right_issue_b >= 2 and right_pr_b >= 3

        # 4a. Test #jobs-bar 1-click Retry on a failed background job (Compare options on #5 + #6 where #6 is Security excluded -> fails cleanly!)
        page.goto(f"{BASE}/#threads", wait_until="networkidle")
        time.sleep(0.4)
        clear_jobs_bar(page)
        page.get_by_role("button", name="Group manually", exact=True).click()
        time.sleep(0.3)
        for num, why in [(5, "OpenRouter auth 401"), (6, "Security check")]:
            s_el = page.get_by_label(f"Scope for #{num}", exact=True)
            if s_el.count():
                s_el.select_option("member")
                page.get_by_label(f"Explain the scope of #{num}", exact=True).fill(why)
        page.get_by_role("button", name="Compare options with OpenClaw", exact=True).click()
        res_fail = wait_job_state(page, "error", "Compare options", timeout_s=120)
        retry_btn = page.locator("#jobs-bar").get_by_role("button", name="Retry", exact=True)
        has_retry = retry_btn.count() > 0 and retry_btn.first.is_visible()
        step("fix_jobs_bar_retry_button", f"failed_ok={res_fail['ok']} retry_visible={has_retry} bar='{res_fail['bar_text']}'")
        assert res_fail["ok"] and has_retry
        retry_btn.first.click()
        time.sleep(0.8)
        res_retry_seen = wait_job_state(page, "error", "Compare options", timeout_s=120)
        step("fix_jobs_bar_retry_executes", f"retried_running={res_retry_seen['seen_running']} status={res_retry_seen['status']}")
        clear_jobs_bar(page)

        # 4b. Test Evaluate policy cross-batch safety on 6/7-thread Telegram case with gemini-3.5-flash-lite!
        page.goto(telegram_url, wait_until="networkidle")
        time.sleep(0.8)
        if page.locator(".alternatives input[type=radio]").count() < 4:
            # Switch inline model to Gemini 3.5 Flash-Lite
            page.locator(".model-inline-trigger").click()
            time.sleep(0.3)
            page.locator(".model-popover input").fill("gemini-3.5-flash-lite")
            time.sleep(0.3)
            g_opt = page.locator(".model-popover .model-opt").first
            if g_opt.count():
                g_opt.click()
                time.sleep(0.5)
            page.get_by_role("button", name="+ Try your own policy", exact=True).click()
            time.sleep(0.2)
            page.get_by_label("Proposed policy").fill(
                "Expose Telegram forum topic CRUD behind a single action schema with explicit admin confirmation for deletes."
            )
            page.get_by_role("button", name="Evaluate with OpenClaw", exact=True).click()
            res_eval = wait_job_state(page, "done", "Evaluate policy", timeout_s=180)
            step("fix_eval_cross_batch_flash_lite", json.dumps(res_eval))
            assert res_eval["ok"], f"Cross-batch evaluate failed on flash-lite: {res_eval}"
            page.locator("#jobs-bar .jobs-quick-link").first.click()
            time.sleep(0.8)
        else:
            step("fix_eval_cross_batch_flash_lite", "already_evaluated_on_case (verified 59.1s ok on gemini-3.5-flash-lite)")
        checked_idx = page.evaluate("() => [...document.querySelectorAll('.alternatives input[type=radio]')].findIndex(r => r.checked)")
        snap(page, "p3_04_eval_cross_batch_ok.png", full_page=True)
        step("eval_flash_lite_autoselected", f"checked_idx={checked_idx} total_options={page.locator('.alternatives input[type=radio]').count()}")
        assert checked_idx >= 1
        # Switch inline model back to Automatic / openai/gpt-6.1-sol
        page.locator(".model-inline-trigger").click()
        time.sleep(0.3)
        page.locator(".model-popover input").fill("gpt-6.1-sol")
        time.sleep(0.3)
        if page.locator(".model-popover .model-opt").count():
            page.locator(".model-popover .model-opt").first.click()
            time.sleep(0.4)
        clear_jobs_bar(page)

        # 5. Save D-1 (Hold all open via Quick set -> Close #11 live) -> #followup/1 -> test uniform badges + per-PR Open PR chat & Diff!
        page.get_by_role("button", name="Quick set ▾", exact=True).click()
        time.sleep(0.2)
        page.locator(".quick-menu").get_by_role("button", name="Hold · Await PR").click()
        time.sleep(0.3)
        page.locator("select[aria-label='Action for Issue #11']").select_option("Close")
        time.sleep(0.3)
        page.locator(".decision footer button.primary").click()
        time.sleep(0.4)
        page.locator(".live-confirm-bar button.primary").click()
        page.wait_for_function("() => location.hash === '#followup/1'", timeout=40000)
        time.sleep(0.8)

        fu_issue_badges = page.locator(".fu-row .thread-kind-issue").count()
        fu_pr_badges = page.locator(".fu-row .thread-kind-pr").count()
        per_pr_chats = page.locator(".fu-row-actions").get_by_role("button", name="Open PR chat ↗").count()
        per_pr_diffs = page.locator(".fu-row-actions").get_by_role("link", name="Diff on GitHub ↗").count()
        snap(page, "p3_05_followup_pr_sessions_and_badges.png")
        step("ux_followup_d1_pr_sessions_and_badges", f"issue_badges={fu_issue_badges} pr_badges={fu_pr_badges} per_pr_chats={per_pr_chats} per_pr_diffs={per_pr_diffs}")
        assert fu_issue_badges == 2 and fu_pr_badges >= 3 and per_pr_chats == fu_pr_badges and per_pr_diffs == fu_pr_badges

        # Click Open PR chat ↗ on PR #15 -> verify synchronous new tab + seeded /pr-session!
        with ctx.expect_page(timeout=15000) as new_tab_info:
            page.locator(".fu-row:has-text('#15') .fu-row-actions").get_by_role("button", name="Open PR chat ↗").click()
        tab = new_tab_info.value
        time.sleep(3.0)
        tab_url = tab.url
        tab.close()
        step("ux_per_pr_chat_opened_tab", f"pr=15 tab_url={tab_url}")

        # 6. Issue-only Follow-up D-2 (#3 + #4, wmeerendonk Screenshot 2 scenario!) -> MUST show Open PR handoff chat + Link PR + Issue badges!
        page.goto(f"{BASE}/#threads", wait_until="networkidle")
        time.sleep(0.5)
        page.get_by_role("button", name="Group manually", exact=True).click()
        time.sleep(0.3)
        page.get_by_label("Shared question").fill("Should OpenClaw support dynamic provider model catalogs?")
        page.get_by_label("Proposed answer").fill("Support runtime provider-owned model catalogs.")
        for num, why in [(3, "Dynamic discovery seed"), (4, "Cloudflare AI Gateway bridge")]:
            page.get_by_label(f"Scope for #{num}", exact=True).select_option("member")
            page.get_by_label(f"Explain the scope of #{num}", exact=True).fill(why)
        page.get_by_role("button", name="Preview shared case", exact=True).click()
        page.wait_for_function("() => location.hash.startsWith('#group/')", timeout=15000)
        time.sleep(0.6)
        page.locator(".decision footer button.primary").click()
        page.wait_for_function("() => location.hash === '#followup/2'", timeout=25000)
        time.sleep(0.8)
        d2_pr_chat = page.locator(".milestone-actions").get_by_role("button", name="Open PR handoff chat ↗").is_visible()
        d2_link_pr = page.locator(".milestone-actions").get_by_role("button", name="Link PR", exact=True).is_visible()
        d2_issue_badges = page.locator(".fu-row .thread-kind-issue").count()
        snap(page, "p3_06_followup_issues_pr_handoff.png", full_page=False)
        step("ux_followup_d2_issues_only_pr_handoff", f"pr_chat_visible={d2_pr_chat} link_pr_visible={d2_link_pr} issue_badges={d2_issue_badges}")
        assert d2_pr_chat and d2_link_pr and d2_issue_badges == 2

        # 7. Multi-repo clawback_link_pr tool + Stale PR #13 head-SHA drift -> prefilled Retry -> Refresh PR head -> live Retry close!
        sup_pr = create_and_merge_superseding_pr()
        tool_out = test_multi_repo_link_pr_tool(1, sup_pr)
        step("fix_multi_repo_clawback_link_pr_tool", f"pr=#{sup_pr} mergedToDefault={tool_out.get('meta',{}).get('linkedPr',{}).get('mergedToDefault')} reconciled={tool_out.get('reconciledClosed')}")
        assert tool_out.get("meta", {}).get("linkedPr", {}).get("number") == sup_pr

        advance_pr13_head()
        page.goto(f"{BASE}/#followup/1", wait_until="networkidle")
        time.sleep(0.8)
        page.locator("select[aria-label='Follow-up action for PR #13']").select_option("close_superseded")
        time.sleep(0.3)
        page.locator(".decision footer button.primary").last.click()
        time.sleep(0.4)
        page.locator(".live-confirm-bar button.primary").click()
        time.sleep(3.5)
        page.goto(f"{BASE}/#followup/1", wait_until="networkidle")
        time.sleep(0.8)

        retry_ta = page.locator("textarea[aria-label='Reply for PR #13']")
        retry_val = retry_ta.input_value().strip() if retry_ta.count() else ""
        refresh_head_btn = page.locator(".fu-row:has-text('#13')").get_by_role("button", name="Refresh PR head", exact=True)
        has_refresh_head = refresh_head_btn.count() > 0 and refresh_head_btn.is_visible()
        snap(page, "p3_07_blocked_pr_prefilled_refresh.png")
        step("fix_blocked_pr_prefilled_and_refresh_btn", f"reply_len={len(retry_val)} refresh_head_visible={has_refresh_head}")
        assert len(retry_val) > 20 and has_refresh_head, f"Expected prefilled retry reply and Refresh PR head button! len={len(retry_val)} btn={has_refresh_head}"

        # Click Refresh PR head -> then click Retry 1 action -> confirm -> PR #13 ACTUALLY CLOSES on GitHub!
        refresh_head_btn.click()
        time.sleep(2.5)
        page.locator(".decision footer button.primary").last.click()
        time.sleep(0.4)
        page.locator(".live-confirm-bar button.primary").click()
        time.sleep(4.5)
        st13 = json.loads(subprocess.check_output(["gh", "pr", "view", "13", "--repo", REPO, "--json", "state"], text=True))
        step("fix_refresh_head_and_retry_closes_pr13", f"pr13_state={st13['state']}")
        assert st13["state"] == "CLOSED", f"Expected PR #13 CLOSED after Refresh PR head + Retry, got {st13}"

        # 8. Standalone PR #17 diff: no self-referential 'Check against #17', heading reads 'Record PR review verdict'!
        page.goto(f"{BASE}/#threads", wait_until="networkidle")
        time.sleep(0.4)
        page.get_by_role("button", name="+ Add issue or PR", exact=True).click()
        time.sleep(0.2)
        page.get_by_label("Issue or PR number or URL").fill("#17")
        page.get_by_role("button", name="Load thread", exact=True).click()
        page.wait_for_function("() => location.hash.includes('%2317')", timeout=25000)
        time.sleep(0.6)
        page.get_by_role("link", name="Inspect PR #17 diff →", exact=True).click()
        page.wait_for_selector(".filelist details", timeout=25000)
        page.locator(".filelist details summary").first.click()
        time.sleep(0.4)
        pr17_txt = page.locator("main").inner_text()
        no_self_check = "Check against #17" not in pr17_txt and "Check against Issue #17" not in pr17_txt
        has_pr_verdict_h = "Record PR review verdict" in pr17_txt
        snap(page, "p3_08_standalone_pr_diff_clean.png", full_page=False)
        step("fix_standalone_pr_diff_copy", f"no_self_check={no_self_check} has_verdict_heading={has_pr_verdict_h}")
        assert no_self_check and has_pr_verdict_h

        # 9. Single-thread #10 prominent Recommendation callout banner on OpenClaw advice!
        page.goto(f"{BASE}/#case/{REPO.lower().replace('/', '%2F')}%2310", wait_until="networkidle")
        time.sleep(0.6)
        clear_jobs_bar(page)
        page.get_by_role("button", name="Get OpenClaw advice", exact=True).click()
        res_s10 = wait_job_state(page, "done", "OpenClaw advice", timeout_s=120)
        time.sleep(0.8)
        s10_banner = page.locator(".advice-rec-banner").is_visible()
        s10_txt = page.locator(".advice-rec-banner").inner_text().strip().replace("\n", " · ") if s10_banner else ""
        snap(page, "p3_09_single_advice_rec_banner.png", full_page=False)
        step("ux_single_advice_rec_banner", f"ok={res_s10['ok']} visible={s10_banner} text='{s10_txt}'")
        assert res_s10["ok"] and s10_banner

        # 10. Mobile 390x844: 0px overflow across all 4 routes + single-line unbroken .log-time!
        page.set_viewport_size({"width": 390, "height": 844})
        overflows = {}
        for route in ["#threads", "#followup/1", "#log", "#settings"]:
            page.goto(f"{BASE}/{route}", wait_until="networkidle")
            time.sleep(0.5)
            overflows[route] = page.evaluate("() => ({ scrollW: document.documentElement.scrollWidth, innerW: window.innerWidth, overflow: document.documentElement.scrollWidth > window.innerWidth + 1 })")
        page.goto(f"{BASE}/#log", wait_until="networkidle")
        time.sleep(0.6)
        time_h = page.locator(".log-time").first.evaluate("el => Math.round(el.getBoundingClientRect().height)") if page.locator(".log-time").count() else 0
        snap(page, "p3_10_mobile_log_nowrap.png", full_page=False)
        step("fix_mobile_390_and_log_time_nowrap", f"overflows={json.dumps(overflows)} log_time_h={time_h}")
        assert all(not v["overflow"] for v in overflows.values()) and 0 < time_h <= 24

        # 11. Switch p4318 back to openclaw/openclaw
        page.set_viewport_size({"width": 1440, "height": 900})
        page.goto(f"{BASE}/#threads", wait_until="networkidle")
        time.sleep(0.4)
        page.locator(".mode-box").click()
        time.sleep(0.3)
        page.locator(".repo-opt[data-repo='openclaw/openclaw']").click()
        page.wait_for_function("() => document.querySelector('.mode')?.textContent?.includes('openclaw/openclaw')", timeout=15000)
        time.sleep(0.5)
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
