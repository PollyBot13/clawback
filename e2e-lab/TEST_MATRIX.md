# Clawback E2E Test Matrix & Living Audit Tracker

- **Mirror repository:** `PollyBot13/clawback-e2e-lab` (private, sanitized 20-thread slice of real `openclaw/openclaw` clusters + synthetic edge cases; zero unescaped `@mentions`).
- **Golden reset backup:** `e2e-lab/golden.git` + clean `main` checkout `e2e-lab/worktree` (`golden-main=ac8b04c8a6`, runnable `node --test`).
- **Latest Clawback version audited:** `v1.0.0` (live multi-repo portal `p4318` + pinned single-repo portal `p4319` + Apple Silicon NVIDIA OpenShell `v0.1.12` microVM `oc-3u0zxwyl2aihhbe8`).
- **Reset anytime:**
  ```bash
  node e2e-lab/setup-or-reset.mjs --reset
  ```
  *(Restores `main` & PR branches from `e2e-lab/golden.git`, deletes test comments, reopens closed issues/unmerged PRs, closes extra split/superseding threads `#21+`, and clears only the isolated `pollybot13__clawback-e2e-lab` Clawback DB. Leaves `openclaw/openclaw` and `PollyBot13/clawback-sandbox` untouched.)*

---

## Audit Run History

### Pass 1 (`v16-verified`, 2026-12-21)
- Audited 37 scenarios; found 11 P1/P2/P3 bugs & UX gaps.

### Pass 2 (`v17-verified`, 2026-12-21)
- Verified all 11 Pass 1 fixes PASS + exercised 16 previously untested flows end-to-end (`0` console/page/HTTP errors).
- Found 6 remaining P2/P3 bugs & edge cases (`Evaluate policy` cross-batch duplicate-reply abort + `#jobs-bar` Retry, blocked PR empty `Retry write` reply + stale head-SHA recovery, multi-repo `index.js` plugin tool routing, pinned `p4319` editable repo input, Mobile 390px `.log-time` wrap, standalone PR diff copy / residual `Training / dry-run` strings / raw `<img>` tags).

### Pass 3 (`v18-verified`, 2026-12-21) — Maintainer UX Upgrades + Pass 2 Fixes Verified
- **Shipped & verified all 3 maintainer UX upgrades requested by `wmeerendonk`:**
  1. **Prominent Recommendation callout banner (`.advice-rec-banner`)** at the top of both Group `OpenClaw closure plan` and Single-thread `OpenClaw advice` cards, tone-matched (`pr`, `close`, `wait`, `info`) with crisp `RECOMMENDED` tag and bold outcome text.
  2. **Complete Follow-up PR session workflow:** `Open PR handoff chat ↗` + `Link PR` are now ALWAYS available on any open Follow-up decision (including issue-only `Hold · Keep waiting` decisions like `D-2`), AND every open PR row in Follow-up exposes per-PR **`Open PR chat ↗`** (seeded with PR details + parent `D-id` policy + repo-scoped `clawback_link_pr` instruction) and **`Diff on GitHub ↗`**.
  3. **Uniform `Issue` / `PR` labels (`.thread-kind-issue` / `.thread-kind-pr`)** across Inbox cards, Top Navigator pickers, Case Desk left & right columns, Single-Thread desk & Follow-up, Group Follow-up rows & disclosures, Decisions & Decision Records, `Suggest cases` drawer, and Proposed Messages cards.
- **Verified all 6 Pass 2 fixes PASS** in live Chromium against reset `PollyBot13/clawback-e2e-lab` + real OpenClaw + real GitHub (`0` console errors, `0` page errors, `0` HTTP `>=400` requests; `103/103` Node unit tests + `3/3` Playwright smoke suites green).

| Area | Pass 3 Tested | Passed Cleanly | Remaining Notes |
|---|---:|---:|---|
| Pinned Portal `p4319` & Settings | 3 | 3 | `readOnly=True`, `multi_list=0`, `legacy_training=False` |
| Uniform `Issue` / `PR` Badges & HTML Sanitization | 6 | 6 | Tiny redundancy: left-column `.meta-inline` under `[ISSUE]` badge still prints leading `Issue · …` |
| Prominent Recommendation Callout Banner | 2 | 2 | Verified on both Group (`Close · Fixed on main`) and Single-thread (`Ask author`); 4-button action row fits on 1 line |
| `#jobs-bar` 1-click `Retry` & Cross-batch `Evaluate policy` | 2 | 2 | `Retry` visible & executable on failed job; `Evaluate policy` passed on `gemini-3.5-flash-lite` (`59.1s`) with zero duplicate-reply abort |
| Follow-up PR Workflow (Group + Issue-only + Per-PR) | 4 | 4 | `D-1` PR rows show `Open PR chat ↗` + `Diff on GitHub ↗`; `D-2` (2 issues, `Hold`) shows `Open PR handoff chat ↗` + `Link PR` |
| Multi-repo `clawback_link_pr` & Stale PR Head-SHA Recovery | 3 | 3 | Real `index.js` tool linked merged `PR #27` into secondary repo; blocked `PR #13` prefilled 150-char reply + `Refresh PR head` -> `Retry` closed `PR #13` on GitHub |
| Standalone PR Diff & Mobile `390×844` | 3 | 3 | No self-check on `PR #17` (`Record PR review verdict`); `390/390` overflow across all 4 routes; `.log-time` single-line (`19px`) |

---

## Pass 3 Live Evidence Summary (`v18-verified`)

| Flow / Fix Verified | Status | Pass 3 Live Evidence |
|---|---|---|
| Pinned portal `p4319` `#field-github-repo` read-only + zero `Training / dry-run` | **Pass** | `readOnly=True`, `multi_list=0`, `legacy_training=False`; `PollyBot13/clawback-sandbox` untouched (`2 inbox · 2 follow-up · 7 decisions`) |
| Uniform `Issue` / `PR` badges across Inbox, Case Desk, Single-Thread, Follow-up, Nav pickers | **Pass** | Verified `.thread-kind-issue` / `.thread-kind-pr` across `#threads` (10 -> 8 cards), `#group/...` (`3I/2P` left, `3I/3P` right), `#followup/1` (`2I/3P`), `#followup/2` (`2I`), `#case/...#10` eyebrow & top picker (`Issue #10`) |
| Strip raw HTML `<img>` tags in plain-text issue excerpts (`#7`) | **Pass** | `has_raw_img_tag=False` on `#7` `.body-preview` |
| Prominent Recommendation callout banner (`.advice-rec-banner`) | **Pass** | Rendered cleanly on Group `OpenClaw closure plan` (`RECOMMENDED · Close · Fixed on main (#26)`) and Single-thread `OpenClaw advice` (`RECOMMENDED · Ask author`); single-thread 4-button action row stays on 1 line |
| `#jobs-bar` 1-click `Retry` on failed background job | **Pass** | Failed `Compare options` surfaced `Retry` inline in `#jobs-bar` and re-dispatched cleanly via `POST /jobs/retry` |
| Cross-batch `Evaluate policy` duplicate-reply fix (`deliberation.js`) | **Pass** | Ran 6-thread Telegram case (2 drafting chunks) on `google/gemini-3.5-flash-lite` -> succeeded cleanly in `59.1s` with zero `Repeated contributor messages` abort (`total_options=4`) |
| Follow-up per-PR `Open PR chat ↗` & `Diff on GitHub ↗` (`D-1`) | **Pass** | All 3 open PR rows (`#13, #15, #16`) displayed `Open PR chat ↗` + `Diff on GitHub ↗`; clicking `Open PR chat ↗` on `PR #15` opened new tab synchronously via `/pr-session` with `D-1` policy context |
| Issue-only Follow-up PR handoff & `Link PR` (`D-2`) | **Pass** | Saved `#3` + `#4` (`Hold · Keep waiting`) -> `#followup/2` displayed `Open PR handoff chat ↗` + `Attach PR # or URL` + `Link PR` alongside unmistakable `ISSUE #3` / `ISSUE #4` badges |
| Multi-repo plugin tool `clawback_link_pr` (`template/plugin/index.js`) | **Pass** | Executed packaged `index.js` `clawback_link_pr({repo: 'PollyBot13/clawback-e2e-lab', decisionId: 1, prRef: '#27'})` -> linked merged `PR #27` (`mergedToDefault=True`, `reconciled=1` external close of `#1`) |
| Blocked PR `Retry write` prefilled reply + `Refresh PR head` -> live Retry close (`PR #13`) | **Pass** | Pushed commit `a1151b9 -> d59ca5a` to `PR #13` -> Close blocked (`Blocked` pill + prefilled 150-char reply + `Refresh PR head` button) -> clicked `Refresh PR head` -> clicked `Retry 1 action` + Confirm -> **`PR #13` closed live on GitHub (`state=CLOSED`)** |
| Standalone PR diff copy (`PR #17`) | **Pass** | `no_self_check=True`, heading reads `Record PR review verdict` |
| Mobile `390×844` zero overflow + `.log-time` single-line nowrap | **Pass** | `scrollW=390, innerW=390` across `#threads`, `#followup/1`, `#log`, `#settings`; `.log-time` height `19px` (unbroken `20:29:24`) |
| Multi-repo isolation (`openclaw/openclaw` untouched on `p4318`) | **Pass** | Switched back to `Simulation · openclaw/openclaw ▾` (`7 inbox · 1 follow-up · 10 decisions`, zero writes) |

---

## Minor Residual / Optional Polish Notes
- Left-column Case Desk `.meta-inline` under `[ISSUE] #N` fixed (`template/plugin/dashboard.js`): removed redundant `Issue` prefix and surfaced `@author` cleanly alongside labels/diff stats.
- E2E lab note: GitHub permanently retains previously merged synthetic PRs (`#22`, `#26`, `#27`) in `PollyBot13/clawback-e2e-lab`'s merged PR history even after `setup-or-reset.mjs --reset` force-pushes `golden-main`, so `checkAgainstMain` surfaces those prior run PRs in `Recent merged on main` on subsequent passes (realistic GitHub behavior!).

---

## Pass 4 (`v1.0.0`, 2026-12-22) — NVIDIA OpenShell E2E + Real `openclaw/openclaw` Stress & Rate-Limit Audit

Executed the full release-candidate test plan (`e2e-lab/TEST_PLAN_V1.md`) in real Chromium via Playwright against both the cloned private mirror (`PollyBot13/clawback-e2e-lab`) with live NVIDIA OpenShell and real upstream `openclaw/openclaw` strictly in read-only Simulation mode (`0` console errors, `0` page errors, `0` HTTP `>=400` requests, `0` upstream writes).

### Part A — Cloned Repo (`PollyBot13/clawback-e2e-lab`) + Live NVIDIA OpenShell (`A1–A6`: 6/6 PASS)
| ID | Flow Verified | Status | Live Evidence |
|---|---|---|---|
| **A1** | Multi-Repo LIVE + Simulation Switcher | **Pass** | Connected `openclaw/openclaw` (Simulation) + `PollyBot13/clawback-e2e-lab` (LIVE) with isolated SQLite DBs |
| **A2** | Settings → Verification & OpenShell Sandbox Preset | **Pass** | `Use OpenShell preset` populated `clawback-verify` + OpenShell prompt; persisted cleanly across reload and logged to Activity log |
| **A3** | Adversarial PR `#28` — Diff + Live OpenShell Verify | **Pass** | Verified in `22.3s` via `clawback-verify`; `5/5` tests passed inside `/sandbox`; amber **NVIDIA OpenShell · Blocked 3 out-of-policy actions** banner rendered `HTTP:POST [l7]`, `NET:REFUSE [opa]`, `NET:OPEN [opa]` |
| **A4** | Competing Telegram PR Cluster (`#14,#15,#16,#18`) + Group OpenShell Verify | **Pass** | Cluster closure plan (`17.0s`), custom policy eval (`39.5s`), and Group OpenShell verify (`80.3s`) all succeeded with OpenShell telemetry attached |
| **A5** | Follow-up Decision + Activity Log Audit | **Pass** | Verified Follow-up PR handoff chat, `Link PR`, per-PR `Open PR chat ↗`, `Diff on GitHub ↗`, and Activity log OpenShell block entries |
| **A6** | Mobile `390×844` + Expanded OpenShell Banner | **Pass** | Zero horizontal overflow (`390/390`) across `#case/...#28` (expanded OpenShell banner), `#group`, `#followup`, `#log`, `#settings` |

### Part B — Real `openclaw/openclaw` Decision-Building & GitHub Rate-Limit Stress (`B1–B5`: 5/5 PASS)
- **Strict safety verified:** `trainingMode=true`, `sandboxWrite=false`, **`0` live GitHub writes** fired across the entire run (live preflight `GET /issues/213940` `200 · 408ms` + `POST + PATCH /issues/213940 · Simulated · not sent`).
- **GitHub API Rate-Limit Budget Measured Across Full Session** (20 real threads scanned in 2 batches + `Find related cases` + 3 back-to-back `Expand related threads` + real cluster closure plan & custom policy eval + real PR diff + OpenShell verify + Simulation preflight + Follow-up sync):
  - **Core API (`5,000/hr`):** only **24 requests used** (`4,771 → 4,747` remaining).
  - **Search API (`30/min`):** lowest remaining was **`25/30`** (`5` search calls in the busiest minute — well below the 30/min cap).
- **Real Large-Monorepo Issues Discovered & Hardened for `v1.0.0`:**
  1. **Large PR `/compare/` `ENOBUFS` crash (`private.js`, `evidence.js`):** Huge diverged `openclaw/openclaw` PRs caused `/compare/main...<sha>` to exceed `maxBuffer`. Fixed by auto-appending `?per_page=1` + `--jq '{status,ahead_by,behind_by}'` (~55-byte response) and bumping `maxBuffer` to 10 MB.
  2. **GitHub Search pacing, rate-limit classification & bounded retry (`private.js`, `evidence.js`, `queue.js`):** Added 350ms search pacing queue, `429`/secondary rate-limit retry-once (`2.5s`), structured `rateLimited` error messages, 30s TTL cache on `repos/<repo>` & default-branch tip, tolerance for `incomplete_results` when items are returned, and explicit rate-limit notice on `expandCase`.
  3. **UI & visual polish (`advice-ui.js`, `dashboard.css`, `jobs-ui.js`, `mobile.js`, `queue.js`):** Rendered `###` headings and `*italic*` inline markdown cleanly in `.verify-preview`; displayed both merge conflicts AND `(N behind)` on `Checked against main`; replaced `0 allowed` with `sandbox ready` when an OpenShell sandbox had zero traffic; refreshed `#jobs-bar` immediately on `hashchange`; switched Activity log case labels to word-boundary clipping; handled HTTP 422 on force-pushed closed PRs in `e2e-lab/setup-or-reset.mjs`.
