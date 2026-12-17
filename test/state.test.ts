import test from 'node:test'
import assert from 'node:assert/strict'
import { config, ratesFor } from '../src/config.ts'
import { hasBackgroundParam, isCompletionNotice, route, Session } from '../src/state.ts'

const rates = {
  'provider/root': { input: 4, output: 20, read: 0.2, write: 5 },
  'provider/worker': { input: 0.1, output: 0.5, read: 0.01, write: 0.125 },
}
const worker = 'provider/worker'
const cfg = config({ worker, rates })
const big = 'Migrate all 50 files in src to the new API and run tests'

test('one attempted delegation per user message, even across tool calls', () => {
  const s = new Session('provider/root', 'root')
  s.startTurn('first', big)
  s.attempted = true
  s.startTurn('first', 'ignored')
  assert.equal(s.attempted, true)
  assert.equal(s.scope.kind, 'work')
  assert.ok(!JSON.stringify(s).includes(big))
  s.startTurn('next', 'Fix a typo in README')
  assert.equal(s.attempted, false)
  assert.equal(route(cfg, new Map(), s, undefined, 10).allow, false)
})
test('long requests retain their scope and explicit delegation opt-outs', () => {
  const s = new Session('provider/root', 'root')
  const request = big + '\n```\n' + 'x'.repeat(40_000) + '\n```'
  s.startTurn('first', request)
  assert.equal(s.scope.kind, 'work')
  s.startTurn('next', request + '\nDo not delegate.')
  assert.equal(s.scope.kind, 'opt-out')
})
test('rate resolution handles tier boundaries, variants, and unknown plans', () => {
  const costs = new Map([
    [
      'provider/worker',
      [
        { input: 1, output: 2, cache: { read: 0.1, write: 0 } },
        { input: 2, output: 4, cache: { read: 0.2, write: 3 }, tier: { size: 100_000 } },
      ],
    ],
  ])
  const c = config({ worker })
  assert.equal(ratesFor(c, costs, worker + '#high', 100_000)?.write, 1)
  assert.equal(ratesFor(c, costs, worker, 100_001)?.write, 3)
  assert.equal(ratesFor(c, costs, 'provider/unknown', 100), undefined)
  assert.equal(ratesFor(cfg, costs, worker, 100_001)?.write, 0.125)
  const s = new Session('provider/root', 'root')
  s.startTurn('first', big)
  assert.equal(route(c, costs, s, undefined, 20).allow, false)
  assert.equal(route(cfg, costs, s, undefined, 20).allow, true)
  assert.equal(route({ ...cfg, minSavings: 0.99 }, costs, s, undefined, 20).allow, false)
})
test('only observed read/write tokens within lifetime count as warm', () => {
  const root = new Session('provider/root', 'root')
  root.observe({ input: 100, read: 1234, write: 56, output: 5 }, 100)
  assert.equal(root.warm(120, 50), 1290)
  assert.equal(root.warm(150, 50), 0)
  root.invalidate()
  assert.equal(root.warm(120, 50), 0)
})
test('config rejects invalid bounds and model references', () => {
  assert.throws(() => config({ worker: 'test' }))
  assert.throws(() => config({ worker, minSavings: -1 }))
  assert.throws(() => config({ worker, rates: { [worker]: { input: 5 } } }))
})

test('a slower worker can make an otherwise attractive delegation unprofitable', () => {
  const s = new Session('provider/root', 'root')
  s.startTurn('first', 'Migrate all 12 routes from Express to Hono and update tests')
  s.observe({ input: 0, read: 120000, write: 0, output: 500 }, 100)
  assert.equal(route({ ...cfg, workerStepMs: 1000 }, new Map(), s, undefined, 120).allow, true)
  assert.equal(route({ ...cfg, workerStepMs: 60_000 }, new Map(), s, undefined, 120).allow, false)
})

test('compaction-window tool freeze holds additions across turns until reset while respecting revocations and updated schemas', () => {
  const s = new Session('provider/root', 'root')
  assert.deepEqual(s.tools.assemble({}), {})
  const base = { read: 1, write: 2 }
  assert.deepEqual(s.tools.assemble(base), base)
  // Same turn or follow-up turn in the same compaction window: keep order and hold new tools
  assert.deepEqual(s.tools.assemble({ image: 0, write: 2, read: 1 }), base)
  s.startTurn('t2', 'Follow-up turn')
  assert.deepEqual(s.tools.assemble({ image: 0, write: 2, read: 1 }), base)
  // Revoked tools drop immediately and updated schemas pass through without admitting late additions
  assert.deepEqual(s.tools.assemble({ image: 0, read: 3 }), { read: 3 })
  // Re-enabled tool returns to its original slot in the frozen window
  assert.deepEqual(Object.keys(s.tools.assemble({ image: 0, write: 4, read: 3 })), ['read', 'write'])
  assert.deepEqual(s.tools.assemble({}), {})
  // After compaction resets the window, newly discovered tools are admitted cleanly
  s.tools.reset()
  assert.deepEqual(Object.keys(s.tools.assemble({ image: 0, read: 3, write: 4 })), [
    'image',
    'read',
    'write',
  ])
})

test('subscription mode leaves routing to the lead for expensive, unpriced and short follow-ups', () => {
  const sub = config({ worker, mode: 'subscription', minSavings: 1 })
  const s = new Session('provider/root', 'root')
  for (const prompt of [big, 'Continue', 'Fix a typo in README']) {
    s.startTurn(prompt, prompt)
    assert.equal(route(sub, new Map(), s, undefined, 0).allow, true)
    assert.equal(route({ ...sub, rates }, new Map(), s, undefined, 0).allow, true)
  }
  for (const prompt of [
    'Do not delegate this',
    'Fix the tests without any delegation',
    'No subagents',
  ]) {
    s.startTurn(prompt, prompt)
    assert.equal(route(sub, new Map(), s, undefined, 0).allow, false)
  }
  assert.throws(() => config({ worker, mode: 'other' }))
  assert.throws(() => config({ worker, mode: 'subscription', buildMarker: 'too short' }))
  assert.equal(config({ worker }).agent, 'fusion')
  assert.equal(config({ worker, agent: 'fusion-astra', description: 'Astra + Terra' }).agent, 'fusion-astra')
  assert.equal(
    config({ worker, agent: 'fusion-astra', description: '  Astra + Terra  ' }).description,
    'Astra + Terra',
  )
  assert.throws(() => config({ worker, agent: 'build' }))
  assert.throws(() => config({ worker, agent: 'Bad Name' }))
  assert.throws(() => config({ worker, description: '   ' }))
  assert.equal(
    config({ worker, root: 'provider/root#high', pickerId: 'fusion-root', pickerName: '  Fusion Root  ' })
      .pickerName,
    'Fusion Root',
  )
  assert.throws(() => config({ worker, pickerId: 'fusion-root' }))
  assert.throws(() => config({ worker, root: 'provider/root', pickerId: 'Bad/ID' }))
  assert.throws(() => config({ worker, root: 'provider/root', pickerId: 'fusion-root', pickerName: '  ' }))
})

test('OpenCode 2.5 completion notices and subagent schema detection', () => {
  assert.equal(isCompletionNotice('<subagent id="1">done</subagent>'), true)
  assert.equal(
    isCompletionNotice('<background-result kind="subagent" sessionID="ses_1" state="completed">ok</background-result>'),
    true,
  )
  assert.equal(
    isCompletionNotice([{ type: 'text', text: '  <background-result kind="subagent">ok</background-result>' }]),
    true,
  )
  assert.equal(isCompletionNotice('Do not delegate this'), false)
  assert.equal(isCompletionNotice([{ type: 'text', text: 'Fix a bug' }]), false)

  assert.equal(
    hasBackgroundParam({ type: 'object', properties: { prompt: { type: 'string' }, background: { type: 'boolean' } } }),
    true,
  )
  assert.equal(
    hasBackgroundParam({ type: 'object', properties: { prompt: { type: 'string' }, agent: { type: 'string' } } }),
    false,
  )
  assert.equal(hasBackgroundParam(undefined), false)

  const s = new Session('provider/root', 'root')
  assert.equal(s.busy, false)
  assert.equal(s.dispatchedInStep, false)
  assert.equal(s.subagentHasBackground, undefined)
})
