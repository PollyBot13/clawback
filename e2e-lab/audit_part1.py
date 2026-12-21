"""Real-browser E2E Audit — Part 1:
- Connect PollyBot13/clawback-e2e-lab in LIVE mode via Settings UI
- Configure per-repo Verification prompt
- Scan issues & PRs
- Flow 1: Intake, + Add issue or PR (Load & expand on #1), Find related cases (Suggest cases), Refresh & expand
- Flow 2: Case Desk, Get OpenClaw advice in background while navigating away (zero cancellation!),
          + Try your own policy -> Evaluate with OpenClaw, inline row actions + canonical Duplicate of #1,
          Live Confirm Bar + real live GitHub execution!
"""
import json, os, subprocess, sys, time
from pathlib import Path
from playwright.sync_api import sync_playwright

BASE = "http://127.0.0.1:4318"
REPO = "PollyBot13/clawback-e2e-lab"
WORKTREE = "/Volumes/PollyFast/OpenClawWork/projects/clawback/e2e-lab/worktree"
SHOTS = Path("/tmp/clawback-e2e-audit")
SHOTS.mkdir(parents=True, exist_ok=True)
REPORT = SHOTS / "part1_report.json"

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

def wait_job_complete(page, match_text="", timeout_s=210):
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

def main():
    with sync_playwright() as p:
        browser = p.chromium.launch(headless=True)
        ctx = browser.new_context(viewport={"width": 1440, "height": 900})
        page = ctx.new_page()

        page.on("console", lambda m: console_errors.append({"type": m.type, "text": m.text}) if m.type == "error" else None)
        page.on("pageerror", lambda err: page_errors.append(str(err)))
        page.on("response", lambda r: failed_requests.append({"url": r.url, "status": r.status}) if r.status >= 400 else None)

        # --- STEP 3: Connect PollyBot13/clawback-e2e-lab via Settings UI ---
        page.goto(f"{BASE}/#settings", wait_until="networkidle")
        page.wait_for_selector("#field-github-repo", timeout=15000)
        snap(page, "01_settings_before.png")

        # Fill repo and click Connect
        page.fill("#field-github-repo", REPO)
        page.get_by_role("button", name="Connect", exact=True).click()
        page.wait_for_function(
            """(repo) => {
                const mode = document.querySelector('.mode');
                return mode && mode.textContent.includes(repo);
            }""",
            arg=REPO,
            timeout=30000,
        )
        time.sleep(0.5)
        mode_text = page.locator(".mode").inner_text().strip()
        connect_status = page.locator(".connect-status").inner_text().strip()
        step("connect_repo", f"mode='{mode_text}' status='{connect_status}'")

        # Ensure Execution mode is Live
        exec_sel = page.get_by_label("Execution mode")
        exec_val = exec_sel.input_value()
        if exec_val != "live":
            exec_sel.select_option("live")
            time.sleep(0.5)
            mode_text = page.locator(".mode").inner_text().strip()
        step("execution_mode", f"selected={exec_sel.input_value()} mode_pill='{mode_text}'")

        # Configure per-repo Verification prompt pointing to local e2e-lab/worktree
        vprompt = (
            f"Inspect the clean local checkout of main at {WORKTREE}. "
            "Read relevant files under src/ and test/ and run `node --test` there "
            "to verify whether the reported issue still reproduces on main or is already fixed on main. "
            "Do not edit files. Return concise findings with main commit SHA, files checked, and exact test output."
        )
        vp_box = page.get_by_label("Prompt for Verify against main")
        vp_box.fill(vprompt)
        page.get_by_role("button", name="Save prompt", exact=True).click()
        time.sleep(0.5)
        v_notice = page.locator("#verification-settings .note").last.inner_text().strip()
        step("save_verify_prompt", v_notice)
        snap(page, "02_settings_e2e_connected.png")

        # Inspect Multi-Repo Switcher popover
        page.locator(".mode-box").click()
        time.sleep(0.3)
        pop_text = page.locator(".mode-popover").inner_text().strip()
        step("repo_switcher_popover", pop_text.replace("\n", " | "))
        snap(page, "03_repo_switcher_popover.png", full_page=False)
        page.locator(".mode-box").click()  # close popover
        time.sleep(0.2)

        # Scan 10 threads (Issues and PRs, oldest first -> loads #1..#10)
        page.get_by_label("Open issues").select_option("oldest")
        page.get_by_label("Scan scope").select_option("mixed")
        page.get_by_label("Threads per scan").fill("10")
        page.get_by_role("button", name="Scan issues", exact=True).click()
        page.wait_for_function("() => location.hash.startsWith('#home') || location.hash.startsWith('#case') || location.hash.startsWith('#group')", timeout=30000)
        time.sleep(1.0)
        snap(page, "04_inbox_after_scan.png")
        step("initial_scan", f"landed at {page.url}, title='{page.title()}'")

        # Navigate to All threads (#threads) to see full intake toolbar
        if not page.url.endswith("#threads"):
            all_threads = page.get_by_role("link", name="All threads")
            if all_threads.count():
                all_threads.first.click()
            else:
                page.goto(f"{BASE}/#threads", wait_until="networkidle")
            time.sleep(0.8)
        snap(page, "05_all_threads_inbox.png")
        inbox_cards = page.locator(".card").count()
        step("all_threads_view", f"visible cards={inbox_cards}")

        # --- FLOW 1A: + Add issue or PR -> Load & expand related threads on #1 (Telegram) ---
        page.get_by_role("button", name="+ Add issue or PR", exact=True).click()
        time.sleep(0.3)
        page.get_by_label("Issue or PR number or URL").fill("#1")
        page.get_by_role("button", name="Load & expand related threads", exact=True).click()
        time.sleep(1.0)
        snap(page, "06_jobs_bar_expand_running.png", full_page=False)
        res_expand = wait_job_complete(page, "Expand", timeout_s=120)
        step("expand_seed_1", json.dumps(res_expand))
        assert res_expand["ok"], f"Expand #1 failed: {res_expand}"

        # Click completion link in #jobs-bar to open the expanded Telegram cluster!
        page.locator("#jobs-bar .jobs-quick-link").first.click()
        time.sleep(1.0)
        snap(page, "07_telegram_cluster_desk.png")
        tg_url = page.url
        tg_heading = page.locator("main h1").first.inner_text().strip() if page.locator("main h1").count() else ""
        tg_eyebrow = page.locator(".eyebrow").first.inner_text().strip() if page.locator(".eyebrow").count() else ""
        step("telegram_cluster_opened", f"url={tg_url} eyebrow='{tg_eyebrow}' heading='{tg_heading}'")

        # Clear completed job from top bar before next test
        clear_btn = page.locator("#jobs-bar").get_by_role("button", name="Clear")
        if clear_btn.count():
            clear_btn.click()
            time.sleep(0.3)

        # --- FLOW 1B: Load #12 (split-scope) & Run Find related cases (Suggest cases) on remaining threads ---
        page.goto(f"{BASE}/#threads", wait_until="networkidle")
        time.sleep(0.6)
        page.get_by_role("button", name="+ Add issue or PR", exact=True).click()
        time.sleep(0.2)
        page.get_by_label("Issue or PR number or URL").fill("#12")
        page.get_by_role("button", name="Load thread", exact=True).click()
        page.wait_for_function("() => location.hash.includes('%2312') || location.hash.includes('#12')", timeout=25000)
        time.sleep(0.6)
        step("loaded_thread_12", f"url={page.url}")

        # Return to #threads and test Find related cases
        page.goto(f"{BASE}/#threads", wait_until="networkidle")
        time.sleep(0.6)
        suggest_btn = page.get_by_role("button", name="Find related cases", exact=True)
        if suggest_btn.count():
            t0 = time.time()
            suggest_btn.click()
            # Wait for cluster-card or note in cluster-results
            page.wait_for_function(
                """() => {
                    const out = document.querySelector('.cluster-results');
                    return out && (out.querySelector('.cluster-card') || /No shared decision clusters|Couldn't|Stopped|Error/i.test(out.textContent));
                }""",
                timeout=180000,
            )
            elapsed = round(time.time() - t0, 1)
            cluster_count = page.locator(".cluster-card").count()
            cluster_text = page.locator(".cluster-results").inner_text().strip()[:600]
            step("suggest_cases", f"{cluster_count} cluster(s) in {elapsed}s", {"preview": cluster_text})
            snap(page, "08_suggest_cases_clusters.png")
            # Open first suggested cluster if any!
            if cluster_count > 0:
                page.locator(".cluster-card").first.get_by_role("button", name="Open case").click()
                time.sleep(0.8)
                step("opened_suggested_cluster", f"url={page.url}")
        else:
            step("suggest_cases", "Button not visible (fewer than 2 ungrouped threads)")

        # Also test Refresh & expand in background from #threads
        page.goto(f"{BASE}/#threads", wait_until="networkidle")
        time.sleep(0.5)
        ref_btn = page.get_by_role("button", name="Refresh & expand", exact=True)
        if ref_btn.count():
            ref_btn.click()
            time.sleep(0.8)
            res_ref = wait_job_complete(page, "Refresh", timeout_s=120)
            step("refresh_and_expand", json.dumps(res_ref))
            clear_btn = page.locator("#jobs-bar").get_by_role("button", name="Clear")
            if clear_btn.count():
                clear_btn.click()
                time.sleep(0.3)

        # --- FLOW 2A: Return to Telegram cluster -> Get OpenClaw advice -> Navigate away while running! ---
        page.goto(tg_url, wait_until="networkidle")
        time.sleep(0.8)
        advise_btn = page.get_by_role("button", name="Get OpenClaw advice")
        if not advise_btn.count():
            advise_btn = page.get_by_role("button", name="Refresh advice")
        advise_btn.first.click()
        time.sleep(1.2)
        # Immediately navigate away to #settings to prove background job survives navigation!
        page.goto(f"{BASE}/#settings", wait_until="networkidle")
        time.sleep(1.0)
        bar_mid = page.locator("#jobs-bar").inner_text().strip() if page.locator("#jobs-bar").count() else ""
        step("bg_job_while_navigated_away", f"at #settings, jobs-bar='{bar_mid}'")
        snap(page, "09_bg_job_navigating_away.png", full_page=False)

        # Wait for advice job to finish while still on #settings!
        res_adv = wait_job_complete(page, "closure plan", timeout_s=210)
        step("telegram_advice_complete", json.dumps(res_adv))
        assert res_adv["ok"], f"Telegram advice job failed: {res_adv}"

        # Click completion link in #jobs-bar to jump back directly to the Telegram case!
        page.locator("#jobs-bar .jobs-quick-link").first.click()
        time.sleep(1.0)
        snap(page, "10_telegram_with_advice.png")
        advice_text = page.locator(".advice-card").inner_text().strip() if page.locator(".advice-card").count() else ""
        step("telegram_advice_rendered", advice_text[:500].replace("\n", " | "))
        clear_btn = page.locator("#jobs-bar").get_by_role("button", name="Clear")
        if clear_btn.count():
            clear_btn.click()
            time.sleep(0.3)

        # --- FLOW 2B: + Try your own policy -> Evaluate with OpenClaw ---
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
            page.wait_for_function(
                """() => Boolean(document.querySelector('.policy-advice'))""",
                timeout=210000,
            )
            elapsed = round(time.time() - t0, 1)
            pa_text = page.locator(".policy-advice").inner_text().strip()[:400]
            step("evaluate_custom_policy", f"completed in {elapsed}s", {"preview": pa_text})
            snap(page, "11_custom_policy_evaluated.png")

        # --- FLOW 2C: Inline row overrides + Canonical Duplicate of #1 + Live Confirm Bar + REAL GitHub execution! ---
        # Find row for #11 (duplicate) and set it to Close -> Duplicate -> #1; keep others as Hold/Keep (or whatever is staged)
        # First inspect all row selects!
        row_selects = page.locator(".impact-row select[aria-label^='Action for']")
        rcount = row_selects.count()
        row_summary = []
        for i in range(rcount):
            sel = row_selects.nth(i)
            lbl = sel.get_attribute("aria-label")
            val = sel.input_value()
            row_summary.append({"label": lbl, "action": val})
        step("rows_before_edit", json.dumps(row_summary))

        # Ensure #11 is Close (Duplicate of #1), and keep #1, #2, #13..#16 open (Keep/Hold) so we transition cleanly to Follow-up AND prove real live GitHub close on #11!
        for i in range(rcount):
            sel = row_selects.nth(i)
            lbl = sel.get_attribute("aria-label") or ""
            if "#11" in lbl:
                sel.select_option("Close")
                time.sleep(0.4)
                # Set Closure reason to Duplicate and Ref to #1
                cr = page.locator("select[aria-label*='#11'][aria-label*='Closure reason']")
                if cr.count():
                    cr.select_option("Duplicate")
                    time.sleep(0.2)
                    # Find Reference input inside same details block
                    det = cr.locator("xpath=ancestor::details[1]")
                    ref_in = det.locator("input[placeholder*='#12345']")
                    if ref_in.count():
                        ref_in.fill("#1")
                        time.sleep(0.2)
            elif any(f"#{n}" in lbl for n in [1, 2, 13, 14, 15, 16]):
                if sel.input_value() not in ("Keep", "Untouched"):
                    sel.select_option("Keep")
                    time.sleep(0.2)

        # Toggle Expand all replies if present
        exp_all = page.get_by_role("button", name="Expand all replies")
        if exp_all.count():
            exp_all.click()
            time.sleep(0.3)

        # Check Follow-up date visibility (should be visible because we have held items!)
        has_due = page.locator("input[type='date']").count() > 0
        step("staged_telegram_plan", f"has_due_date={has_due}")
        snap(page, "12_telegram_staged_actions.png")

        # Click primary CTA to trigger Live Confirm Bar
        cta = page.locator(".decision-cta button.primary, .decision button.primary").last
        cta_label = cta.inner_text().strip()
        step("click_primary_cta", f"label='{cta_label}'")
        cta.click()
        time.sleep(0.6)

        # Check if Live Confirm Bar appeared
        confirm_btn = page.get_by_role("button", name="Confirm & send to GitHub")
        if not confirm_btn.count():
            confirm_btn = page.locator("button").filter(has_text="Confirm").first
        snap(page, "13_live_confirm_bar.png")
        confirm_label = confirm_btn.inner_text().strip() if confirm_btn.count() else "NONE"
        step("live_confirm_bar", f"confirm_btn='{confirm_label}'")

        if confirm_btn.count():
            confirm_btn.click()
            # Wait for redirect to #followup/ or #saved/
            page.wait_for_function("() => location.hash.startsWith('#followup/') || location.hash.startsWith('#saved/')", timeout=45000)
            time.sleep(1.0)
            snap(page, "14_followup_after_live_exec.png")
            step("live_execution_done", f"landed at {page.url}")

        # Verify on REAL GitHub via gh CLI that #11 is actually closed with comment!
        gh_out = subprocess.check_output(
            ["gh", "issue", "view", "11", "--repo", REPO, "--json", "state,stateReason,comments"],
            text=True,
        )
        gh_11 = json.loads(gh_out)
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
