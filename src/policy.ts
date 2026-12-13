/**
 * Delegation policy for a warm root agent.
 *
 * `decide()` answers one question: should a warm, usually premium root agent
 * hand a bounded, large piece of work to a cheaper isolated worker, or keep
 * doing it itself? It is pure and deterministic: no I/O, no clock, no
 * randomness, and it never mutates its input.
 *
 * Two gates, both must pass:
 *
 * 1. Prompt gate. The user's request must look like concrete, bounded,
 *    multi-step work. Conversational, trivial, ambiguous, judgment-only or
 *    small requests are never delegated, whatever the cost model or the
 *    agent's step estimate says. The classifier is a conservative keyword
 *    heuristic; anything it does not recognise as work stays with the root.
 *
 * 2. Cost gate. A simple agent-loop token model prices "root does it" against
 *    "root briefs worker, worker does it (with retries), root reviews". The
 *    delegate side carries every overhead we can name plus a safety margin, so
 *    a reported saving is a saving after pessimistic assumptions.
 *
 * Units: rates are USD per million tokens. All returned amounts are USD,
 * rounded to 1e-6. `minSavings` is an absolute USD threshold on the expected
 * saving for this one task.
 */

export type Rates = { input: number; read: number; write: number; output: number }

export type Decision = {
  allow: boolean
  reason: string
  stayUSD: number | null
  delegateUSD: number | null
  savings: number | null
}

export type DecideInput = {
  /** The user's work request, verbatim. */
  prompt: string
  /** Root (current agent) prices, USD per million tokens. */
  root?: Rates
  /** Worker prices, USD per million tokens. */
  worker?: Rates
  /** Root's last total prompt size in tokens. */
  rootTokens: number
  /** Part of rootTokens expected to be read from cache on the next turn. */
  rootCached: number
  /** Worker's last total prompt size in tokens; 0 means a cold worker. */
  workerTokens: number
  /** Part of workerTokens expected to be read from cache. Ignored when cold. */
  workerCached: number
  /** Minimum expected saving in USD before delegating. Negative/invalid → 0. */
  minSavings: number
  /** Optional agent estimate of tool-using turns the task needs. */
  steps?: number
  /** Optional cache budget while the root is idle waiting for the worker. */
  rootTTLms?: number
  workerStepMs?: number
}

/**
 * Cost-model constants. Each is a deliberately rounded, defensible estimate
 * from typical coding-agent transcripts; they lean against delegation.
 */
export const POLICY = {
  /**
   * Prompt size a cold worker starts from: system prompt, tool schemas,
   * project instructions (AGENTS.md etc.) and environment preamble. Real
   * coding-agent sessions start at 15k-40k tokens; 30k is a middle value.
   * The whole of it is paid at the cache-write price on the first turn.
   */
  coldStartTokens: 30_000,
  /** Root output spent writing the delegation brief; also worker input. */
  briefTokens: 2_000,
  /** Worker's final report: worker output, then root input. */
  returnTokens: 3_000,
  /** Root turns to review the result (read report, spot-check the diff). */
  reviewSteps: 2,
  /** Root output per review turn. */
  reviewOutputTokens: 600,
  /** Context appended per agent turn (tool results + previous output). */
  stepGrowthTokens: 3_000,
  /** Model output per agent turn (tool calls, edits, short reasoning). */
  stepOutputTokens: 500,
  /**
   * A cheaper worker without the root's accumulated context needs more turns
   * for the same work (re-reading files, smaller-model retries of tool calls).
   */
  workerStepFactor: 1.3,
  /** Extra worker turns to orient itself before the first real edit. */
  workerOrientSteps: 2,
  /** Expected fraction of worker runs that must be partly or wholly redone. */
  retryRate: 0.2,
  /** Safety multiplier on the whole delegate estimate (model error). */
  uncertainty: 1.15,
  /** Fewer turns than this are never worth a handoff. */
  minSteps: 4,
  /** Hard clamp on any step count used for costing. */
  maxSteps: 40,
  /** Step cap when the prompt only shows medium scope. */
  mediumStepCap: 12,
  /** Default step guesses when the agent gives none. */
  mediumDefaultSteps: 6,
  largeDefaultSteps: 10,
  /** Agent estimate that lifts a borderline (score 1) prompt to medium. */
  promoteSteps: 8,
  /**
   * Used for both sides when neither side's prices are known: a mid-tier
   * model with typical cache pricing (read 0.1x, write 1.25x input). Equal
   * prices on both sides mean only context isolation can justify delegating.
   */
  fallbackRates: { input: 3, read: 0.3, write: 3.75, output: 15 } as Rates,
} as const

// ---------------------------------------------------------------------------
// Prompt classification
// ---------------------------------------------------------------------------

export type PromptKind =
  'empty' | 'opt-out' | 'conversational' | 'ambiguous' | 'trivial' | 'judgment' | 'work'

export type PromptScale = 'small' | 'medium' | 'large'

export type PromptClass = {
  kind: PromptKind
  /** Scope score; only meaningful for kind 'work'. */
  score: number
  /** Largest explicit item count found ("40 files", list items). */
  quantity: number
  detail: string
}

const OPT_OUT =
  /\b(do(ing)? (it|this|that) yourself|by yourself|(don'?t|do not|no need to|never) (delegate|hand (it )?off|spawn|use (a |any )?(sub-?)?agents?)|no (sub-?)?agents|without (delegating|sub-?agents))\b/

const SMALL_TALK =
  /^(hi|hello|hey|yo|thanks|thank you|thx|ty|ok|okay|k|cool|great|nice|awesome|wow|yes|yeah|yep|no|nope|nah|sure|lgtm|got it|sounds good|perfect|good (morning|night|job)|well done|bye|cheers)\b/

/** Openers that make a sentence a question about something, not a job. */
const QUESTION_OPENER =
  /^(what|what's|whats|why|how|who|where|when|which|whose|explain|describe|tell me|summari[sz]e|walk me through|help me understand)\b/

/** "Please …", "can you …": a question form that is really a request. */
const POLITE_REQUEST =
  /^(please|pls|can you|could you|would you|will you|can we|could we|i need you to|i want you to|i'd like you to|go ahead and)\b/

/** Short follow-ups that only make sense with the root's live context. */
const DEICTIC =
  /^(do|fix|try|continue|proceed|go ahead|go on|keep going|retry|again|undo|revert|same|finish|carry on|next|resume|ship)\b/

const OPEN_ENDED =
  /\b(whatever you (think|want|like|prefer)|anything (else|you)|make (it|this|things) (better|nicer|cleaner)|improve (it|this|things|everything|the (code|codebase|app|project|repo))|clean (it|this|things|everything) up|figure (it|something|this) out|not sure|no idea|idk|something like|maybe we (could|should)|any ideas|your thoughts|thoughts\?|up to you)\b/

const TRIVIAL =
  /\b(typo|one[- ]liner|one[- ]line|single (line|word|character|file|function|import)|just (one|this|that)|this (line|variable|word|import)|quick (fix|tweak|question|change)|small (fix|tweak|change)|minor (fix|tweak|change)|bump (the )?version|a comment)\b/

const JUDGMENT =
  /\b(review|audit|design|architect|plan|decide|investigate|debug|diagnose|analy[sz]e|evaluate|assess|compare|recommend|advise|brainstorm|research|why)\b/

const WORK_VERB =
  /\b(rename|migrate|convert|port|replace|update|upgrade|refactor|rewrite|translate|locali[sz]e|add|generate|write|extract|move|split|merge|format|reformat|lint|fix|codemod|bump|remove|delete|deprecate|implement|create|scaffold|document|annotate|backfill|normalize|standardi[sz]e|apply|wrap|inline|transform|change|swap|adopt|instrument|cover|build|wire|hook up|set up)\b/g

const SCOPE =
  /\b(all|every|each|across|throughout|entire|whole|everywhere|codebase|monorepo|repo-wide|project-wide|bulk|batch|remaining|one by one)\b/g

const PLURAL_TARGET =
  /\b(files|modules|components|endpoints|routes|handlers|tests|specs|pages|screens|functions|methods|classes|services|packages|tables|models|schemas|migrations|call sites|callers|usages|imports|locales|strings|controllers|views|hooks|stores|reducers|resolvers|queries|commands|scripts|workflows|errors|warnings|violations|occurrences|instances|references|todos|fixtures|snapshots|types|interfaces|crates|apps)\b/

const QUANTITY =
  /\b(\d{1,4})\+?\s+(?:[a-z-]+\s+)?(files?|modules?|components?|endpoints?|routes?|handlers?|tests?|specs?|pages?|screens?|functions?|methods?|classes?|services?|packages?|tables?|models?|schemas?|migrations?|call sites?|callers?|usages?|imports?|locales?|languages?|strings?|controllers?|views?|hooks?|stores?|resolvers?|queries?|commands?|scripts?|errors?|warnings?|violations?|occurrences?|instances?|references?|todos?|fixtures?|types?|interfaces?|crates?|apps?|directories|folders?)\b/g

const LIST_ITEM = /^\s*(?:[-*•]|\d{1,3}[.)])\s+\S/
const PATH_LIKE = /(?:^|[\s`'"(])((?:[\w.@-]+\/)+[\w.*@-]*|\*\*\/[\w.*-]*|\*\.\w+)/g
const BACKTICK = /`[^`\n]+`/g

function countMatches(text: string, re: RegExp): number {
  return (text.match(re) ?? []).length
}

function distinctMatches(text: string, re: RegExp): Set<string> {
  return new Set((text.match(re) ?? []).map((m) => m.trim()))
}

/** Classify a user request. Exported for diagnostics and tests. */
export function classifyPrompt(prompt: string): PromptClass {
  const raw = typeof prompt === 'string' ? prompt : ''
  const none = { score: 0, quantity: 0 }
  // Pasted code says nothing about scope; classify the prose around it.
  const prose = raw.replace(/```[\s\S]*?```/g, ' ').trim()
  const text = prose.toLowerCase().replace(/[ \t]+/g, ' ')
  const flat = text.replace(/\s+/g, ' ').trim()
  const words = flat.split(' ').filter((w) => /[a-z0-9]/.test(w)).length

  if (words === 0) return { kind: 'empty', ...none, detail: 'empty request' }
  if (
    OPT_OUT.test(flat) ||
    /\b(?:without (?:any )?(?:delegation|sub-?agents?|sidekicks?)|no delegation|do not use (?:any )?(?:workers?|sub-?agents?))\b/.test(
      flat,
    ) ||
    /\b(?:no (?:workers?|sidekicks?|delegation)|(?:never|do not|don.t) (?:use|call|spawn) (?:a |any |the )?(?:workers?|sidekicks?)|stay on (?:the )?root)\b/.test(
      flat,
    )
  ) {
    return { kind: 'opt-out', ...none, detail: 'user asked the root to do it itself' }
  }

  const verbs = distinctMatches(flat, WORK_VERB)
  const listItems = text.split('\n').filter((l) => LIST_ITEM.test(l)).length
  const paths = distinctMatches(prose, PATH_LIKE).size
  const backticks = countMatches(prose, BACKTICK)
  let quantity = listItems >= 2 ? listItems : 0
  for (const m of flat.matchAll(QUANTITY)) quantity = Math.max(quantity, Number(m[1]))
  const concrete = quantity > 0 || listItems >= 2 || paths > 0 || backticks > 0

  if (SMALL_TALK.test(flat) && words <= 8 && verbs.size === 0) {
    return { kind: 'conversational', ...none, detail: 'small talk or acknowledgement' }
  }
  const polite = POLITE_REQUEST.test(flat)
  const isQuestion =
    (flat.endsWith('?') && !(polite && verbs.size > 0)) ||
    (QUESTION_OPENER.test(flat) && verbs.size === 0) ||
    /^(how (do|can|should|would) (i|we)|what('s| is) the best way)\b/.test(flat)
  if (isQuestion) {
    return { kind: 'conversational', ...none, detail: 'question, not a work request' }
  }

  // Scope score: how much evidence of bounded, repeated work the prompt has.
  // Running a verification suite does not turn a single edit into bulk work.
  const scopeText = flat.replace(
    /\b(?:run|execute|rerun) (?:all |the |all the )?(?:tests|checks|specs)\b/g,
    '',
  )
  let score = Math.min(3, distinctMatches(scopeText, SCOPE).size)
  if (quantity >= 20) score += 3
  else if (quantity >= 8) score += 2
  else if (quantity >= 3) score += 1
  if (listItems >= 3) score += 1
  if (PLURAL_TARGET.test(scopeText)) score += 1
  if (verbs.size >= 3) score += 2
  else if (verbs.size >= 2) score += 1
  if (paths >= 3 || /\*\*?[/.]/.test(prose)) score += 1
  if (words > 60) score += 1

  if (TRIVIAL.test(flat)) {
    return { kind: 'trivial', score, quantity, detail: 'request is explicitly small' }
  }
  if (words < 4 || (DEICTIC.test(flat) && words <= 6)) {
    return {
      kind: 'ambiguous',
      score,
      quantity,
      detail: 'too short to brief a worker without the root context',
    }
  }
  if (OPEN_ENDED.test(flat) && !concrete) {
    return { kind: 'ambiguous', score, quantity, detail: 'open-ended request without a concrete target' }
  }
  if (verbs.size === 0) {
    if (JUDGMENT.test(flat)) {
      return {
        kind: 'judgment',
        score,
        quantity,
        detail: 'judgment or analysis work belongs to the root',
      }
    }
    return { kind: 'ambiguous', score, quantity, detail: 'no concrete work action found' }
  }
  return { kind: 'work', score, quantity, detail: `${verbs.size} action(s), scope score ${score}` }
}

// ---------------------------------------------------------------------------
// Cost model
// ---------------------------------------------------------------------------

function finiteNonNeg(n: unknown): n is number {
  return typeof n === 'number' && Number.isFinite(n) && n >= 0
}

/** A rate card is usable only if every field is a finite, non-negative number. */
function validRates(r: Rates | undefined): Rates | null {
  if (!r || typeof r !== 'object') return null
  const { input, read, write, output } = r
  if (![input, read, write, output].every(finiteNonNeg)) return null
  return { input, read, write, output }
}

function tokens(n: unknown): number {
  return finiteNonNeg(n) ? Math.floor(n) : 0
}

function clamp(n: number, lo: number, hi: number): number {
  return Math.min(hi, Math.max(lo, n))
}

function round6(n: number): number {
  return Math.round(n * 1e6) / 1e6
}

/**
 * Cost of an agent loop of `steps` turns, in USD.
 *
 * Turn 0 sends `ctx` tokens: `cached` of them are cache reads, the rest are
 * written to cache. Each later turn re-reads the whole previous prompt from
 * cache and writes the `growth` tokens appended since. Every turn emits
 * `out` output tokens. `finalOut` adds one-off output (e.g. a final report).
 */
function loopCost(
  r: Rates,
  ctx: number,
  cached: number,
  steps: number,
  growth: number,
  out: number,
  finalOut = 0,
): number {
  let readTok = cached
  let writeTok = ctx - cached
  let prompt = ctx
  for (let i = 1; i < steps; i++) {
    readTok += prompt
    writeTok += growth
    prompt += growth
  }
  const outTok = steps * out + finalOut
  return (readTok * r.read + writeTok * r.write + outTok * r.output) / 1e6
}

type Priced = { root: Rates; worker: Rates; note: string }

/**
 * Resolve prices conservatively. A side with unknown prices is assumed to cost
 * the same as the other side, so delegation must win on context isolation
 * alone; with neither side known, both use `POLICY.fallbackRates`.
 */
function resolveRates(root?: Rates, worker?: Rates): Priced {
  const r = validRates(root)
  const w = validRates(worker)
  if (r && w) return { root: r, worker: w, note: '' }
  if (r) return { root: r, worker: r, note: '; worker pricing unknown, assumed equal to root' }
  if (w) return { root: w, worker: w, note: '; root pricing unknown, assumed equal to worker' }
  return {
    root: POLICY.fallbackRates,
    worker: POLICY.fallbackRates,
    note: '; pricing unknown, assumed equal fallback rates',
  }
}

function deny(reason: string): Decision {
  return { allow: false, reason, stayUSD: null, delegateUSD: null, savings: null }
}

const usd = (n: number) => `$${n.toFixed(4)}`

// ---------------------------------------------------------------------------
// Decision
// ---------------------------------------------------------------------------

export function decide(input: DecideInput): Decision {
  return decideClassified(classifyPrompt(input?.prompt), input)
}

export function decideClassified(c: PromptClass, input: Omit<DecideInput, 'prompt'>): Decision {
  if (c.kind !== 'work') return deny(`${c.kind}: ${c.detail}`)

  const agentSteps = finiteNonNeg(input.steps) ? input.steps : undefined
  let scale: PromptScale = c.score >= 3 ? 'large' : c.score >= 2 ? 'medium' : 'small'
  if (
    scale === 'small' &&
    c.score === 1 &&
    agentSteps !== undefined &&
    agentSteps >= POLICY.promoteSteps
  ) {
    scale = 'medium'
  }
  if (scale === 'small')
    return deny(`small-scope: ${c.detail}; not enough evidence of large bounded work`)

  const cap = scale === 'large' ? POLICY.maxSteps : POLICY.mediumStepCap
  const inferred =
    scale === 'large'
      ? Math.max(POLICY.largeDefaultSteps, Math.ceil(c.quantity * 0.6))
      : POLICY.mediumDefaultSteps
  const steps = Math.round(clamp(agentSteps ?? inferred, 1, cap))
  if (steps < POLICY.minSteps) {
    return deny(`too-few-steps: ${steps} turn(s) estimated, handoff needs at least ${POLICY.minSteps}`)
  }

  const { root, worker, note } = resolveRates(input.root, input.worker)
  const P = POLICY

  // Respect measured small contexts. Only unobserved roots use the startup estimate.
  const rootCtx = tokens(input.rootTokens) || P.coldStartTokens
  const rootCached = Math.min(tokens(input.rootCached), rootCtx)

  // Worker context. Cold (0) means a fresh session: the full start-up prompt
  // is paid at the cache-write price and nothing is cached yet.
  const rawWorker = tokens(input.workerTokens)
  const cold = rawWorker === 0
  const workerBase = cold ? P.coldStartTokens : rawWorker
  const workerCached = cold ? 0 : Math.min(tokens(input.workerCached), workerBase)

  // Stay: the root runs the whole loop on its own large context.
  const stay = loopCost(root, rootCtx, rootCached, steps, P.stepGrowthTokens, P.stepOutputTokens)

  // Delegate, root side: one turn to write the brief, then review turns over
  // its context plus the brief (now cached) and the worker's report (new).
  const dispatch = loopCost(root, rootCtx, rootCached, 1, 0, P.briefTokens)
  const reviewCtx = rootCtx + P.briefTokens + P.returnTokens
  const workerSteps = Math.ceil(steps * P.workerStepFactor) + P.workerOrientSteps
  // Dispatch refreshes the root prefix. A long foreground job can let it expire
  // before the review. Charge the review for rebuilding the full root once.
  const expires =
    finiteNonNeg(input.rootTTLms) &&
    finiteNonNeg(input.workerStepMs) &&
    workerSteps * input.workerStepMs >= input.rootTTLms
  const review = loopCost(
    root,
    reviewCtx,
    expires ? 0 : rootCtx + P.briefTokens,
    P.reviewSteps,
    P.stepGrowthTokens,
    P.reviewOutputTokens,
  )

  // Delegate, worker side: more turns than the root would need, orientation
  // turns, a final report, and an expected share of redone work.
  const workerRun = loopCost(
    worker,
    workerBase + P.briefTokens,
    workerCached,
    workerSteps,
    P.stepGrowthTokens,
    P.stepOutputTokens,
    P.returnTokens,
  )

  const delegate = (dispatch + review + workerRun * (1 + P.retryRate)) * P.uncertainty

  const stayUSD = round6(stay)
  const delegateUSD = round6(delegate)
  const savings = round6(stayUSD - delegateUSD)
  const minSavings = finiteNonNeg(input.minSavings) ? input.minSavings : 0
  const costs = { stayUSD, delegateUSD, savings }
  const summary =
    `${scale} scope, ${steps} turn(s)${cold ? ', cold worker' : ''}${expires ? ', root cache expires' : ''}: ` +
    `stay ${usd(stayUSD)} vs delegate ${usd(delegateUSD)}${note}`

  if (savings <= 0) {
    return { allow: false, reason: `no-savings: ${summary}`, ...costs }
  }
  if (savings < minSavings) {
    return {
      allow: false,
      reason: `below-threshold: saves ${usd(savings)} < minimum ${usd(minSavings)}; ${summary}`,
      ...costs,
    }
  }
  return { allow: true, reason: `delegate: saves ${usd(savings)}; ${summary}`, ...costs }
}
