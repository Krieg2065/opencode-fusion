<div align="center">

# OpenCode Fusion

**Cache-preserving multi-model delegation for OpenCode.**

Keep your frontier lead focused on architecture, invariants, and hard logic — while a warm, persistent sidekick handles exploration, boilerplate, tests, docs, and verification loops.

[![Version](https://img.shields.io/badge/version-v0.1.0--alpha-6366f1?style=flat-square)](https://github.com/Krieg2065/opencode-fusion)
[![OpenCode](https://img.shields.io/badge/OpenCode-2.2.7%2B_/_2.5-18181b?style=flat-square)](https://opencode.ai)
[![T3 Code](https://img.shields.io/badge/T3_Code-Compatible-059669?style=flat-square)](#t3-code-compatibility)
[![Node](https://img.shields.io/badge/Node-22%2B-0284c7?style=flat-square)](https://nodejs.org)
[![License: MIT](https://img.shields.io/badge/License-MIT-71717a?style=flat-square)](LICENSE)
[![X](https://img.shields.io/badge/%40elsherbin__-000000?style=flat-square&logo=x&logoColor=white)](https://x.com/elsherbin_)

</div>

---

## Benchmarks (`v0.1` alpha)

Evaluated on the same end-to-end production task — opt-in keyset pagination & filtering across SQLite, REST API, MCP, CLI, and docs on Rustiz — scored against **25 independent acceptance checks** with the same **Fable 5.2 (high)** lead across all three runs.

<p align="center">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="./assets/benchmark-api-dark.svg" />
    <source media="(prefers-color-scheme: light)" srcset="./assets/benchmark-api-light.svg" />
    <img alt="OpenCode Fusion v0.1 alpha 3-way API savings benchmark: Solo Fable $11.38 vs Fusion + Opus $9.93 vs Fusion + DeepSeek v4.1 Flash Max $4.89 (-57.1%)" src="./assets/benchmark-api-dark.svg" width="100%" />
  </picture>
</p>

<p align="center">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="./assets/benchmark-sub-dark.svg" />
    <source media="(prefers-color-scheme: light)" srcset="./assets/benchmark-sub-light.svg" />
    <img alt="OpenCode Fusion v0.1 alpha 3-way subsidized plan savings benchmark: Claude Ultra Plan + OpenCode Go 10x (-50.4%, 2.02x throughput)" src="./assets/benchmark-sub-dark.svg" width="100%" />
  </picture>
</p>

| Metric | Solo Fable 5.2 (high) | Fusion `v0.1` + **Opus 5.5 (med)** | Fusion `v0.1` + **DeepSeek v4.1 Flash (max)** |
| --- | ---: | ---: | ---: |
| **Fable API-equivalent cost** | `$11.38` | **`$4.31`** (`-62.1%`) | **`$4.39`** (`-61.5%`) |
| **Sidekick API-equivalent cost** | `—` | `$5.61` *(Opus 5.5 med)* | **`$0.50`** *(Venice API)* |
| **Combined API-equivalent cost** | `$11.38` | **`$9.93`** (`-12.8%`) | **`$4.89`** (**`-57.1%`**) |
| **Subsidized plan cost / task** | `$0.455` *(Ultra 25×)* | **`$0.275`** *(Ultra 25× / 55× · **`-39.7%`**)* | **`$0.226`** *(Ultra 25× + Go 10× · **`-50.4%`**)* |
| **Tasks per `$200` quota** | `~439` | **`~728`** (`1.66×`) | **`~886`** (**`2.02×`**) |
| **Lead model requests** | `56` | **`15`** (`-73.2%`) | **`15`** (`-73.2%`) |
| **Sidekick requests & cache hit** | `—` | `54` reqs · `97.14%` hit | `147` reqs · **`98.77%`** hit |
| **Acceptance checks** | `24 / 25` | **`24 / 25`** *(parity)* | **`24 / 25`** *(parity)* |
| **Wall time** | `23m 48s` | **`23m 26s`** (`-22s`) | `37m 04s` |
| **Cache invalidations** | `0` | **`0`** | **`0`** |

- **Want raw API savings or maximum subsidized throughput?** Pair Fable with **DeepSeek v4.1 Flash Max** (Venice API / OpenCode Go): **`-57.1%` total API cost** (`$11.38 → $4.89`) and **`-50.4%` subsidized cost** (`2.02×` tasks per `$200` on Claude Ultra + OpenCode Go 10×) at exact `24/25` quality parity.
- **Want zero extra latency on a single Claude Ultra Plan?** Pair Fable with **Opus 5.5 Medium**: **`-39.7%` subscription cost** (`1.66×` tasks per `$200`) and **`22s` faster** than Solo (`23m 26s`).

<details>
<summary><strong>Lead spend breakdown & benchmark methodology</strong></summary>

#### Where the Fable lead budget went (Opus pairing, `$4.31`)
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
  - DeepSeek v4.1 Flash Max (Venice API): `$0.30 / $0.30 / $0.0075 / $1.20`
- **Subsidized plan model:**
  - **Claude Ultra Plan:** Fable ~**25×** off API (`API ÷ 25`), Opus ~**55×** off API (`API ÷ 55`).
  - **OpenCode Go:** DeepSeek v4.1 Flash ~**10×** off API (`$0.501 ÷ 10 = $0.050` / task).
- **Quality highlights:** All three runs scored `24/25` (hitting the exact same ambiguous inverted-date edge case). Both Fusion runs delivered HMAC-SHA256 + KDF cursors, 3 partial SQLite indexes verified via `EXPLAIN QUERY PLAN`, full DB/REST/MCP/CLI test suites, and 0 clippy warnings.

</details>

---

## T3 Code Compatibility

**OpenCode Fusion is fully compatible with [T3 Code](https://t3.codes) and does not conflict with T3's orchestration tools.**

- **Zero orchestration conflict:** When Fusion detects T3 Code's `## T3 Code orchestration` prompt block, it automatically injects a concise boundary note clarifying that Fusion's native `subagent` sidekick is an internal token-efficiency layer — completely separate from (and exempt from) T3's `delegate_task`, `t3_thread_launch`, `run_in_background: false`, fresh-delegate, and child-agent limits.
- **First-class model picker support (`pickerId` / `pickerName`):** Registers virtual Fusion models inside the root provider via `ctx.model.transform` + `experimental.model.resolve` so hosts like T3 Code and OpenCode's model picker can select a Fusion profile directly on `Build` with zero prompt markers (honoring explicit variant overrides and surviving restarts).
- **Scoped `Build` integration (`buildMarker`):** Also supports prompt-marker scoped activation (requires `mode: "subscription"` + explicit `root` + a unique ≥ 12-char marker) for attaching Fusion to an existing plain `Build` thread without replacing `Build`.
- **Proven in live T3 Code worktrees:** Both `v0.1` benchmarks above ran inside isolated T3 Code worktree threads with T3 orchestration active — `0` tool conflicts and `0` prompt-cache invalidations.

---

## Why Fusion?

Naive multi-agent setups often cost **more** than a single frontier model: spawning cold subagents re-reads the repo from scratch, mutating tool lists mid-session busts prompt caches, and over-delegating tiny tasks pays double for review.

**OpenCode Fusion** fixes this at the harness layer:

- **One warm, persistent sidekick** — Instead of disposable cold workers, Fusion pins and reuses a single sidekick session across exploration, routine wiring, test generation, and verification loops (`97%–99%` cache hit rate, `0` invalidations).
- **Compaction-window tool freezing (`WindowTools`)** — Active tool names and ordering are frozen per compaction window so late-discovered tools never churn or invalidate a warm prompt prefix mid-turn; the snapshot resets cleanly only after compaction.
- **Structured handoffs & pre-delivery receipts** — Exploration dispatches return verbatim edit-site excerpts so the lead doesn't re-read files unnecessarily, and implementation/test dispatches run build, test, and lint loops before returning a structured completion receipt.
- **Subscription & cross-provider ready** — Mix any OpenCode providers (e.g. Claude Agent lead + Opus sidekick, or Claude Agent lead + Venice / OpenCode Go DeepSeek sidekick) without touching your global OpenCode settings.

---

## Architecture

```mermaid
flowchart LR
    U[User Request] --> L["Lead Agent (e.g. Fable 5.2)<br/>Architecture · Invariants · Hard Logic · Final Review"]
    L -->|Stable Prefix + WindowTools| PC[(1h Prompt Cache)]
    L -->|"subagent (foreground or background)<br/>Structured Brief"| P["Fusion Plugin Gate & Session Pinner<br/>T3 Code Orchestration-Safe"]
    P -->|"Pins model + reuses child session<br/>Serializes dispatches · Blocks nesting"| S["Warm Sidekick (Opus 5.5 or DeepSeek v4.1 Max)<br/>Exploration · Routine Wiring · Tests · Docs · Lint/Build"]
    S -->|Persistent Context| SC[(97–99% Warm Cache)]
    S -->|"Verbatim Excerpts & Verification Receipts"| L
    P -.->|"Privacy-safe metrics only"| LG[(usage.jsonl)]
```

---

## Quick Start

### Prerequisites
- **Node.js** `22+` (verified on Node 26)
- **OpenCode** `2.2.7+` (verified through `2.5.1`) installed and configured with your provider credentials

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

> **Tip:** Point `FUSION_CONFIG=/path/to/custom-fusion.json` to load a custom model pair (such as `claude-agent/fable#high` + `venice/deepseek-v4-1-flash-1017#max` or `opencode-go/deepseek-v4.1-flash#max`). Run `opencode models --standalone` to list available model IDs on your machine.

---

## Operating Modes

### 1. Adaptive Subscription Mode (`--subscription`)
Configured via [fusion-subscription.json](fusion-subscription.json) (`mode: "subscription"`, `claude-agent/fable#medium` lead + `claude-agent/opus#medium` sidekick, `ttlMs: 3600000`):

- **Lead owns the outcome** and retains all normal tools — no forced handoffs or rigid quotas.
- **Warm reuse across phases:** The lead can dispatch work synchronously (`background: false`) or asynchronously (`background: true`) and steer/resume the same warm sidekick session. OpenCode's native completion wake avoids paid polling.
- **Cross-provider sidekicks:** Swap `sidekick` to `venice/deepseek-v4-1-flash-1017#max` or `opencode-go/deepseek-v4.1-flash#max` for `-57.1%` API / `-50.4%` subsidized savings.
- **Guardrails:** Pins the configured sidekick model and child identity across restarts, serializes concurrent dispatches, blocks nested subagent loops, detects duplicate briefs, and respects explicit English opt-outs.

### 2. Economy Mode (default)
Configured via [fusion.json](fusion.json) (`mode: "economy"`, `venice/claude-opus-5-5` lead + `venice/claude-haiku-5-5` sidekick, `minSavings: 0.25`):

- Small tasks execute directly on the root with **zero extra classifier or reviewer calls**.
- Before a proposed sidekick call runs, Fusion estimates cached reads, fresh writes, response tokens, sidekick startup, retries, review overhead, and cache-TTL expiry (factoring in a cold review if delegation could outlast `ttlMs`).
- Only delegates when projected savings clear `minSavings` (default `25%`). Unknown live prices fall back safely to the root.

---

## Configuration Reference

| Option | Default | Description |
| --- | --- | --- |
| `agent` | `"fusion"` | Primary OpenCode agent ID to register (lowercase `a-z`, `0-9`, hyphens; e.g. `"fusion-fable"`, `"fusion-astra"`). Lets you expose multiple Fusion profiles in OpenCode (`Tab` in TUI or `--agent <id>`). |
| `description` | auto | Optional custom description shown in OpenCode's agent picker. |
| `pickerId` | `undefined` | Optional virtual model ID registered on the `root` provider (e.g. `"fusion-fable"` → `claude-agent/fusion-fable`) via `model.transform` + `experimental.model.resolve`. Allows selecting Fusion directly in OpenCode and T3 Code model pickers with zero markers. Requires `root`. |
| `pickerName` | auto | Optional display label for the virtual picker model (e.g. `"Fusion: Fable 5.2 + DeepSeek"`). Defaults to `description` or `pickerId`. |
| `mode` | `"economy"` | `"economy"` (cost-gated delegation) or `"subscription"` (adaptive warm sidekick). |
| `root` | inherited | Primary lead `provider/model[#variant]`. Inherits host `Build` model if omitted. |
| `sidekick` | *required* | Sidekick `provider/model[#variant]`. Legacy `worker` alias is also supported. |
| `buildMarker` | `undefined` | Optional scoped `Build` activation marker for hosts like T3 Code (≥ 12 chars; requires `subscription` mode + explicit `root`). |
| `minSavings` | `0.25` | *Economy mode only.* Minimum fractional projected savings (`0`–`1`) required to delegate. |
| `ttlMs` | `300000` | Estimated cache lifetime in ms for planning (`3600000` for 1h prompt caches). Does not change provider TTL. |
| `workerStepMs` | `8000` | Estimated duration per sidekick step in ms for cold-review projections. |
| `rates` | `{}` | Optional per-model USD / 1M token overrides: `{ input, read, write, output }`. |
| `ledger` | `true` | Set to `false` to disable local usage telemetry in `usage.jsonl`. |

<details>
<summary><strong>Example profiles (Claude Ultra &amp; Venice DeepSeek)</strong></summary>

#### Claude Ultra Plan (`fusion-subscription.json`)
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

#### Fable Lead + DeepSeek v4.1 Flash Max Sidekick (Venice API)
```json
{
  "plugins": [
    {
      "package": "./dist",
      "options": {
        "mode": "subscription",
        "root": "claude-agent/fable#high",
        "sidekick": "venice/deepseek-v4-1-flash-1017#max",
        "ttlMs": 3600000,
        "rates": {
          "claude-agent/fable": { "input": 8, "output": 40, "read": 0.2, "write": 16 },
          "venice/deepseek-v4-1-flash-1017": { "input": 0.3, "output": 1.2, "read": 0.0075, "write": 0.3 }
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

Run the full typecheck, unit test suite (51 tests), bundle build, and live loopback OpenCode CLI smoke test:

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
