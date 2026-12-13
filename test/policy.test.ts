import { test } from 'node:test'
import assert from 'node:assert/strict'
import { decide, classifyPrompt, POLICY } from '../src/policy.ts'
import type { Rates, DecideInput } from '../src/policy.ts'

// Premium root and a ~5x cheaper worker, USD per million tokens.
const PREMIUM: Rates = { input: 5, read: 0.5, write: 6.25, output: 25 }
const CHEAP: Rates = { input: 1, read: 0.1, write: 1.25, output: 5 }

/** A warm, mostly cached 150k-token root and a cold worker. */
const BASE: Omit<DecideInput, 'prompt'> = {
  root: PREMIUM,
  worker: CHEAP,
  rootTokens: 150_000,
  rootCached: 145_000,
  workerTokens: 0,
  workerCached: 0,
  minSavings: 0.05,
}

const run = (prompt: string, over: Partial<DecideInput> = {}) => decide({ ...BASE, prompt, ...over })

const LARGE_JOB = 'Convert these 40 class components in src/components to function components with hooks'

/** Acceptance prompts: delegated under BASE economics (with the given step estimate). */
export const SHOULD_DELEGATE: Array<[string, number | undefined]> = [
  [LARGE_JOB, undefined],
  ['Rename getUser to fetchUser across the codebase and update all call sites and tests', undefined],
  ['Migrate all 25 API route handlers from Express to Hono and update their tests', undefined],
  ['Fix all ESLint errors across the repo', undefined],
  [
    'Please replace every moment.js usage with date-fns throughout the project and remove the dependency',
    undefined,
  ],
  ['Can you convert all 30 components to TypeScript?', undefined],
  [
    'Write unit tests for each of these modules:\n- src/auth.ts\n- src/billing.ts\n- src/cart.ts\n- src/search.ts',
    undefined,
  ],
  ['Implement pagination for the users and orders endpoints and add tests', 10],
  ['Translate the en.json strings into German, French and Spanish locale files', 10],
]

/** Acceptance prompts: never delegated, even with a 40-step estimate. */
export const NEVER_DELEGATE: Array<[string, string]> = [
  ['', 'empty'],
  ['thanks!', 'conversational'],
  ['ok sounds good', 'conversational'],
  ['How does the auth middleware work?', 'conversational'],
  ['Why is this test failing?', 'conversational'],
  ['how do I migrate all components to hooks?', 'conversational'],
  ['fix it', 'ambiguous'],
  ['continue', 'ambiguous'],
  ['make it better', 'ambiguous'],
  ['Improve the codebase however you think is best, not sure what is needed', 'ambiguous'],
  ['fix the typo in README', 'trivial'],
  ['Bump the version in package.json', 'trivial'],
  ['Review the architecture of the payment service', 'judgment'],
  ['Rename all files across the repo yourself, no subagents', 'opt-out'],
  ['Upgrade to React 19', 'small-scope'],
  ['Add a dark mode toggle to the settings page', 'small-scope'],
]

test('allows a large mechanical job from a warm premium root to a cold cheap worker', () => {
  const d = run(LARGE_JOB)
  assert.equal(d.allow, true, d.reason)
  assert.match(d.reason, /^delegate:/)
  assert.ok(d.stayUSD !== null && d.delegateUSD !== null && d.savings !== null)
  assert.ok(d.delegateUSD > 0 && d.stayUSD > d.delegateUSD)
  assert.ok(Math.abs(d.savings - (d.stayUSD - d.delegateUSD)) < 1e-6)
  assert.ok(d.savings >= BASE.minSavings)
  assert.match(d.reason, /large scope, 24 turn/) // 40 items * 0.6
})

test('acceptance prompts that should delegate', () => {
  for (const [prompt, steps] of SHOULD_DELEGATE) {
    const d = run(prompt, steps === undefined ? {} : { steps })
    assert.equal(d.allow, true, `${JSON.stringify(prompt)} -> ${d.reason}`)
  }
})

test('never delegates small, trivial, ambiguous or conversational requests, whatever the estimate', () => {
  for (const [prompt, code] of NEVER_DELEGATE) {
    const d = run(prompt, { steps: 40, rootTokens: 900_000, rootCached: 0, minSavings: 0 })
    assert.equal(d.allow, false, `${JSON.stringify(prompt)} -> ${d.reason}`)
    assert.ok(d.reason.startsWith(`${code}:`), `${JSON.stringify(prompt)} -> ${d.reason}`)
    assert.equal(d.stayUSD, null)
    assert.equal(d.delegateUSD, null)
    assert.equal(d.savings, null)
  }
})

test('cost boundary: savings exactly at the threshold allows, a micro-dollar more denies', () => {
  const at = run(LARGE_JOB, { minSavings: 0 })
  assert.ok(at.savings !== null && at.savings > 0)
  const exact = run(LARGE_JOB, { minSavings: at.savings })
  assert.equal(exact.allow, true, exact.reason)
  const above = run(LARGE_JOB, { minSavings: at.savings + 1e-6 })
  assert.equal(above.allow, false)
  assert.match(above.reason, /^below-threshold:/)
  assert.equal(above.savings, at.savings)
})

test('cost boundary: a small root context leaves no savings despite cheaper worker', () => {
  const d = run('Rename getUser to fetchUser across the codebase and update all call sites', {
    rootTokens: 25_000,
    rootCached: 20_000,
    minSavings: 0,
  })
  assert.equal(d.allow, false)
  assert.match(d.reason, /^no-savings:/)
  assert.ok(d.savings !== null && d.savings <= 0)
})

test('cold start costs at least a measured 30k uncached worker and more than a warm cached one', () => {
  const cold = run(LARGE_JOB, { workerTokens: 0, workerCached: 25_000 }) // cached ignored when cold
  const uncached30k = run(LARGE_JOB, { workerTokens: POLICY.coldStartTokens, workerCached: 0 })
  const warm = run(LARGE_JOB, { workerTokens: 30_000, workerCached: 28_000 })
  assert.equal(cold.delegateUSD, uncached30k.delegateUSD)
  assert.ok(warm.delegateUSD! < cold.delegateUSD!)
  assert.match(cold.reason, /cold worker/)
  assert.doesNotMatch(warm.reason, /cold worker/)
  // Cold start is a real, nonzero cost: at worker write prices it is at least the 30k start-up write.
  const startupWrite = (POLICY.coldStartTokens * CHEAP.write) / 1e6
  assert.ok(cold.delegateUSD! > startupWrite)
})

test('cold start can flip a marginal job to deny', () => {
  // Same 30k worker prompt size; only the warm one has it cached.
  const opts = { steps: 10, rootTokens: 60_000, rootCached: 58_000, minSavings: 0.12 }
  const warm = run(LARGE_JOB, { ...opts, workerTokens: 30_000, workerCached: 29_000 })
  const cold = run(LARGE_JOB, { ...opts, workerTokens: 0 })
  assert.equal(warm.allow, true, warm.reason)
  assert.equal(cold.allow, false, cold.reason)
  assert.match(cold.reason, /^below-threshold:.*cold worker/)
})

test('unknown pricing is conservative and never more permissive than known cheap pricing', () => {
  const known = run(LARGE_JOB)
  const noWorker = run(LARGE_JOB, { worker: undefined })
  const noRoot = run(LARGE_JOB, { root: undefined })
  const none = run(LARGE_JOB, { root: undefined, worker: undefined })
  const badWorker = run(LARGE_JOB, { worker: { input: 1, read: Number.NaN, write: 1, output: 5 } })

  assert.match(noWorker.reason, /worker pricing unknown/)
  assert.match(noRoot.reason, /root pricing unknown/)
  assert.match(none.reason, /pricing unknown, assumed equal fallback/)
  assert.match(badWorker.reason, /worker pricing unknown/)
  for (const d of [noWorker, noRoot, none, badWorker]) {
    assert.ok(d.stayUSD !== null && d.delegateUSD !== null)
    assert.ok(d.savings! < known.savings!, d.reason)
  }
  // Equal prices: delegation must win on context isolation alone; here it cannot.
  assert.equal(noWorker.allow, false)
  assert.equal(none.allow, false)
})

test('equal unknown prices still allow delegation when the root context is huge', () => {
  const d = run(LARGE_JOB, {
    root: undefined,
    worker: undefined,
    rootTokens: 600_000,
    rootCached: 590_000,
    steps: 30,
    minSavings: 0,
  })
  assert.equal(d.allow, true, d.reason)
})

test('steps are clamped and gated', () => {
  const capped = run(LARGE_JOB, { steps: 10_000 })
  const max = run(LARGE_JOB, { steps: POLICY.maxSteps })
  assert.deepEqual(capped, max)

  const medium = 'Implement pagination for the users and orders endpoints and add tests'
  assert.deepEqual(run(medium, { steps: 500 }), run(medium, { steps: POLICY.mediumStepCap }))

  const few = run(LARGE_JOB, { steps: 2 })
  assert.equal(few.allow, false)
  assert.match(few.reason, /^too-few-steps:/)

  // Invalid estimates fall back to the prompt-based guess.
  assert.deepEqual(run(LARGE_JOB, { steps: Number.NaN }), run(LARGE_JOB))
  assert.deepEqual(run(LARGE_JOB, { steps: -5 }), run(LARGE_JOB))
})

test('agent estimate can promote a borderline prompt but not a scope-less one', () => {
  const borderline = 'Translate the en.json strings into German, French and Spanish locale files'
  assert.equal(classifyPrompt(borderline).score, 1)
  assert.match(run(borderline).reason, /^small-scope:/)
  assert.equal(run(borderline, { steps: 10 }).allow, true)
  assert.match(run('Upgrade to React 19', { steps: 40 }).reason, /^small-scope:/)
})

test('more root context or more steps never reduces savings', () => {
  let prev = -Infinity
  for (const rootTokens of [40_000, 80_000, 160_000, 320_000]) {
    const d = run(LARGE_JOB, { rootTokens, rootCached: rootTokens - 5_000 })
    assert.ok(d.savings! >= prev)
    prev = d.savings!
  }
  prev = -Infinity
  for (const steps of [4, 8, 16, 32, 40]) {
    const d = run(LARGE_JOB, { steps })
    assert.ok(d.savings! >= prev)
    prev = d.savings!
  }
})

test('garbage numeric input does not throw and yields finite results', () => {
  const d = run(LARGE_JOB, {
    rootTokens: Number.NaN,
    rootCached: -1,
    workerTokens: Number.POSITIVE_INFINITY,
    workerCached: -10,
    minSavings: Number.NaN,
  })
  for (const v of [d.stayUSD, d.delegateUSD, d.savings]) assert.ok(Number.isFinite(v))
  // rootCached beyond rootTokens is clamped.
  assert.deepEqual(
    run(LARGE_JOB, { rootTokens: 100_000, rootCached: 999_999 }),
    run(LARGE_JOB, { rootTokens: 100_000, rootCached: 100_000 }),
  )
  // @ts-expect-error: non-string prompt from untyped callers
  assert.equal(decide({ ...BASE, prompt: undefined }).allow, false)
})

test('deterministic and does not mutate input', () => {
  const input: DecideInput = {
    ...BASE,
    root: { ...PREMIUM },
    worker: { ...CHEAP },
    prompt: LARGE_JOB,
    steps: 12,
  }
  const snapshot = structuredClone(input)
  const a = decide(input)
  const b = decide(input)
  assert.deepEqual(a, b)
  assert.deepEqual(input, snapshot)
})

test('pasted code does not count as scope', () => {
  const code = '```ts\n' + 'export function a() {}\n'.repeat(200) + '```'
  const d = run(`Fix the typo in this function\n${code}`, { steps: 40 })
  assert.equal(d.allow, false)
  assert.match(d.reason, /^trivial:/)
})

test('polite question form of a large job is treated as a request', () => {
  assert.equal(
    classifyPrompt('Could you migrate every test file across the repo from Jest to Vitest?').kind,
    'work',
  )
  assert.equal(
    classifyPrompt('What is the best way to migrate every test file to Vitest?').kind,
    'conversational',
  )
})

test('allow for a full root rewrite when worker time can exhaust its cache lifetime', () => {
  const warm = run(LARGE_JOB, { rootTTLms: 300000, workerStepMs: 1000 })
  const cold = run(LARGE_JOB, { rootTTLms: 300000, workerStepMs: 15000 })
  assert.equal(warm.stayUSD, cold.stayUSD)
  assert.ok(cold.delegateUSD! > warm.delegateUSD! + 0.9)
  assert.match(cold.reason, /root cache expires/)
})

test('verification steps and worker opt-outs do not turn small work into a batch', () => {
  for (const prompt of [
    'Change a single line in src/app.ts and update all tests',
    'Change the login button text and run all tests',
    'Rename the one function in auth.ts and run all the tests',
    'Do not use a worker. Migrate 55 files from Jest to Vitest',
    'Create a file FUSION_TEST.md at the repo root containing a heading and one sentence. Then confirm it exists.',
  ])
    assert.equal(run(prompt, { rootTokens: 500_000 }).allow, false, prompt)
})
