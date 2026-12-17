import { createHash } from 'node:crypto'
import { classifyPrompt, decideClassified } from './policy.ts'
import { ratesFor, type Config, type Cost } from './config.ts'
import { measureReuse } from './cache.ts'
import type { Usage } from './ledger.ts'

export const digest = (id: string) => createHash('sha256').update(id).digest('hex').slice(0, 32)

/** Returns true when a user-role message is a host subagent completion notice rather than user input. */
export function isCompletionNotice(content: unknown): boolean {
  const first =
    typeof content === 'string'
      ? content
      : Array.isArray(content) && content[0]?.type === 'text' && typeof content[0].text === 'string'
        ? content[0].text
        : ''
  const trimmed = first.trimStart()
  return trimmed.startsWith('<subagent ') || trimmed.startsWith('<background-result ')
}

/** Checks whether the host's subagent JSON schema still declares an explicit `background` boolean field. */
export function hasBackgroundParam(schema: unknown): boolean {
  if (!schema || typeof schema !== 'object') return false
  const props = (schema as { properties?: unknown }).properties
  return Boolean(props && typeof props === 'object' && 'background' in props)
}

export class Session {
  model: string
  role: 'root' | 'worker'
  total = 0
  previousSize = 0
  cached = 0
  updated = 0
  turn = ''
  scope = classifyPrompt('')
  tools = new WindowTools()
  child?: string
  pending?: string
  /** True while an async background sidekick run is active for this root. */
  busy = false
  /** Prevents multiple subagent tool calls in the same assistant step. */
  dispatchedInStep = false
  /** Whether the host's `subagent` tool schema accepts a `background` argument (false on OpenCode >= 2.5). */
  subagentHasBackground?: boolean
  // Background dispatch returns before the child finishes. Subsequent calls steer it.
  lastBrief?: string
  lostChild = false
  attempted = false
  restored = false
  constructor(model: string, role: 'root' | 'worker') {
    this.model = model
    this.role = role
  }
  // The key is the user's message ID. Tool continuations must not reset the budget.
  startTurn(id: string, text: string) {
    if (this.turn !== id) {
      this.turn = id
      // Retain the classification, never the contents of the user's message.
      this.scope = classifyPrompt(text)
      this.attempted = false
      this.lastBrief = undefined
    }
  }
  invalidate() {
    this.cached = this.updated = 0
  }
  observe(usage: Usage, now: number) {
    const m = measureReuse(this.total, usage)
    this.total = m.totalInput
    this.updated = now
    // A hit on an old prefix is evidence for reusing it. New uncached text
    // without an explicit write is not evidence that it is already reusable.
    this.cached = Math.min(this.total, usage.read + usage.write)
    return m
  }
  warm(now: number, ttl: number) {
    return this.updated > 0 && now >= this.updated && now - this.updated < ttl ? this.cached : 0
  }
}

export function route(
  cfg: Config,
  costs: Map<string, readonly Cost[]>,
  root: Session,
  worker: Session | undefined,
  now: number,
) {
  if (root.scope.kind === 'opt-out')
    return { allow: false, reason: 'opt-out', stayUSD: null, delegateUSD: null, savings: null }
  const estimate = economy(cfg, costs, root, worker, now)
  if (cfg.mode === 'economy') return estimate
  // The estimate assumes one complete job. Never charge each follow-up as another job.
  return { ...estimate, allow: true, reason: 'lead choice: ' + estimate.reason }
}

function economy(
  cfg: Config,
  costs: Map<string, readonly Cost[]>,
  root: Session,
  worker: Session | undefined,
  now: number,
) {
  const rootTokens = root.total || root.previousSize
  const workerTokens = worker?.total || worker?.previousSize || 0
  const rootPrice = ratesFor(cfg, costs, root.model, rootTokens)
  const workerPrice = ratesFor(cfg, costs, cfg.worker, workerTokens)
  if (!rootPrice || !workerPrice) {
    return { allow: false, reason: 'missing rates', stayUSD: null, delegateUSD: null, savings: null }
  }
  const estimate = decideClassified(root.scope, {
    root: rootPrice,
    worker: workerPrice,
    rootTokens,
    workerTokens,
    rootCached: root.warm(now, cfg.ttlMs),
    workerCached: worker?.warm(now, cfg.ttlMs) ?? 0,
    minSavings: 0,
    rootTTLms: cfg.ttlMs,
    workerStepMs: cfg.workerStepMs,
  })
  // The configurable threshold is a fraction of projected direct execution cost.
  if (estimate.allow && (estimate.savings ?? 0) < cfg.minSavings * (estimate.stayUSD ?? 0)) {
    return { ...estimate, allow: false, reason: 'below minimum savings fraction' }
  }
  return estimate
}

// Freeze tool names and order across an entire compaction window so late-discovered
// tools (such as MCP servers connecting mid-session) cannot mutate the tool prefix
// and invalidate a warm prompt cache between user turns. Keep just names—never stale
// permissions, descriptions, schemas or executable functions—so revoked tools and
// updated schemas take effect immediately. Call reset() after compaction.
export class WindowTools {
  private frozen = false
  private names: string[] = []
  assemble<T>(tools: Record<string, T>) {
    const current = Object.keys(tools)
    if (!this.frozen) {
      if (current.length === 0) return {}
      this.names = current
      this.frozen = true
      return Object.fromEntries(current.map((name) => [name, tools[name]]))
    }
    const present = new Set(current)
    const active = this.names.filter((name) => present.has(name))
    return Object.fromEntries(active.map((name) => [name, tools[name]]))
  }
  reset() {
    this.frozen = false
    this.names = []
  }
}
