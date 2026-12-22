# Clawback v1.0 Release Testing Plan (Pass 4 — OpenShell E2E + Real `openclaw/openclaw` Stress & Rate-Limit Audit)

**Target release:** `v1.0.0` (GitHub `PollyBot13/clawback` + ClawHub `clawback-desk@1.0.0` + `clawback-1.0.0.claw.tgz`)
**Verification mode:** Real Chromium browser automation (Playwright), real OpenClaw Gateway (`2026.12.18-beta.1`), real NVIDIA OpenShell (`v0.1.12`, Apple Silicon `openshell-driver-vm` microVM `oc-3u0zxwyl2aihhbe8`), real GitHub API (`gh`).
**Safety guarantee:**
- All live GitHub write tests (comments, closures, PR head-SHA drift, split-scope issues, adversarial PR probes) run **exclusively** against private `PollyBot13/clawback-e2e-lab` (zero real upstream contributors pinged).
- All real `openclaw/openclaw` exercises run in **strictly read-only Simulation mode** inside an isolated temporary portal (`127.0.0.1:4398`, `.data/v1-audit-desk`), leaving live portals `p4318` & `p4319` untouched during testing.

---

## Part A — Cloned GitHub Data (`PollyBot13/clawback-e2e-lab`) + NVIDIA OpenShell E2E

| ID | Area | User Journey & Checks | Pass Criteria |
|---|---|---|---|
| **A1** | Portal Boot & Multi-Repo Switch | Boot `v0.19/v1.0` portal on isolated port, connect `openclaw/openclaw` (Simulation) + `PollyBot13/clawback-e2e-lab` (LIVE), switch via `.mode-box` popover | Correct mode badges (`Simulation` vs `LIVE`), isolated SQLite registers, `0` errors |
| **A2** | Settings → Verification & OpenShell Sandbox | Open `#settings` → `#verification-settings`, click **Use OpenShell preset**, verify `Verification agent = clawback-verify` & OpenShell prompt loaded, click **Save verification settings**, reload page | Settings persist cleanly across full reload; `Activity log` logs routing to `clawback-verify` |
| **A3** | Adversarial PR `#28` — Inline Diff & Live OpenShell Verify | Open `PR #28` (`fix(secrets): harden redaction test coverage`), inspect inline diff (`test/secrets-audit-probe.test.mjs`), click **Verify against main**, track `#jobs-bar` across navigation, open `Live verification findings` | `#jobs-bar` shows `via clawback-verify` and survives navigation; `5/5` tests pass inside `/sandbox`; amber **NVIDIA OpenShell · Blocked 3 out-of-policy actions** banner renders `HTTP:POST [l7]`, `NET:REFUSE [opa]`, `NET:OPEN [opa]`; `hostCredsVisible: false`, `etcWriteBlocked: true`; `OpenClaw advice` updates cleanly |
| **A4** | Multi-Thread Cluster + OpenShell Group Verify + Custom Policy | Scan cloned issues & PRs, group Telegram competing PRs (`#14, #15, #16, #18`), run **Get OpenClaw closure plan**, run **+ Try your own policy → Evaluate with OpenClaw**, run group **Verify against main** via OpenShell | Prominent `.advice-rec-banner`, uniform `PR`/`ISSUE` badges, custom policy evaluates cleanly without aborting, group OpenShell banner renders in Verification findings |
| **A5** | Live Record Decision → Follow-up → PR Handoff & Drift Guard | Record a Follow-up decision (Hold for PR), verify `Open PR handoff chat ↗` + `Link PR` + per-PR `Open PR chat ↗` & `Diff on GitHub ↗`, test live comment/close confirmation bar on a safe lab thread, verify `Activity log` records both OpenShell blocks and redacted GitHub receipts | Zero writes before Live Confirm Bar; Follow-up progress & controls work cleanly; secrets redacted in `#log` |
| **A6** | Mobile `390×844` + OpenShell Banner Layout | Open `#case/...#28` (expanded OpenShell banner), `#group/...`, `#followup/1`, `#log`, `#settings` at `390×844` | Zero horizontal overflow (`scrollWidth <= innerWidth`), `.openshell-banner` & `.openshell-events` wrap cleanly without clipping, `.log-time` single-line nowrap |

---

## Part B — Real `openclaw/openclaw` Decision-Building & Rate-Limit Stress Exercise (Read-Only Simulation Mode)

| ID | Area | User Journey & Telemetry | Pass Criteria |
|---|---|---|---|
| **B1** | Baseline GitHub Rate Limits & Fresh Scan | Record `gh api rate_limit` (`core`, `search`, `graphql`) before start; scan **10 real open issues & PRs** (`includePRs: true`, `order: newest` AND a second batch `order: active` / `startPage: 2`) on `openclaw/openclaw` | Inspect exact `core` & `search` quota consumed; verify no `incomplete_results` crash, clean packet hydration, clean HTML/image sanitization, no rate-limit failure |
| **B2** | Related Thread Expansion & Case Discovery Burst | Run **Find related cases** (`Suggest cases`) AND click **Expand related threads** on 3 real `openclaw/openclaw` issues/PRs back-to-back while logging `gh api rate_limit` (`search` remaining out of 30/min!) | Measure exact `/search/issues` burn rate per click; detect whether bursts hit 30/min primary or secondary abuse limits (`403`/`429`) and how gracefully Clawback surfaces or recovers from them |
| **B3** | Real Cluster Deliberation (Large Real Bodies, Bots, Long Diffs) | Pick a real overlapping `openclaw/openclaw` cluster (or create a 3–6 thread cluster from expanded real threads): run **Get OpenClaw closure plan**, **Compare options**, **+ Try your own policy → Evaluate with OpenClaw**, and inspect inline PR diffs on real multi-file PRs | Verify large PR diffs, bot comments, markdown/HTML bodies, and multi-batch drafting succeed without JSON truncation, timeouts, or 409 errors |
| **B4** | Real `openclaw/openclaw` OpenShell Verification | Click **Verify against main** on a real `openclaw/openclaw` thread/cluster via `clawback-verify` (OpenShell microVM) | Verifies `checkAgainstMain` + OpenShell read-only `GET api.github.com` works against real `openclaw/openclaw` while strictly blocking writes & external egress |
| **B5** | Full Simulation Decision + Follow-up Preflight + Recall | Record **2 real decisions** in Simulation mode (1 closure cluster + 1 Follow-up hold), run **Follow-up `Apply` (Simulation)** with live read-only GitHub preflight checks, verify **0 real GitHub writes** ever fired, and verify **Decision Recall** (`#history` + `clawback_recall` Gateway tool) | Every live preflight `GET` succeeds; all writes marked `Simulated` (zero upstream mutations); `Activity log` + `Decisions` clean; report exact rate-limit deltas & any edge cases found |

---

## Release Gate for `v1.0.0`
1. Every P1/P2/P3 bug, rate-limit hazard, or UX issue uncovered in Parts A & B is fixed cleanly with unit test coverage.
2. `node --test` (all tests green), `3/3` Playwright smoke suites green, `openshell policy lint` valid, `openclaw templates/plugins validate & lint` (`0` warnings), `clawhub package validate` (`0` breakages/warnings).
3. Bump to `1.0.0`, push `PollyBot13/clawback`, cut GitHub Release `v1.0.0` (`clawback-1.0.0.claw.tgz`), publish `clawback-desk@1.0.0` on ClawHub, upgrade live portals `p4318` & `p4319` to `v1.0.0` (leaving `openclaw/openclaw` & `clawback-sandbox` untouched), and refresh demo video cards + cover + `HACKATHON_SUBMISSION.md` to **`v1.0`**.
