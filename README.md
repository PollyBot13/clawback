# Clawback · Take Back the Backlog

**One maintainer decision across many GitHub issues and competing PRs.**

Clawback is an OpenClaw agent template, Gateway plugin, and local Decision Desk built for open-source maintainers drowning in overlapping issues and competing pull requests. Instead of triaging one GitHub thread at a time, Clawback clusters related issues and PRs around a single decision question, compares substantive policy options, verifies claims against `main`, tracks Follow-up through superseding PR merges, and enforces explicit human confirmation and drift guards before any GitHub write.

> **Clawback advises; the maintainer decides.** Untrusted GitHub text, diffs, and bot comments are treated strictly as evidence, never as instructions. Read-only repositories automatically run in **Simulation mode** with live GitHub preflight checks and zero GitHub writes.
>
> **New to Clawback?** Read the **[Maintainer's Guide (`docs/GUIDE.md`)](docs/GUIDE.md)** for an annotated walkthrough with screenshots, both simplified and full Mermaid workflows, daily playbooks, and Portal/Tailscale setup.

---

## Key Capabilities (`v1.0.1`)

- **Multi-Repo Decision Desk:** Connect and switch between multiple GitHub repositories in one Portal, each with an isolated SQLite register (`.data/clawback/repos/<slug>/queue.sqlite`), plus optional single-repo pinned mode (`CLAWBACK_PRIVATE_REPO`).
- **Simulation vs. Live Execution:** Read-only repos (e.g., `openclaw/openclaw`) automatically run in **Simulation mode** (full local workflow + live read-only GitHub preflight checks + zero writes). Write-capable repos gate every live write (close, reply, split scope, Follow-up batch) behind an explicit **Live Confirm Bar**, idempotency markers, lock checks, and **PR head-SHA drift guards**.
- **Case Desk (`#group/:id`) & Single-Thread Desk (`#case/:key`):**
  - Prominent **Recommended** callout banner on `OpenClaw closure plan` and `OpenClaw advice`.
  - Uniform **`ISSUE`** / **`PR`** badges across Inbox, Case Desk, Single-Thread, Follow-up, Decisions, Drawers, and Top Navigator pickers.
  - Background **Verify against main** runs real local test suites (`node --test` or your custom per-repo Verification prompt), optionally routes through a dedicated **NVIDIA OpenShell** sandboxed agent (`Settings → Verification & OpenShell sandbox`), renders formatted safe-DOM findings + live OpenShell OCSF policy-denial telemetry, and supports manual editing + re-evaluation.
  - **+ Try your own policy → Evaluate with OpenClaw** evaluates a custom rule across multi-batch clusters in the background without losing edits or cancelling on navigation.
  - **Inline PR diff viewer** for both timeline-linked PRs on issues and standalone PRs (`Inspect PR #N diff →`).
  - **Split scope** (single-thread and group-level) drafts narrow follow-up issues, verifies creation, posts reciprocal backlinks, and tracks leftover scope in Follow-up without prematurely staging closure.
- **Floating Bottom Background Activity Bar (`#jobs-bar`):** Long-running OpenClaw jobs (`Get OpenClaw advice`, `Verify against main`, `Evaluate policy`, `Compare options`, `Expand related threads`, `Find related cases`, multi-action Follow-up batches) float cleanly at the bottom of the viewport with dynamic scroll clearance (expanding upward on click), survive tab/case/repo navigation, and offer 1-click **Retry** on failed runs.
- **Follow-up Workspace (`#followup/:id` & `#thread-followup/:key`):**
  - Always-available **Open PR handoff chat ↗** and **Link PR** on open Follow-up decisions, plus per-PR **Open PR chat ↗** and **Diff on GitHub ↗** on open PR rows.
  - Detects live author replies (`Check GitHub`), linked PR merge transitions (`Merged to main`), and GitHub external auto-closures (`Fixes #N` → `via #PR` progress legend).
  - Blocked PR head-SHA drift preserves the attempted reply, offers **Refresh PR head** after re-review, and cleanly retries the intended close/reply.
- **Decision Recall & Append-Only Activity Log (`#history`, `#log`):**
  - Surfaces prior recorded rulings and explicit exceptions on incoming threads (`Use D-1 closure plan`).
  - Redacts tokens/secrets and logs every GitHub read/write, SQLite update, OpenClaw session, and grouped Follow-up `Apply` pass with source/search filters.
- **Themes & Responsive UI:** Built-in Dark/Light themes plus live **TweakCN** CSS theme import, verified zero horizontal overflow down to `390px` mobile.

---

## Architecture & Packaging

The portable OpenClaw package lives in `template/`:

```text
template/
├── package.json              # OpenClaw Agent Template ("openclaw": { "template": "CLAW.md" })
├── CLAW.md                   # Clawback maintainer persona, evidence rules & workflow policy
└── plugin/
    ├── package.json          # Standalone OpenClaw Code Plugin ("clawback-desk")
    ├── openclaw.plugin.json  # Manifest: 5 tools, RPC data bindings, optional dataDir config
    ├── index.js              # Multi-repo Gateway plugin entry (tools + RPC methods)
    ├── portal.js             # Local HTTP Portal server (multi-repo + background jobs)
    ├── queue.js / store.js   # Core desk orchestration & isolated SQLite persistence seam
    ├── repos.js              # Multi-repo registry & zero-loss DB pool
    ├── execute.js / private.js # Guarded idempotent GitHub execution, preflight & SHA guards
    ├── deliberation.js       # Multi-stage OpenClaw policy comparison, evaluation & drafting
    └── *.js / *.css          # Modular zero-build ESM browser UI
```

### OpenClaw Gateway Tools & RPC Bindings

| Surface | Name | Purpose |
|---|---|---|
| Agent Tool | `clawback_queue` | Read inbox, grouped cases, follow-ups & history (or scan a repo) |
| Agent Tool | `clawback_propose` | Submit a cited single-thread or shared-case proposal |
| Agent Tool | `clawback_review` | Inspect a PR diff or attach revision-pinned review notes |
| Agent Tool | `clawback_recall` | Search prior recorded decisions & exceptions (supports `repo`) |
| Agent Tool | `clawback_link_pr` | Link/refresh a published or merged PR on Follow-up `D-id` (supports `repo`) |
| Gateway RPC | `clawback.queue` / `clawback.recall` / `clawback.record` | Operator dashboard bindings |

---

## Quick Start

### Requirements
- **Node.js 22.19+** (Node 24+ recommended; uses built-in `node:sqlite`, zero npm runtime dependencies)
- **OpenClaw CLI** (`2026.12.18-beta.1` or compatible)
- **GitHub CLI (`gh`)** authenticated for private/write repos (public read-only repos also work in Simulation mode)

### 1. Run the Decision Desk Portal locally
```bash
node template/plugin/portal.js
```
Open `http://127.0.0.1:4318` (or connect via **OpenClaw Control UI → Portals**).

Useful environment variables:
- `PORT` — loopback port (default `4318`)
- `CLAWBACK_DIR` — SQLite multi-repo data directory (default `.data/clawback`; set to `~/.openclaw/clawback` or configure `plugins.entries.clawback.config.dataDir` to share the exact register with the Gateway plugin)
- `CLAWBACK_CONTROL_URL` — token-free Control UI base URL for one-click OpenClaw chat handoffs (default `http://127.0.0.1:18789/`)
- `PUBLIC_URL` — optional token-free public origin (e.g. `https://<your-host>.ts.net`) when embedded behind OpenClaw Portals / Tailscale; permits matching-host ephemeral portal ports while blocking third-party origins with `HTTP 403`
- `CLAWBACK_PRIVATE_REPO` + `CLAWBACK_SANDBOX_WRITE=1` — optional single-repo pinned mode

### 2. Install into OpenClaw (Template Agent or Code Plugin)

**Option A — Full Clawback Agent Template (creates dedicated `clawback` agent + `SOUL.md` + bundled plugin):**
```bash
git clone https://github.com/PollyBot13/clawback.git
openclaw templates add ./clawback/template --accept-capabilities
node ~/.openclaw/extensions/clawback/portal.js
```
*(Or download `clawback-1.0.1.claw.tgz` from Releases, unpack with `tar -xzf clawback-1.0.1.claw.tgz`, and run `openclaw templates add ./package --accept-capabilities`.)*

**Option B — Install as a Gateway Code Plugin (adds `clawback_*` tools to existing agents):**
```bash
openclaw plugins validate --root template/plugin --entry ./index.js
openclaw plugins install --link --accept-capabilities ./template/plugin
```
*(On Gateways with an explicit `plugins.allow` allowlist, add `"clawback"` to `plugins.allow` and reload with `openclaw plugins reload clawback`.)*

---

## Security & NVIDIA OpenShell Sandboxing

GitHub issues and PRs are adversarial inputs: an untrusted PR body or test file can attempt prompt injection, secret exfiltration, or unauthorized GitHub API writes during **Verify against main** or **PR Review**.

Clawback separates authority into two explicit boundaries:
1. **Application layer (built-in):** Strict allowlisted GitHub endpoints (`private.js`), live preflight lock & PR head-SHA verification (`execute.js`), idempotency markers, token redaction in `activity_log`, and explicit human **Live Confirm Bars**.
2. **Runtime sandbox layer (NVIDIA OpenShell + `@openclaw/openshell-sandbox`):** Configure a dedicated `clawback-verify` OpenClaw agent backed by NVIDIA OpenShell with [`openshell/clawback-verify-policy.yaml`](openshell/clawback-verify-policy.yaml) (full setup in [`openshell/README.md`](openshell/README.md)):
   - **Hardware MicroVM + Landlock filesystem isolation:** Only `/sandbox` (mirrored repo checkout) and `/tmp` are writable; host `~/.openclaw/credentials`, `~/.ssh`, and `gh` tokens are unreachable, and `/etc` / `/usr` writes fail with `Permission denied`.
   - **Default-deny egress (OPA proxy):** Arbitrary outbound requests (`curl https://example.com/exfil`) are denied (`NET:OPEN DENIED [engine:opa]`).
   - **L7 REST method enforcement (`api.github.com:443`):** Supervisor TLS termination permits `GET`/`HEAD`/`OPTIONS` for read-only verification (`HTTP 200`) while blocking `POST`/`PATCH`/`PUT`/`DELETE` (`HTTP 403 policy_denied`, `X-OpenShell-Policy: github_readonly_api`, `HTTP:POST DENIED [engine:l7]`) — making it impossible for a prompt-injected verification turn to bypass Clawback's Live Confirm Bar.
   - **UI & Audit Log Telemetry:** Clawback automatically attaches the OpenShell microVM badge, policy hash, and blocked OCSF events inside the **Verification findings** drawer and **Activity log**.

---

## Testing & Reproducible E2E Lab

```bash
# 106 Node unit & integration tests (zero network calls)
node --test

# Headless Playwright browser smoke suites
python3 followup_smoke.py
python3 practice_smoke.py
python3 navigation_smoke.py
```

For full real-browser + real-OpenClaw + real-GitHub end-to-end validation against a private sanitized 20-thread mirror repo (without touching real upstream contributors), see [`e2e-lab/TEST_MATRIX.md`](e2e-lab/TEST_MATRIX.md) and `node e2e-lab/setup-or-reset.mjs --reset`.

---

## Legacy Prototype

Early v1 standalone prototype files (`server.js`, `desk.js`, `cli.js`, `desk.test.js`) remain at the repository root for historical test coverage; all active plugin, agent template, and Portal code lives under `template/`.
