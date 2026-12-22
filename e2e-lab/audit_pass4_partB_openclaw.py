#!/usr/bin/env python3
"""
Pass 4 — Part B: Real openclaw/openclaw Decision-Building & GitHub API Rate-Limit Stress Exercise.
Runs STRICTLY in read-only Simulation mode on an isolated portal (127.0.0.1:4397).
NEVER posts, closes, or mutates anything on openclaw/openclaw.
"""
import json
import os
import shutil
import subprocess
import time
import urllib.parse
import urllib.request
from pathlib import Path
from playwright.sync_api import sync_playwright, expect

ROOT = Path(__file__).resolve().parent.parent
DATA_DIR = ROOT / ".data" / "v1-openclaw-stress"
SHOTS_DIR = ROOT / ".data" / "pass4-shots"
PORT = 4397
BASE = f"http://127.0.0.1:{PORT}"
REPO = "openclaw/openclaw"

if DATA_DIR.exists():
    shutil.rmtree(DATA_DIR)
DATA_DIR.mkdir(parents=True)
SHOTS_DIR.mkdir(parents=True, exist_ok=True)


def gh_rate_limit():
    out = subprocess.check_output(
        ["gh", "api", "rate_limit", "--jq", "{core: .resources.core, search: .resources.search}"],
        text=True,
    )
    return json.loads(out)


def api_get(path):
    return json.loads(urllib.request.urlopen(f"{BASE}{path}", timeout=25).read())


def api_post(path, body):
    req = urllib.request.Request(
        f"{BASE}{path}",
        data=json.dumps(body).encode(),
        headers={"Content-Type": "application/json", "Origin": BASE},
        method="POST",
    )
    with urllib.request.urlopen(req, timeout=60) as r:
        return json.loads(r.read())


def wait_for_jobs_idle(timeout_s=180):
    t0 = time.time()
    last = []
    while time.time() - t0 < timeout_s:
        j = api_get("/jobs").get("jobs", [])
        last = j
        if not [x for x in j if x.get("status") == "running"]:
            return j
        time.sleep(2.0)
    raise TimeoutError(f"Jobs still running after {timeout_s}s: {last}")


def main():
    rl_log = []

    def snap_rl(label):
        rl = gh_rate_limit()
        entry = {
            "step": label,
            "core_rem": rl["core"]["remaining"],
            "core_used": rl["core"]["used"],
            "search_rem": rl["search"]["remaining"],
            "search_used": rl["search"]["used"],
            "at": time.strftime("%H:%M:%S"),
        }
        rl_log.append(entry)
        print(
            f"   [RATE] {label}: core={entry['core_rem']}/5000 (used {entry['core_used']}) | "
            f"search={entry['search_rem']}/30 (used {entry['search_used']})",
            flush=True,
        )
        return entry

    env = {
        **os.environ,
        "PORT": str(PORT),
        "CLAWBACK_DIR": str(DATA_DIR),
        "CLAWBACK_CONTROL_URL": "http://127.0.0.1:18789/",
    }
    srv = subprocess.Popen(
        ["node", "template/plugin/portal.js"],
        cwd=str(ROOT),
        env=env,
        stdout=subprocess.PIPE,
        stderr=subprocess.PIPE,
        text=True,
    )
    findings = []
    anomalies = []
    console_errors = []
    page_errors = []
    http_errors = []

    try:
        for _ in range(40):
            try:
                api_get("/repos")
                break
            except Exception:
                time.sleep(0.25)
        else:
            raise RuntimeError("Portal 4397 failed to start")

        snap_rl("baseline")

        with sync_playwright() as pw:
            browser = pw.chromium.launch()
            ctx = browser.new_context(viewport={"width": 1440, "height": 900})
            page = ctx.new_page()
            page.on("console", lambda m: console_errors.append(m.text) if m.type == "error" else None)
            page.on("pageerror", lambda e: page_errors.append(str(e)))
            page.on("response", lambda r: http_errors.append(f"{r.status} {r.url}") if r.status >= 400 else None)

            # ---- B1: Connect openclaw/openclaw (MUST be read-only Simulation!) + Scan 2 batches ----
            print("[B1] Connecting real openclaw/openclaw (read-only Simulation) & scanning 2 batches...", flush=True)
            conn = api_post("/repo/connect", {"repo": REPO})
            t0 = time.time()
            scan1 = api_post("/scan", {"repo": REPO, "limit": 10, "includePRs": True, "order": "newest"})
            t_scan1 = round(time.time() - t0, 1)
            snap_rl("after_scan1_newest_10")

            assert scan1.get("trainingMode") is True, "CRITICAL: openclaw/openclaw MUST be in Simulation mode!"
            assert scan1.get("sandboxWrite") is False, "CRITICAL: openclaw/openclaw MUST NOT have liveWrite!"

            # Configure OpenShell verification agent right away
            api_post("/settings", {
                "verificationAgent": "clawback-verify",
                "verificationPrompt": (
                    "Read-only verification of this openclaw/openclaw thread inside the NVIDIA OpenShell sandbox. "
                    "Use GET https://api.github.com/repos/openclaw/openclaw/issues/<N> (read-only) to inspect status "
                    "and summarize key evidence concisely. Never push, merge, comment, or access external hosts."
                ),
            })

            page.goto(f"{BASE}/#home", wait_until="networkidle")
            expect(page.locator("button.mode-box")).to_contain_text("Simulation · openclaw/openclaw")
            page.screenshot(path=str(SHOTS_DIR / "b1_openclaw_inbox.png"), full_page=True)

            # Check raw HTML img tags or weird rendering on real openclaw issues
            raw_img_count = page.evaluate("() => (document.body.innerText.match(/<img\\s/gi) || []).length")
            if raw_img_count > 0:
                anomalies.append(f"B1: Found {raw_img_count} raw <img> tags in real openclaw/openclaw inbox text")

            # Also scan a second real batch (active order, 10 threads) to test multi-batch load & search quota
            t1 = time.time()
            try:
                scan2 = api_post("/scan", {"repo": REPO, "limit": 10, "includePRs": True, "order": "active"})
                t_scan2 = round(time.time() - t1, 1)
                snap_rl("after_scan2_active_10")
            except Exception as exc:
                t_scan2 = round(time.time() - t1, 1)
                anomalies.append(f"B1 scan2 (active) failed after {t_scan2}s: {exc}")
                scan2 = api_get("/queue")
                snap_rl("after_scan2_error")

            findings.append({
                "id": "B1",
                "status": "PASS" if not any("B1" in a for a in anomalies) else "WARN",
                "detail": f"Connected read-only Simulation; scan1={len(scan1['inbox'])} items ({t_scan1}s), scan2={len(scan2['inbox'])} items ({t_scan2}s), rawImgs={raw_img_count}",
            })

            # ---- B2: Burst test — Find related cases + 3 back-to-back Expand related threads ----
            print("[B2] Stress-testing Find related cases + 3 back-to-back Expand related threads...", flush=True)
            page.goto(f"{BASE}/#home", wait_until="networkidle")
            suggest_btn = page.locator("button:has-text('Find related cases'), button:has-text('Suggest cases')")
            if suggest_btn.count() > 0:
                suggest_btn.first.click()
                jobs = wait_for_jobs_idle(timeout_s=120)
                sjob = next((x for x in jobs if x.get("kind") == "suggest"), None)
                snap_rl("after_suggest_cases")
                if sjob and sjob.get("status") != "done":
                    anomalies.append(f"B2 Suggest cases job ended {sjob.get('status')}: {sjob.get('error')}")
                else:
                    print(f"   Suggest cases done: {sjob.get('summary') if sjob else 'n/a'}", flush=True)

            q = api_get("/queue")
            # Pick 3 distinct real openclaw/openclaw threads (prefer issues with rich titles + a PR)
            real_rows = q.get("inbox", [])[:5]
            expanded_clusters = []
            for idx, r in enumerate(real_rows[:3], 1):
                key = r["packet"]["key"]
                title = r["packet"]["title"][:55]
                print(f"   Expanding #{r['packet']['id']} ({title})...", flush=True)
                page.goto(f"{BASE}/#case/{urllib.parse.quote(key, safe='')}", wait_until="networkidle")
                exp_btn = page.locator("button:has-text('Expand related threads'), button:has-text('Find related threads')")
                if exp_btn.count() == 0:
                    anomalies.append(f"B2: Expand button missing on #{r['packet']['id']}")
                    continue
                exp_btn.first.click()
                jobs = wait_for_jobs_idle(timeout_s=120)
                ejob = jobs[0] if jobs else None
                rl_after = snap_rl(f"after_expand_{idx}_num{r['packet']['id']}")
                if ejob and ejob.get("status") != "done":
                    anomalies.append(f"B2 Expand #{r['packet']['id']} failed ({ejob.get('status')}): {ejob.get('error')}")
                else:
                    print(f"   Expand #{r['packet']['id']} -> {ejob.get('summary') if ejob else ''}", flush=True)
                if rl_after["search_rem"] <= 5:
                    anomalies.append(f"B2 RATE PRESSURE: GitHub Search API dropped to {rl_after['search_rem']}/30 after expand #{idx}")

            q_after_exp = api_get("/queue")
            groups = q_after_exp.get("groups", [])
            findings.append({
                "id": "B2",
                "status": "PASS" if not any("B2" in a for a in anomalies) else "WARN",
                "detail": f"Burst suggest + 3 expands complete; active groups={len(groups)}; lowest search_rem={min(x['search_rem'] for x in rl_log)}/30",
            })

            # ---- B3: Real cluster deliberation (Closure plan, Compare options, Custom policy, Real PR diff) ----
            print("[B3] Running full real cluster deliberation + inline PR diff on openclaw/openclaw...", flush=True)
            target_group = groups[0] if groups else None
            if not target_group:
                # Manually cluster 3 real inbox threads so we always stress-test group deliberation
                sample = q_after_exp["inbox"][:3]
                target_group = api_post("/case/join", {
                    "maintainer": True,
                    "question": f"How should OpenClaw prioritize and handle these {len(sample)} recent threads?",
                    "answer": "Triage core bug fixes ahead of speculative enhancements and request minimal repros where missing.",
                    "items": [{"key": r["packet"]["key"], "version": r["version"], "scope": "member", "reason": "Stress test batch"} for r in sample],
                })

            page.goto(f"{BASE}/#group/{target_group['id']}", wait_until="networkidle")
            page.reload(wait_until="networkidle")
            adv_btn = page.locator("button:has-text('Get OpenClaw advice'), button:has-text('Refresh advice')")
            adv_btn.first.click()
            jobs = wait_for_jobs_idle(timeout_s=150)
            aj = jobs[0] if jobs else None
            snap_rl("after_real_cluster_advise")
            if aj and aj.get("status") != "done":
                anomalies.append(f"B3 Group closure plan failed: {aj.get('error')}")

            page.reload(wait_until="networkidle")
            # Try custom policy evaluation on real openclaw threads
            try_btn = page.locator("button:has-text('+ Try your own policy')")
            if try_btn.count() > 0:
                try_btn.click()
                page.locator(".policy-editor textarea").fill(
                    "Keep verified bugs open for a targeted fix PR; request a minimal reproduction before accepting broad feature changes."
                )
                page.locator("button:has-text('Evaluate with OpenClaw')").click()
                jobs = wait_for_jobs_idle(timeout_s=150)
                evj = jobs[0] if jobs else None
                if evj and evj.get("status") != "done":
                    anomalies.append(f"B3 Evaluate custom policy failed: {evj.get('error')}")
            page.reload(wait_until="networkidle")
            page.screenshot(path=str(SHOTS_DIR / "b3_openclaw_cluster.png"), full_page=True)

            # Inspect a real openclaw/openclaw PR diff!
            q_now = api_get("/queue")
            real_pr = next((r for r in q_now["inbox"] if r["packet"].get("type") == "PR"), None)
            pr_diff_ok = False
            if real_pr:
                page.goto(f"{BASE}/#case/{urllib.parse.quote(real_pr['packet']['key'], safe='')}", wait_until="networkidle")
                dbtn = page.locator(f"a:has-text('Inspect PR #{real_pr['packet']['id']}'), button:has-text('Inspect PR #{real_pr['packet']['id']}')")
                if dbtn.count() > 0:
                    dbtn.first.click()
                    try:
                        expect(page.locator("h1, main pre, .patch-file").first).to_be_visible(timeout=20000)
                        expect(page.locator("main")).to_contain_text("PR #", timeout=15000)
                        pr_diff_ok = True
                    except Exception as exc:
                        anomalies.append(f"B3 Real PR #{real_pr['packet']['id']} diff viewer failed: {exc}")
                snap_rl(f"after_real_pr_diff_{real_pr['packet']['id']}")
            findings.append({
                "id": "B3",
                "status": "PASS" if not any("B3" in a for a in anomalies) else "WARN",
                "detail": f"Real cluster ({len(target_group['items'])} items) advise+eval complete; real PR diff ok={pr_diff_ok}",
            })

            # ---- B4: Real openclaw/openclaw OpenShell Verification ----
            print("[B4] Running Verify against main via NVIDIA OpenShell on real openclaw/openclaw thread...", flush=True)
            verify_target = real_pr or q_now["inbox"][0]
            page.goto(f"{BASE}/#case/{urllib.parse.quote(verify_target['packet']['key'], safe='')}", wait_until="networkidle")
            page.get_by_role("button", name="Verify against main", exact=True).click()
            jobs = wait_for_jobs_idle(timeout_s=150)
            vj = jobs[0] if jobs else None
            snap_rl("after_openclaw_openshell_verify")
            if vj and vj.get("status") != "done":
                anomalies.append(f"B4 OpenShell verify on real openclaw thread failed: {vj.get('error')}")
            else:
                page.reload(wait_until="networkidle")
                vdet = page.locator("details.verify-attach").first
                if vdet.count() > 0:
                    vdet.locator("summary").click()
                    time.sleep(0.3)
                page.screenshot(path=str(SHOTS_DIR / "b4_openclaw_openshell.png"), full_page=True)
            findings.append({
                "id": "B4",
                "status": "PASS" if not any("B4" in a for a in anomalies) else "WARN",
                "detail": f"OpenShell verify on real openclaw #{verify_target['packet']['id']}: status={vj.get('status') if vj else 'none'} ({vj.get('durationMs') if vj else 0}ms)",
            })

            # ---- B5: Simulation Decision Recording + Live Preflight Checks + Zero Real Writes + Recall ----
            print("[B5] Recording real Simulation decision, running live preflight checks, verifying 0 real GitHub writes...", flush=True)
            q_pre = api_get("/queue")
            grp = next((x for x in q_pre["groups"] if x["id"] == target_group["id"]), None)
            assert grp, "Target group missing before B5"
            sim_rows = []
            for idx, it in enumerate(grp["items"]):
                if idx == 0:
                    sim_rows.append({"key": it["key"], "action": "Close", "closeReason": "not_planned", "reason": "Simulated policy test close", "reply": "Simulated maintainer decision test — not sent to GitHub.", "next": "Done"})
                else:
                    sim_rows.append({"key": it["key"], "action": "Keep", "holdReason": "track_pr", "reason": "Hold in Follow-up", "reply": "", "next": "Track follow-up"})
            saved_sim = api_post("/case/record", {
                "maintainer": True,
                "id": grp["id"],
                "version": grp["version"],
                "choice": 0,
                "due": "2026-12-30",
                "reason": "Simulation stress test decision on real openclaw/openclaw cluster.",
                "rows": sim_rows,
            })
            # Execute simulated decision (runs LIVE read-only GitHub preflight GET, ZERO writes!)
            exec_res = api_post("/decision/run", {"id": saved_sim["id"], "dryRun": False})
            snap_rl("after_sim_preflight_run")

            # Verify Follow-up sync (live read-only check)
            page.goto(f"{BASE}/#followup/{saved_sim['id']}", wait_until="networkidle")
            page.reload(wait_until="networkidle")
            chk = page.locator("button:has-text('Check GitHub'), button:has-text('Refresh')")
            if chk.count() > 0:
                chk.first.click()
                time.sleep(2.5)
            snap_rl("after_followup_sync")

            # Verify Activity log shows Simulated writes & Executed GET preflights (ZERO live POST/PATCH!)
            logs = api_get("/log").get("logs", [])
            live_writes = [l for l in logs if l.get("source") == "github" and l.get("effect") == "executed" and any(m in str(l.get("target", "")) for m in ("POST ", "PATCH ", "PUT ", "DELETE "))]
            assert len(live_writes) == 0, f"CRITICAL: Unexpected live write on openclaw/openclaw: {live_writes}"
            sim_writes = [l for l in logs if l.get("effect") == "simulated"]
            page.goto(f"{BASE}/#log", wait_until="networkidle")
            page.screenshot(path=str(SHOTS_DIR / "b5_openclaw_sim_log.png"), full_page=True)

            # Verify recall
            rec = api_post("/recall", {"query": grp["question"].split()[2] if len(grp["question"].split()) > 2 else "openclaw", "limit": 5})
            findings.append({
                "id": "B5",
                "status": "PASS",
                "detail": f"Recorded Simulation D-{saved_sim['id']}; liveWrites=0 (verified!), simWrites={len(sim_writes)}, recallHits={len(rec.get('results', []))}",
            })

            ctx.close()
            browser.close()
    finally:
        srv.terminate()
        try:
            srv.wait(timeout=5)
        except Exception:
            srv.kill()

    start_rl, end_rl = rl_log[0], rl_log[-1]
    report = {
        "part": "B (Real openclaw/openclaw Simulation & Rate-Limit Stress)",
        "findings": findings,
        "anomalies": anomalies,
        "rate_limit_delta": {
            "core_used_in_run": end_rl["core_used"] - start_rl["core_used"],
            "core_remaining_end": end_rl["core_rem"],
            "search_min_remaining": min(x["search_rem"] for x in rl_log),
            "search_end_remaining": end_rl["search_rem"],
            "timeline": rl_log,
        },
        "console_errors": console_errors,
        "page_errors": page_errors,
        "http_errors": http_errors,
    }
    print("\n=== PART B REPORT ===")
    print(json.dumps(report, indent=2))
    if console_errors or page_errors or http_errors:
        raise SystemExit(1)


if __name__ == "__main__":
    main()
