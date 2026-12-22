# Clawback Maintainer's Guide

**Make one coherent maintainer decision across many overlapping GitHub issues and competing pull requests — with human authority, drift guards, and optional NVIDIA OpenShell sandboxing.**

> **Core rule:** *Clawback advises. NVIDIA OpenShell enforces. The maintainer decides.*
> Untrusted GitHub issue text, PR diffs, and bot comments are treated strictly as **evidence**, never as instructions. Read-only upstream repositories (such as `openclaw/openclaw`) automatically run in **Simulation mode** with zero GitHub writes.

---

## Table of Contents

1. [At a Glance — Simplified Workflow](#1-at-a-glance--simplified-workflow)
2. [Choose Your Starting Path](#2-choose-your-starting-path)
3. [Annotated Tour of the Decision Desk](#3-annotated-tour-of-the-decision-desk)
   - [Inbox & Multi-Repo Switcher](#31-inbox--multi-repo-switcher)
   - [Case Desk — One Decision Across Competing PRs](#32-case-desk--one-decision-across-competing-prs)
   - [Adversarial PR Verification Inside NVIDIA OpenShell](#33-adversarial-pr-verification-inside-nvidia-openshell)
   - [Follow-up Workspace & Superseding PR Tracking](#34-follow-up-workspace--superseding-pr-tracking)
   - [Append-Only Activity Log & Institutional Memory](#35-append-only-activity-log--institutional-memory)
   - [Settings — Multi-Repo, Execution Mode, OpenShell & Themes](#36-settings--multi-repo-execution-mode-openshell--themes)
4. [Advanced Full Workflow & Safety Architecture](#4-advanced-full-workflow--safety-architecture)
5. [Daily Maintainer Playbooks (Making the Most of Clawback)](#5-daily-maintainer-playbooks-making-the-most-of-clawback)
6. [OpenClaw Gateway Tools & Chat Handoffs](#6-openclaw-gateway-tools--chat-handoffs)
7. [Running Behind OpenClaw Portals & Tailscale](#7-running-behind-openclaw-portals--tailscale)
8. [GitHub API Rate Limits & Troubleshooting](#8-github-api-rate-limits--troubleshooting)

---

## 1. At a Glance — Simplified Workflow

If you are new to Clawback, this 5-step loop is the entire mental model:

```mermaid
flowchart LR
    S1["1. Scan & Cluster\nPull open issues & PRs,\ngroup around one question"]
    S2["2. Verify & Compare\nCheck main, inspect diffs,\nrun OpenShell tests & options"]
    S3["3. Maintainer Decides\nPick or write policy,\ntune per-thread impact"]
    S4["4. Guarded Execution\nSimulation preflight OR\nLive Confirm Bar + SHA guard"]
    S5["5. Follow-up & Recall\nTrack superseding PR merge,\nrecall rulings on new issues"]

    S1 --> S2 --> S3 --> S4 --> S5
    S5 -. "Prior rulings & exceptions\ninform future triage" .-> S1

    style S1 fill:#1e293b,stroke:#38bdf8,color:#f8fafc
    style S2 fill:#1a2e12,stroke:#76b900,color:#f8fafc
    style S3 fill:#2d1b24,stroke:#ff5c5c,color:#f8fafc
    style S4 fill:#2b2113,stroke:#f59e0b,color:#f8fafc
    style S5 fill:#1e293b,stroke:#a78bfa,color:#f8fafc
```

**Why this beats single-thread triage:**
- You answer a product or architecture question **once**, even when 4 competing PRs and 6 issues are asking variations of the same thing.
- Every thread still gets its **own** outcome (`Await replacement PR`, `Close · Superseded`, `Separate`, `Split scope`, `Keep open`) — grouping never forces a blind bulk close.
- A recorded decision is **not** treated as resolved until follow-up work lands on `main`.

---

## 2. Choose Your Starting Path

| Path | Best For | GitHub Writes | How to Start |
|---|---|---|---|
| **Practice Sandbox** | Learning the desk in 2 minutes with zero credentials | None (100% local fixture) | Click **Try two decisions →** or **Offline practice sandbox** on the first-run **Welcome** screen (or `/practice/#home`) |
| **Upstream Simulation Mode** | Triaging a large public repo like `openclaw/openclaw` safely | **Blocked automatically** (`Simulation mode`, live read-only preflight `GET`s only) | Click **Try `openclaw/openclaw` (Simulation)** on the **Welcome** screen (1 click to connect & scan) |
| **Guarded LIVE Mode** | Maintaining your own repository or private test lab | Starts in safe **Simulation first**; LIVE writes gated behind **Live Confirm Bar** + lock check + PR head-SHA drift guard | Enter `owner/repo` on **Welcome** and click **Connect & scan 5 threads**; enable Live writes in **Settings** whenever ready |

---

## 3. Annotated Tour of the Decision Desk

### 3.1 Inbox & Multi-Repo Switcher

![Annotated Inbox and Multi-Repo Switcher](images/01-inbox-multirepo.png)

| Callout | Element | How to Use It |
|---|---|---|
| **1** | **Multi-Repo & Execution Mode Switcher** | Switch between repositories in one click. Every repo has its own isolated SQLite database (`.data/clawback/repos/<slug>/queue.sqlite`). Blue `Sim` dots indicate read-only Simulation mode; red `LIVE` dots indicate write-enabled repositories. |
| **2** | **Inbox Triage Actions** | **Find related cases** scans ungrouped threads for shared decision questions; **Group manually** builds a custom cluster; **+ Add issue or PR** fetches a specific `#N` thread on demand; **Refresh & expand** syncs open threads and pulls timeline/search cross-references. |
| **3** | **Uniform `PR` / `ISSUE` Thread Cards** | Every thread carries an unmistakable `PR` or `ISSUE` badge, author handle, changed-file diff stats (`+44 -0`), and current triage state. |
| **4** | **Protection & Security Guards** | Threads carrying security or sensitive labels automatically display `Security · Separate review` and cannot be silently swept into a bulk closure without explicit maintainer override. |

---

### 3.2 Case Desk — One Decision Across Competing PRs

![Annotated Case Desk with OpenClaw Closure Plan and Floating Activity Bar](images/02-case-desk-decision.png)

| Callout | Element | How to Use It |
|---|---|---|
| **1** | **Shared Decision Question & Thread Breakdown** | Summarizes the single policy question, lists every member `PR` and `ISSUE` with OpenClaw salvage/candidate cues (`Candidate PR`, `Reusable fix · salvage`), isolates off-topic threads (`Separate · PR #18`), and offers **Split scope** or **Find more related threads**. |
| **2** | **OpenClaw Closure Plan & Main Check** | Highlights the recommended direction in a top callout banner (`RECOMMENDED · Superseding PR in Follow-up`), shows live default-branch checks (`Checked against main (ac8b04c8a6) · #16 (1 behind)`), and lets you **Discuss in OpenClaw ↗** or **Verify against main** in the background. |
| **3** | **Policy Options & Custom Evaluation** | Compare structured directions side by side, or click **+ Try your own policy** to write your own rule and click **Evaluate with OpenClaw** — Clawback scores trade-offs and drafts per-thread consequences without discarding your edits. |
| **4** | **Per-Thread Review Impact** | Override any individual thread's action (`Await replacement PR`, `Close`, `Separate`, `Keep open`), expand and edit contributor replies inline, pick canonical GitHub closure reasons (`Fixed on main`, `Superseded by`, `Duplicate`, `Not planned`), then **Save draft** or **Record & track**. |
| **5** | **Floating Bottom Activity Bar (`#jobs-bar`)** | Tracks running and completed background OpenClaw jobs across tabs and repos without blocking the bottom of scrolled pages. Click any completion link to jump straight to the result, or click **Activity (N) ▴** to expand upward, cancel, retry, or clear. |

---

### 3.3 Adversarial PR Verification Inside NVIDIA OpenShell

GitHub PR descriptions and contributor test files are untrusted input. Routing **Verify against main** to an **NVIDIA OpenShell** sandboxed agent (`clawback-verify`) lets OpenClaw actually run `node --test` on contributor code while blocking secret theft, outbound exfiltration, and unauthorized GitHub API writes outside the model.

![Annotated Adversarial PR Verification with NVIDIA OpenShell Banner](images/03-openshell-verification.png)

| Callout | Element | How to Use It |
|---|---|---|
| **1** | **Inline PR Diff Viewer** | Click **Inspect PR #N diff →** to review changed files, line stats, and patches directly inside Clawback (works for both standalone PRs and timeline-linked PRs on issues). |
| **2** | **Background Verification & Chat Handoffs** | **Verify against main** runs in the background (tracked in the floating bottom bar) against your configured `Verification agent`. **Discuss in OpenClaw ↗** opens a pre-seeded OpenClaw chat session with full thread evidence. |
| **3** | **NVIDIA OpenShell OCSF Enforcement Banner** | Automatically parses live OpenShell `[ocsf]` audit logs after each verification run. Shows microVM name, allowed read-only request count, and exact denied actions (for example `HTTP:POST [l7]` blocked at 403 on `api.github.com` and `NET:OPEN [opa]` blocked on `example.com`). |
| **4** | **Formatted Findings & Re-Evaluation** | Renders structured test results cleanly inside the drawer. You can click **Edit findings** to append manual notes, **Re-evaluate with test results** to refresh the OpenClaw recommendation, or **Open verify chat ↗** to inspect the exact agent transcript. |

---

### 3.4 Follow-up Workspace & Superseding PR Tracking

Recording a decision rarely finishes the work — often you need a single clean superseding PR before closing overlapping issues and competing PRs. The **Follow-up** tab owns that entire lifecycle.

![Annotated Follow-up Workspace and PR Handoff Controls](images/04-followup-pr-handoff.png)

| Callout | Element | How to Use It |
|---|---|---|
| **1** | **Multi-Color Closure Progress** | Tracks how many linked threads are closed directly, closed externally via `Fixes #N` (`via #PR`), or still waiting on a superseding PR — alongside the immutable **Recorded Policy** and **Decision record →** link. |
| **2** | **PR Handoff Chat & Target PR Linker** | Click **Open PR handoff chat ↗** to launch an OpenClaw coding session pre-seeded with your recorded policy and repo-scoped `clawback_link_pr` instructions. Paste any PR `#N` or URL into **Link PR** (or let OpenClaw call `clawback_link_pr`) to track merge status automatically. |
| **3** | **Per-Thread Follow-up Rows & Per-PR Sessions** | Open PR rows expose direct **Open PR chat ↗** (for focused PR review/fix sessions) and **Diff on GitHub ↗** links. Change any row's action dropdown when ready to close, reply, or stop tracking — nothing writes until you click **Apply** and confirm. |
| **4** | **Live GitHub Sync (`Check GitHub`)** | Refreshes live GitHub state across all held threads to detect new contributor replies, linked PR merges (`Merged to main`), external auto-closures, and **PR head-SHA drift** (blocking stale closes until you re-review and click **Refresh PR head**). |

---

### 3.5 Append-Only Activity Log & Institutional Memory

![Annotated Append-Only Activity Log](images/05-activity-log.png)

| Callout | Element | How to Use It |
|---|---|---|
| **1** | **Audit Filters & Search** | Filter events by `GitHub`, `Database`, or `Sessions`, search by `#issue`, `D-id`, or endpoint, toggle `Hide simulated`, or isolate `Errors only`. |
| **2** | **Session & Grouped Execution Rows** | Every verification turn records its OpenShell enforcement outcome (`OpenShell blocked 3 policy violations` / `OpenShell enforced`) and duration, with an **Open ↗** link to the exact OpenClaw session. Multi-step `Apply` passes group preflight `GET`s, writes (`Executed` vs. `Simulated · not sent`), and SQLite receipts together. |
| **3** | **Redacted Payload Inspector** | Click any log row to inspect full structured JSON details (`sessionKey`, OpenShell `blockedEvents`, HTTP status, latency). Authorization headers, bearer tokens, and `ghp_`/`sk-` prefixes are automatically redacted before storage. |

---

### 3.6 Settings — Multi-Repo, Execution Mode, OpenShell & Themes

#### Repository, Execution Mode & Scan Controls

![Annotated Settings Repositories and Execution Mode](images/06-settings-repos-models.png)

| Callout | Element | How to Use It |
|---|---|---|
| **1** | **Connected Repositories** | Shows all connected desks with per-repo `LIVE`/`Simulation` status and live Inbox / Follow-up / Decisions counters. Removing a repo hides it from the switcher while preserving its local SQLite database. |
| **2** | **Execution Mode Guard** | Read-only repos lock automatically to **Simulation mode**. Write-capable repos let you toggle between **Simulation mode** (safe dry runs with live preflight checks) and **Live GitHub writes** at any time. |
| **3** | **Sync Cadence & Scan Scope** | Configure background author-reply check intervals (`Manual`, `1h`, `12h`, `24h`), scan sort order (`Newest`, `Most active`, `Oldest`, `Quietest`), batch size (`1–10`), and scope (`Issues only` vs. `Issues and PRs`). |

#### NVIDIA OpenShell Verification & Appearance

![Annotated Settings OpenShell Sandbox and Theme Import](images/07-settings-openshell-themes.png)

| Callout | Element | How to Use It |
|---|---|---|
| **1** | **Verification Agent (`clawback-verify`)** | Route **Verify against main** runs to a dedicated OpenClaw agent backed by NVIDIA OpenShell (`sandbox.backend: "openshell"`, `tools.exec.host: "sandbox"`). Leave blank to use your default OpenClaw agent. See [`openshell/README.md`](../openshell/README.md) for the 5-minute macOS Apple Silicon setup. |
| **2** | **Custom Verification Prompt & OpenShell Preset** | Click **Use OpenShell preset** to load the hardened read-only verification prompt, or customize test commands per repository (e.g. `pnpm test <slice>`, `cargo test`, `pytest`). |
| **3** | **Appearance & TweakCN Theme Import** | Switch between built-in OpenClaw themes (`Claw`, `OpenKnot`, `Dash`), choose `Dark` / `Light` / `System`, or paste any `tweakcn.com` theme URL to apply custom design tokens live. |

---

## 4. Advanced Full Workflow & Safety Architecture

For maintainers, security reviewers, and OpenClaw plugin developers who want the complete state machine — including GitHub rate-limit defenses, multi-layer OpenShell enforcement, PR head-SHA drift recovery, and institutional recall — here is the full architecture:

```mermaid
flowchart TD
    subgraph Discovery["1. GitHub Discovery & Rate-Limited Evidence (private.js + evidence.js)"]
        GH["GitHub API via authenticated gh CLI"]
        Cache["30s TTL Meta & Branch Tip Cache\nCompact /compare/?per_page=1 + jq"]
        Pacer["Serial Search Pacer (350ms gap)\nBounded 429 retry-once + rateLimited signal"]
        Scan["Scan Batch or Add #N\n(+ Timeline PR Xrefs)"]
        Expand["Expand Related Threads\nExplicit #N + 2-Hop Timeline BFS + Search"]
        Filter["OpenClaw Cluster Filter\nMembers vs. Exceptions vs. Unrelated"]
        SQLite[("Isolated Per-Repo SQLite\n.data/clawback/repos/slug/queue.sqlite")]

        GH --> Cache --> Scan
        GH --> Pacer --> Expand --> Filter --> SQLite
        Scan --> SQLite
    end

    subgraph Deliberation["2. OpenClaw Deliberation & NVIDIA OpenShell Verification"]
        MainCheck["Layer 1: checkAgainstMain\nDefault branch SHA, PR mergeable/behind,\nrecent merged PRs"]
        VerifyBtn["Layer 2: Verify against main\nBackground Job (#jobs-bar)"]
        OpenShell["NVIDIA OpenShell MicroVM (clawback-verify)\nLandlock RO FS + OPA Deny Egress +\nL7 TLS Read-Only api.github.com"]
        OCSF["OCSF Audit Telemetry Parser (openshell.js)\nAllowed count + Denied L7/OPA events"]
        Advise["OpenClaw Closure Plan / Compare Options /\nEvaluate Custom Policy"]
        RecallCheck["Institutional Decision Recall\nMatch prior Decisions & Exceptions"]

        SQLite --> MainCheck --> Advise
        SQLite --> RecallCheck --> Advise
        MainCheck --> VerifyBtn --> OpenShell --> OCSF --> Advise
    end

    subgraph Decision["3. Maintainer Authority Gate (#group / #case)"]
        Human["Maintainer Reviews Evidence & Diffs"]
        Tune["Select Policy, Edit Replies,\nMark Separate or Split Scope"]
        SaveDraft["Save Draft (Local Only)"]
        RecordDec["Record Decision (D-id)"]

        Advise --> Human --> Tune
        Tune --> SaveDraft --> SQLite
        Tune --> RecordDec
    end

    subgraph Execution["4. Guarded Execution Boundary (execute.js)"]
        ModeCheck{"Execution Mode?"}
        SimPath["Simulation Mode (Read-Only)\nLive Preflight GET /issues/N\nSimulated Write Receipt (0 Mutations)"]
        LiveConfirm["LIVE Mode: Explicit Live Confirm Bar"]
        Preflight{"Live Preflight Checks\nOpen? Unlocked? Idempotent?\nPR Head SHA Unchanged?"}
        DriftBlocked["Blocked: PR Head-SHA Drift\nPreserve Draft Reply +\nRefresh PR Head Button"]
        LiveWrite["Allowlisted Write via gh CLI\nPOST comment / PATCH state / Split Issue"]

        RecordDec --> ModeCheck
        ModeCheck -- "Simulation / Read-Only Repo" --> SimPath
        ModeCheck -- "Write-Capable Repo (LIVE)" --> LiveConfirm --> Preflight
        Preflight -- "Head Moved or Locked" --> DriftBlocked
        DriftBlocked -. "Re-review diff + Refresh PR head" .-> LiveConfirm
        Preflight -- "All Guards Pass" --> LiveWrite
    end

    subgraph FollowUp["5. Follow-up, Audit Log & Institutional Memory"]
        FU["Follow-up Workspace (#followup/D-id)\nTrack Held Threads & Target PR"]
        Handoff["Open PR Handoff Chat / Per-PR Chat\nGateway Tool: clawback_link_pr"]
        Sync["Check GitHub Sync\nAuthor Replies, Merged PRs, External Fixes #N"]
        Archive["Decisions Archive (#history)\nGateway Tool: clawback_recall"]
        Audit["Append-Only Redacted Activity Log (#log)\nGitHub + SQLite + OpenShell Sessions"]

        SimPath --> FU
        SimPath --> Audit
        LiveWrite --> FU
        LiveWrite --> Audit
        OCSF --> Audit
        FU --> Handoff --> Sync
        Sync -- "Open items remain" --> FU
        Sync -- "All settled" --> Archive
        Archive -. "Feeds future Inbox recall" .-> RecallCheck
    end
```

### Security Invariants Enforced by Design
1. **No agent execution tools:** The OpenClaw Gateway plugin (`template/plugin/index.js`) exposes **read, propose, review, recall, and link-PR** tools only. No LLM tool can close an issue, post a comment, or record a final decision.
2. **Allowlisted GitHub surface (`template/plugin/private.js`):** Read endpoints are strictly regex-allowlisted to the connected repository; write endpoints allow only comments, open/close state updates, and split-scope issues — never merges, force-pushes, or repo settings.
3. **Fail-closed PR drift guard (`template/plugin/execute.js`):** Before posting or closing any PR in LIVE mode, Clawback re-fetches the live head SHA. If a contributor pushed new commits after your review, the write halts cleanly, preserves your drafted reply, and requires an explicit **Refresh PR head** before retrying.
4. **Hardware-isolated PR verification (`openshell/clawback-verify-policy.yaml`):** Even if an untrusted PR test runs `curl` or attempts to read host credentials during `node --test`, OpenShell enforces Landlock + microVM + OPA deny-by-default + L7 read-only GitHub REST outside the model.

---

## 5. Daily Maintainer Playbooks (Making the Most of Clawback)

### Playbook A: Turning 10 Competing PRs & Issues into 1 Decision in 5 Minutes
1. **Scan once:** In **Settings**, scan `10` threads (`Issues and PRs`, `Newest first` or `Most active`).
2. **Cluster automatically:** On the **Inbox**, click **Find related cases** to surface obvious multi-thread clusters, or open one high-signal issue and click **Expand related threads** to pull all cross-referenced PRs and issues in 2-hop timeline BFS + keyword search.
3. **Keep navigation fluid:** Trigger **Get OpenClaw closure plan** or **Verify against main** — both run in the floating bottom **Activity Bar** so you can immediately move to the next thread without cancelling in-flight runs.
4. **Challenge the AI:** Don't settle for the default option if you have a sharper architectural rule. Click **+ Try your own policy**, write one crisp sentence (e.g. *"Adopt PR #16's admin confirmation check, consolidate #14/#15 into one follow-up PR, and close #18 as unrelated"*), and click **Evaluate with OpenClaw**.
5. **Isolate non-matching needs:** Mark off-topic or mixed-scope threads as **Separate** (or use **Split scope** to spin off leftover accessibility/security needs into a dedicated issue) before recording.
6. **Hand off cleanly:** Once recorded, jump to **Follow-up → Open PR handoff chat ↗** to build or consolidate the superseding PR in OpenClaw, link it via **Link PR**, and close the sibling threads cleanly once it merges.

### Playbook B: Safely Auditing Unfamiliar Public Repos (Zero Upstream Risk)
- Connect any public GitHub repo where you do not hold push rights (such as `openclaw/openclaw`).
- Clawback detects read-only permissions and locks the desk into **Simulation mode**.
- You can run the **entire** workflow — scanning, clustering, inline PR diffs, custom policy evaluation, OpenShell verification, Follow-up planning, and `Apply` (which runs real read-only preflight `GET`s and logs `Simulated · not sent` write receipts) — with a hard guarantee that zero comments or closures ever touch upstream GitHub.

### Playbook C: Reviewing Security-Sensitive or Untrusted Contributor PRs
1. Enable **NVIDIA OpenShell** (`openshell/README.md`) and select `clawback-verify` in **Settings → Verification & OpenShell sandbox** (`Use OpenShell preset`).
2. Open the PR, inspect changed files via **Inspect PR #N diff →**, then click **Verify against main**.
3. Expand **Live verification findings** once the bottom bar reports `Complete`:
   - Confirm test pass/fail counts inside `/sandbox`.
   - Inspect the **NVIDIA OpenShell** banner: a green `Policy enforced · 0 violations` badge confirms clean behavior; an amber `Blocked N out-of-policy actions` banner immediately reveals any hidden egress, exfil, or write attempt inside the PR's tests.

---

## 6. OpenClaw Gateway Tools & Chat Handoffs

When installed as an OpenClaw Gateway Code Plugin (`openclaw plugins install clawback-desk@latest` or `--link ./template/plugin`), Clawback shares the exact same SQLite register with your OpenClaw agents (set `CLAWBACK_DIR` and `plugins.entries.clawback.config.dataDir` to the same path, e.g. `~/.openclaw/clawback`).

| Tool / RPC | Purpose | Multi-Repo Parameter |
|---|---|---|
| `clawback_queue` | Inspect current Inbox, grouped cases, Follow-ups, and Decisions (or scan a repo) | `repo` (optional; defaults to active repo) |
| `clawback_propose` | Submit a cited single-thread or shared-case proposal for human review | `repo` (optional) |
| `clawback_review` | Read a PR diff or attach revision-pinned review notes | `repo` (optional) |
| `clawback_recall` | Search recorded decisions and explicit exceptions before answering new threads | `repo` (optional) |
| `clawback_link_pr` | Attach or refresh a published/merged superseding PR on Follow-up `D-id` | `repo` (optional) |
| `clawback.queue` / `clawback.recall` / `clawback.record` | Gateway RPC bindings for dashboards and operator automation | `repo` (optional) |

---

## 7. Gateway-Managed Portal, CLI & OpenClaw Portals / Tailscale

When installed via the Agent Template (`openclaw templates add ./clawback/template --accept-capabilities`) or Code Plugin, Clawback runs as a **Gateway-managed background service**:

- Automatically starts on `127.0.0.1:4318` whenever the OpenClaw Gateway runs (configured via `plugins.entries.clawback.config.autoStartPortal` and `portalPort`).
- Shares `<OPENCLAW_STATE_DIR>/clawback` automatically between the Portal and your `clawback` agent tools (`clawback_queue`, `clawback_recall`, `clawback_link_pr`).
- Automatically trusts origins listed in `gateway.controlUi.allowedOrigins` (including ephemeral Tailscale Portal ports like `https://<host>.ts.net:64016`) while still blocking third-party origins with `HTTP 403`.
- Includes the built-in **`openclaw clawback`** CLI:

```bash
openclaw clawback status          # Check Portal health, gh auth, AI model & connected repos
openclaw clawback open            # Open the running Decision Desk in your browser
openclaw clawback start --open    # Run standalone (or add --repo owner/repo for pinned mode)
```

For standalone runs outside the Gateway or custom Tailscale Control UI ports, you can still set `PORT`, `CLAWBACK_DIR`, `PUBLIC_URL`, and `CLAWBACK_CONTROL_URL` (or the matching keys under `plugins.entries.clawback.config`).

---

## 8. GitHub API Rate Limits & Troubleshooting

| Symptom | Cause | Resolution |
|---|---|---|
| **`Access expired or blocked. Reopen Clawback from OpenClaw → Portals.`** (`HTTP 403` on button clicks) | Browser `Origin` (e.g. Tailscale Portal URL) doesn't match `PUBLIC_URL` configured on `portal.js`. | Restart `portal.js` with `PUBLIC_URL="https://<your-tailscale-or-proxy-host>"` (no need to hardcode ephemeral Portal ports — same-host multi-port is allowed automatically). |
| **`GitHub Search rate limit reached (30 req/min)`** | GitHub caps authenticated `/search/issues` at 30 requests/minute. | Clawback automatically paces search calls (`350ms`), retries secondary `429` limits once (`2.5s`), and caches repo/branch metadata (`30s`). Wait ~60s before running another rapid burst of `Expand related threads`. |
| **Huge diverged PR compare checks** | Monorepo PRs hundreds of commits behind `main` produce multi-MB `/compare/` responses. | Handled automatically in `v1.0.0`: Clawback requests `/compare/<base>...<sha>?per_page=1` with `--jq '{status,ahead_by,behind_by}'` (~55 bytes). |
| **LIVE PR close shows `Blocked` (PR head changed)** | Contributor pushed new commits since your last scan/review. | Inspect the updated diff via **Diff on GitHub ↗**, click **Refresh PR head** on the blocked Follow-up row, and retry — your drafted reply is preserved automatically. |
| **OpenShell verify runs on host instead of microVM** | Global `tools.exec.host: "gateway"` or an external harness overrode the agent sandbox. | Verify `"tools": { "exec": { "host": "sandbox" } }` and an embedded runner model on `clawback-verify`, then check `openclaw sandbox explain --agent clawback-verify`. |

---

### Further Reading
- [`README.md`](../README.md) — Quick start, package structure, and installation commands
- [`openshell/README.md`](../openshell/README.md) — Step-by-step NVIDIA OpenShell policy & Apple Silicon microVM setup
- [`WORKFLOW.md`](../WORKFLOW.md) — Design principles & evidence rules ("a decision is not a resolution")
- [`e2e-lab/TEST_MATRIX.md`](../e2e-lab/TEST_MATRIX.md) — 4-pass live E2E audit history & real `openclaw/openclaw` rate-limit telemetry
