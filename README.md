<div align="center">

# OpenCode Fusion

**Cache-preserving multi-model delegation for OpenCode.**

Keep your frontier lead focused on architecture, invariants, and hard logic — while a warm, persistent sidekick handles exploration, boilerplate, tests, docs, and verification loops.

[![Version](https://img.shields.io/badge/version-v0.1.0--alpha-6366f1?style=flat-square)](https://github.com/Krieg2065/opencode-fusion)
[![OpenCode](https://img.shields.io/badge/OpenCode-2.2.7-18181b?style=flat-square)](https://opencode.ai)
[![Node](https://img.shields.io/badge/Node-22%2B-10b981?style=flat-square)](https://nodejs.org)
[![License: MIT](https://img.shields.io/badge/License-MIT-71717a?style=flat-square)](LICENSE)
[![X](https://img.shields.io/badge/%40elsherbin__-000000?style=flat-square&logo=x&logoColor=white)](https://x.com/elsherbin_)

</div>

---

## Benchmarks (`v0.1` alpha)

Evaluated on a real end-to-end production task — opt-in keyset pagination & filtering across SQLite, REST API, MCP, CLI, and docs on Rustiz — scored against **25 independent acceptance checks**.

<p align="center">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="./assets/benchmark-v01-dark.svg" />
    <source media="(prefers-color-scheme: light)" srcset="./assets/benchmark-v01-light.svg" />
    <img alt="OpenCode Fusion v0.1 alpha benchmark comparing API and Claude Ultra Plan subscription savings" src="./assets/benchmark-v01-dark.svg" width="100%" />
  </picture>
</p>

| Metric | Solo Fable 5.2 (high) | Fusion `v0.1` (alpha) | Delta |
| --- | ---: | ---: | ---: |
| **Fable API-equivalent cost** | `$11.38` | **`$4.31`** | **`-62.1%`** (`2.64×` cap headroom) |
| **Opus sidekick API-equivalent cost** | `$0.00` | `$5.61` | Warm persistent session |
| **Combined API-equivalent cost** | `$11.38` | **`$9.93`** | **`-12.8%`** |
| **Claude Ultra Plan cost / task** | `$0.455` | **`$0.275`** (`$0.173` + `$0.102`) | **`-39.7%`** (`-$0.181` / task) |
| **Tasks per `$200` Claude Ultra Plan** | `~439` | **`~728`** | **`1.66×`** throughput |
| **Lead model requests** | `56` | **`15`** | **`-73.2%`** |
| **Acceptance checks** | `24 / 25` | **`24 / 25`** | Exact quality parity |
| **Wall time** | `23m 48s` | **`23m 26s`** | `-22s` |
| **Cache invalidations** | `0` | **`0`** (`97.14%` sidekick hit) | Prefix preserved |

<details>
<summary><strong>Lead spend breakdown & benchmark methodology</strong></summary>

#### Where the `$4.31` Fable lead budget went
| Phase | Lead Spend | Share |
| --- | ---: | ---: |
| Core DB, cursor crypto & wiring | `$1.39` | `32%` |
| Targeted reads & design | `$1.31` | `30%` |
| Final review, fix & report | `$0.80` | `18%` |
| Dispatch #1 — codebase exploration | `$0.49` | `11%` |
| Dispatch #2 — tests & documentation | `$0.33` | `8%` |

#### Pricing & subscription subsidy assumptions
- **API reference rates** (USD / 1M tokens — fresh / 1h cache write / cache read / output):
  - Fable 5.2 (high): `$8 / $16 / $0.20 / $40`
  - Opus 5.5 (medium): `$4 / $8 / $0.20 / $20`
- **Claude Ultra Plan effective cost model:** Fable is subsidized ~**25×** off API pricing (`API ÷ 25`) while Opus is subsidized ~**55×** off API pricing (`API ÷ 55`). Every `$1` of Fable API burns ~`2.2×` as much subscription quota as `$1` of Opus API.
- **Quality highlights:** Fusion `v0.1` matched Solo at `24/25` checks (both hit the same ambiguous inverted-date edge case), delivered HMAC-SHA256 + KDF cursors, 3 partial SQLite indexes verified via `EXPLAIN QUERY PLAN`, 182 passing focused tests, and 0 clippy warnings.

</details>

---

## Why Fusion?

Naive multi-agent setups often cost **more** than a single frontier model: spawning cold subagents re-reads the repo from scratch, mutating tool lists mid-session busts prompt caches, and over-delegating tiny tasks pays double for review.

**OpenCode Fusion** fixes this at the harness layer:

- **One warm, persistent sidekick** — Instead of disposable cold workers, Fusion pins and reuses a single sidekick session across exploration, routine wiring, test generation, and verification loops (`97.14%` cache hit rate, `0` invalidations).
- **Compaction-window tool freezing (`WindowTools`)** — Active tool names and ordering are frozen per compaction window so late-discovered tools never churn or invalidate a warm prompt prefix mid-turn; the snapshot resets cleanly only after compaction.
- **Structured handoffs & pre-delivery receipts** — Exploration dispatches return verbatim edit-site excerpts so the lead doesn't re-read files unnecessarily, and implementation/test dispatches run build, test, and lint loops before returning a structured completion receipt.
- **Subscription-aware economics** — Designed for real developer plans (like Claude Ultra) where lead model quota is far scarcer than sidekick quota — preserving frontier reasoning for architecture and invariants while shifting high-token volume to the warm sidekick.
- **Zero-bloat, opt-in plugin** — Runs as an isolated standalone OpenCode profile without touching your global OpenCode settings.

---

## Architecture

```mermaid
flowchart LR
    U[User Request] --> L["Lead Agent (e.g. Fable medium)<br/>Architecture · Invariants · Hard Logic · Final Review"]
    L -->|Stable Prefix + WindowTools| PC[(1h Prompt Cache)]
    L -->|"subagent (foreground or background)<br/>Structured Brief"| P[Fusion Plugin Gate & Session Pinner]
    P -->|"Pins model + reuses child session<br/>Serializes dispatches · Blocks nesting"| S["Warm Sidekick (e.g. Opus medium)<br/>Exploration · Routine Wiring · Tests · Docs · Lint/Build"]
    S -->|Persistent Context| SC[(97%+ Warm Cache)]
    S -->|"Verbatim Excerpts & Verification Receipts"| L
    P -.->|"Privacy-safe metrics only"| LG[(usage.jsonl)]
```

---

## Quick Start

### Prerequisites
- **Node.js** `22+` (verified on Node 26)
- **OpenCode** `2.2.7` installed and configured with your provider credentials

### Install & Build

```sh
git clone https://github.com/Krieg2065/opencode-fusion.git
cd opencode-fusion
npm ci
npm run build
```

*(Optional)* Symlink the launcher onto your `PATH`:

```sh
ln -s "$(pwd)/bin/fusion" ~/.local/bin/opencode-fusion
```

### Run in Any Repository

Run from the root of the project you want to work on. Your normal `opencode` command and global configuration remain completely untouched.

```sh
# Interactive session with adaptive subscription profile (Fable medium + Opus medium)
opencode-fusion --subscription

# One-shot task with subscription profile
opencode-fusion --subscription run 'Implement cursor pagination and verify the CLI and API'

# Inspect registered Fusion agents without making an inference request
opencode-fusion --subscription agents

# Default economy profile (Venice Opus + Haiku with cost-projected gating)
opencode-fusion run 'Fix the typo in the README'
opencode-fusion run --continue 'Migrate all 40 route handlers and update the tests'

# View local session usage & cache-hit report
opencode-fusion report
opencode-fusion report --json
```

> **Tip:** Point `FUSION_CONFIG=/path/to/custom-fusion.json` to load a custom model pair or rate profile. Run `opencode models --standalone` to list available model IDs on your machine.

---

## Operating Modes

### 1. Adaptive Subscription Mode (`--subscription`)
Configured via [fusion-subscription.json](fusion-subscription.json) (`mode: "subscription"`, `claude-agent/fable#medium` lead + `claude-agent/opus#medium` sidekick, `ttlMs: 3600000`):

- **Lead owns the outcome** and retains all normal tools — no forced handoffs or rigid quotas.
- **Warm reuse across phases:** The lead can dispatch work synchronously (`background: false`) or asynchronously (`background: true`) and steer/resume the same warm sidekick session. OpenCode's native completion wake avoids paid polling.
- **Guardrails:** Pins the configured sidekick model and child identity across restarts, serializes concurrent dispatches, blocks nested subagent loops, detects duplicate briefs, and respects explicit English opt-outs.
- **Host integration (`buildMarker`):** For hosts that always select `Build` (e.g., T3 Code), set an explicit `root` and unique `buildMarker` (≥ 12 chars) to activate Fusion scoped strictly to sessions containing that marker. When T3 Code orchestration instructions are detected, Fusion appends a concise boundary note so native sidekick dispatches stay cleanly separated from outer orchestrator limits.

### 2. Economy Mode (default)
Configured via [fusion.json](fusion.json) (`mode: "economy"`, `venice/claude-opus-5-5` lead + `venice/claude-haiku-5-5` sidekick, `minSavings: 0.25`):

- Small tasks execute directly on the root with **zero extra classifier or reviewer calls**.
- Before a proposed sidekick call runs, Fusion estimates cached reads, fresh writes, response tokens, sidekick startup, retries, review overhead, and cache-TTL expiry (factoring in a cold review if delegation could outlast `ttlMs`).
- Only delegates when projected savings clear `minSavings` (default `25%`). Unknown live prices fall back safely to the root.

---

## Configuration Reference

| Option | Default | Description |
| --- | --- | --- |
| `mode` | `"economy"` | `"economy"` (cost-gated delegation) or `"subscription"` (adaptive warm sidekick). |
| `root` | inherited | Primary lead `provider/model[#variant]`. Inherits host `Build` model if omitted. |
| `sidekick` | *required* | Sidekick `provider/model[#variant]`. Legacy `worker` alias is also supported. |
| `buildMarker` | `undefined` | Optional scoped `Build` activation marker (≥ 12 chars; requires `subscription` mode + explicit `root`). |
| `minSavings` | `0.25` | *Economy mode only.* Minimum fractional projected savings (`0`–`1`) required to delegate. |
| `ttlMs` | `300000` | Estimated cache lifetime in ms for planning (`3600000` for 1h prompt caches). Does not change provider TTL. |
| `workerStepMs` | `8000` | Estimated duration per sidekick step in ms for cold-review projections. |
| `rates` | `{}` | Optional per-model USD / 1M token overrides: `{ input, read, write, output }`. |
| `ledger` | `true` | Set to `false` to disable local usage telemetry in `usage.jsonl`. |

<details>
<summary><strong>Example <code>fusion-subscription.json</code></strong></summary>

```json
{
  "plugins": [
    {
      "package": "./dist",
      "options": {
        "mode": "subscription",
        "root": "claude-agent/fable#medium",
        "sidekick": "claude-agent/opus#medium",
        "ttlMs": 3600000,
        "rates": {
          "claude-agent/fable": { "input": 8, "output": 40, "read": 0.2, "write": 16 },
          "claude-agent/opus": { "input": 4, "output": 20, "read": 0.2, "write": 8 }
        }
      }
    }
  ],
  "default_agent": "fusion"
}
```

</details>

---

## Usage Ledger & Privacy

`opencode-fusion report` reads `$XDG_STATE_HOME/opencode-fusion/usage.jsonl` (default `~/.local/state/opencode-fusion/usage.jsonl`).

- **Zero sensitive content logged:** No prompts, file contents, paths, or tool outputs are ever written to the Fusion ledger — only token counts, model IDs, prefix digests, cache-hit rates, and routing decisions.
- **Automatic rotation:** Rotates cleanly at `16 MiB` (retaining one previous file, readable via `node scripts/report.mjs usage.jsonl.1 usage.jsonl`).
- **Cache regression detection:** Flags any non-shrinking prompt (≥ 2,048 tokens) that reads less than `80%` of the previous turn's cached prefix, and compares in-memory request prefix digests to diagnose unexpected invalidations.

---

## Development & Verification

Run the full typecheck, unit test suite (50 tests), bundle build, and live loopback OpenCode CLI smoke test:

```sh
npm ci
npm run verify
```

Or run individual checks:

```sh
npm run check   # TypeScript typecheck
npm test        # Unit tests (cache, guidance, ledger, policy, state)
npm run build   # Bundle dist/index.js via esbuild
npm run smoke   # Full CLI smoke test against an isolated loopback mock provider
```

The smoke suite exercises direct writes, rejected small delegations, sidekick delegation, stable serialized root context, late tool discovery (compaction-window freezing), sidekick session persistence across CLI restarts, same-turn steering, automatic completion wake, scoped `Build` activation, and ledger accounting.

---

## Project Layout

```text
opencode-fusion/
├── bin/fusion                 # Standalone CLI wrapper (--subscription, run, agents, report, replay)
├── fusion.json                # Default economy profile
├── fusion-subscription.json   # Adaptive subscription profile (Fable medium + Opus medium)
├── src/
│   ├── index.ts               # OpenCode plugin hooks, dispatch gating & compaction-window freezing
│   ├── guidance.ts            # Stable system instructions, handoff templates & T3 boundary note
│   ├── state.ts               # Session persistence, WindowTools snapshot & sidekick identity
│   ├── cache.ts               # Prefix digest tracking & cache regression diagnostics
│   ├── policy.ts              # Economy cost projection & opt-out heuristics
│   ├── ledger.ts              # Privacy-safe JSONL usage recorder with 16 MiB rotation
│   └── config.ts              # Profile schema & validation
├── scripts/
│   ├── report.mjs             # Human & JSON usage/cache report CLI
│   ├── replay.mjs             # Read-only historical DB replay helper
│   └── smoke.mjs              # End-to-end loopback OpenCode smoke test
└── test/                      # Unit tests (cache, guidance, ledger, policy, state)
```

---

## License

[MIT](LICENSE) © 2026 [Ismail Elsherbini](https://x.com/elsherbin_)
