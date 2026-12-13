import test from 'node:test'
import assert from 'node:assert/strict'
import { inspect } from 'node:util'
import { CHAIN_CAP, MAX_KEYS, MIN_PRIOR_TOKENS, PrefixTracker, measureReuse } from '../src/cache.ts'

const SECRET = 'sk-live-TOPSECRET-4242'
const msg = (role: string, text: string) => ({ role, content: [{ type: 'text', text }] })
const base = () => ({
  model: 'provider/root',
  system: [{ type: 'text', text: 'You are helpful. ' + SECRET }],
  tools: {
    read: {
      description: 'Read a file',
      parameters: { type: 'object', properties: { path: { type: 'string' } } },
    },
    edit: {
      description: 'Edit a file',
      parameters: { type: 'object', properties: { path: { type: 'string' } } },
    },
  },
  messages: [msg('user', 'hello ' + SECRET)] as unknown[],
})

test('first, identical, then long append-only growth keeps the whole prefix', () => {
  const t = new PrefixTracker()
  const req = base()
  assert.deepEqual(
    { ...t.observe('s', req), fingerprint: undefined },
    {
      change: 'first',
      sharedMessages: 0,
      fingerprint: undefined,
    },
  )
  const same = t.observe('s', structuredClone(req))
  assert.equal(same.change, 'identical')
  assert.equal(same.sharedMessages, 1)
  assert.equal(same.fingerprint, t.observe('s', req).fingerprint)
  assert.match(same.fingerprint, /^[0-9a-f]{16}$/)

  // Grow past CHAIN_CAP so the final-digest path is exercised too.
  let prevLen = 1
  for (const step of [1, 50, 2000, CHAIN_CAP, 300]) {
    for (let i = 0; i < step; i++)
      req.messages.push(msg(i % 2 ? 'user' : 'assistant', `turn ${prevLen + i}`))
    const r = t.observe('s', req)
    assert.equal(r.change, 'append', `step ${step}`)
    assert.equal(r.sharedMessages, prevLen)
    prevLen = req.messages.length
  }
  assert.ok(prevLen > CHAIN_CAP)
  assert.equal(t.observe('s', req).change, 'identical')
})

test('in-place mutation of an earlier message is a history change at that index', () => {
  const t = new PrefixTracker()
  const req = base()
  for (let i = 0; i < 10; i++) req.messages.push(msg('assistant', `m${i}`))
  t.observe('s', req)
  ;(req.messages[4] as { content: { text: string }[] }).content[0]!.text = 'edited by a hook'
  const r = t.observe('s', req)
  assert.equal(r.change, 'history')
  assert.equal(r.sharedMessages, 4)
  // A later observation compares with the mutated state, not the original.
  assert.equal(t.observe('s', req).change, 'identical')
})

test('mutation past the checkpoint cap still reports history with a lower bound', () => {
  const t = new PrefixTracker()
  const req = base()
  for (let i = 0; i < CHAIN_CAP + 20; i++) req.messages.push(msg('user', `x${i}`))
  t.observe('s', req)
  req.messages[CHAIN_CAP + 10] = msg('user', 'changed')
  const r = t.observe('s', req)
  assert.equal(r.change, 'history')
  assert.equal(r.sharedMessages, CHAIN_CAP)
})

test('removal, truncation and reordering are history changes', () => {
  const t = new PrefixTracker()
  const req = base()
  for (let i = 0; i < 6; i++) req.messages.push(msg('user', `m${i}`))
  t.observe('s', req)
  const truncated = { ...req, messages: req.messages.slice(0, 3) }
  assert.deepEqual(pick(t.observe('s', truncated)), { change: 'history', sharedMessages: 3 })
  t.observe('s', req)
  const swapped = [...req.messages]
  ;[swapped[2], swapped[3]] = [swapped[3], swapped[2]]
  assert.deepEqual(pick(t.observe('s', { ...req, messages: swapped })), {
    change: 'history',
    sharedMessages: 2,
  })
  // Shortened and then edited: shared can't exceed the new length.
  t.observe('s', req)
  assert.deepEqual(pick(t.observe('s', { ...req, messages: [] })), {
    change: 'history',
    sharedMessages: 0,
  })
})

test('model, system and tools changes invalidate the whole prefix, in that precedence', () => {
  const t = new PrefixTracker()
  const req = base()
  req.messages.push(msg('assistant', 'ok'))
  t.observe('s', req)

  const sys = structuredClone(req)
  sys.system.push({ type: 'text', text: 'extra instruction' })
  assert.deepEqual(pick(t.observe('s', sys)), { change: 'system', sharedMessages: 0 })

  const schema = structuredClone(sys)
  schema.tools.edit.parameters.properties = {
    path: { type: 'string' },
    line: { type: 'number' },
  } as never
  assert.deepEqual(pick(t.observe('s', schema)), { change: 'tools', sharedMessages: 0 })

  const desc = structuredClone(schema)
  desc.tools.read.description = 'Read a file (updated)'
  assert.equal(t.observe('s', desc).change, 'tools')

  const both = { ...structuredClone(desc), model: 'provider/other', system: [] }
  assert.deepEqual(pick(t.observe('s', both)), { change: 'model', sharedMessages: 0 })
  // After invalidation, the new state is the baseline again.
  both.messages.push(msg('user', 'next'))
  assert.deepEqual(pick(t.observe('s', both)), { change: 'append', sharedMessages: 2 })
})

test('tool and key order matter and are not normalized away', () => {
  const t = new PrefixTracker()
  const req = base()
  t.observe('s', req)
  const reordered = { ...req, tools: { edit: req.tools.edit, read: req.tools.read } }
  assert.equal(t.observe('s', reordered).change, 'tools')
  t.observe('s', req)
  const sys = [{ text: req.system[0]!.text, type: 'text' }]
  assert.equal(t.observe('s', { ...req, system: sys }).change, 'system')
})

test('encoding follows the wire: undefined keys and toJSON, but types stay distinct', () => {
  const t = new PrefixTracker()
  const req = base()
  t.observe('s', { ...req, system: { a: 1 } })
  assert.equal(t.observe('s', { ...req, system: { a: 1, b: undefined, f() {} } }).change, 'identical')
  t.observe('s', { ...req, system: new Date(0) })
  assert.equal(t.observe('s', { ...req, system: new Date(0) }).change, 'identical')
  assert.equal(t.observe('s', { ...req, system: new Date(1) }).change, 'system')
  t.observe('s', { ...req, system: ['1'] })
  assert.equal(t.observe('s', { ...req, system: [1] }).change, 'system')
  assert.equal(t.observe('s', { ...req, system: ['1', ''] }).change, 'system')
  assert.equal(t.observe('s', { ...req, system: ['1'] }).change, 'system')
  assert.equal(t.observe('s', { ...req, system: ['1'] }).change, 'identical')
})

test('odd data never throws and stays deterministic', () => {
  const t = new PrefixTracker()
  const cyclic: Record<string, unknown> = { a: 1 }
  cyclic.self = cyclic
  const hostile = {
    get boom() {
      throw new Error('getter')
    },
  }
  const { proxy, revoke } = Proxy.revocable({}, {})
  revoke()
  const throwingKeys = new Proxy(
    {},
    {
      ownKeys() {
        throw new Error('keys')
      },
    },
  )
  let deep: unknown = 'leaf'
  for (let i = 0; i < 10_000; i++) deep = { deep }
  const odd = {
    model: 'm',
    system: [cyclic, hostile, proxy, throwingKeys, 10n, Symbol('s'), NaN, -0, Infinity, null, undefined],
    tools: { bytes: new Uint8Array([1, 2, 3]), deep, map: new Map([[1, 2]]) },
    messages: [cyclic, deep, new Array(5_000_000), hostile] as unknown[],
  }
  const a = t.observe('odd', odd)
  assert.equal(a.change, 'first')
  assert.equal(t.observe('odd', odd).change, 'identical')
  const bytes = { ...odd, tools: { ...odd.tools, bytes: new Uint8Array([1, 2, 4]) } }
  assert.equal(t.observe('odd', bytes).change, 'tools')

  // Non-array or unreadable messages, odd models, odd keys.
  assert.doesNotThrow(() =>
    t.observe('x', {
      model: undefined as never,
      system: undefined,
      tools: null,
      messages: 'hi' as never,
    }),
  )
  assert.equal(
    t.observe('x', {
      model: undefined as never,
      system: undefined,
      tools: null,
      messages: 'hi' as never,
    }).change,
    'identical',
  )
  assert.doesNotThrow(() =>
    t.observe('y', { model: 'm', system: 1, tools: 2, messages: proxy as never }),
  )
  assert.doesNotThrow(() => t.observe(undefined as never, base()))
})

test('memory stays bounded: LRU cap on keys and reset frees state', () => {
  const t = new PrefixTracker()
  for (let i = 0; i < MAX_KEYS * 4; i++) t.observe(`session-${i}`, base())
  assert.equal(t.size, MAX_KEYS)
  // The most recent keys survive and the oldest are evicted.
  assert.equal(t.observe(`session-${MAX_KEYS * 4 - 1}`, base()).change, 'identical')
  assert.equal(t.observe('session-0', base()).change, 'first')
  assert.equal(t.size, MAX_KEYS)
  // A touched key moves to the front of the LRU.
  t.observe(`session-${MAX_KEYS * 3 + 1}`, base())
  for (let i = 0; i < MAX_KEYS - 1; i++) t.observe(`fresh-${i}`, base())
  assert.equal(t.observe(`session-${MAX_KEYS * 3 + 1}`, base()).change, 'identical')

  const u = new PrefixTracker()
  u.observe('a', base())
  u.reset('a')
  u.reset('never-seen')
  assert.equal(u.size, 0)
  assert.equal(u.observe('a', base()).change, 'first')
  // Long keys are stored as a digest, not verbatim.
  const long = 'k'.repeat(10_000)
  u.observe(long, base())
  assert.equal(u.observe(long, base()).change, 'identical')
  assert.ok(!inspect(u, { depth: Infinity, showHidden: true, maxStringLength: Infinity }).includes(long))
  u.reset(long)
  assert.equal(u.size, 1)
})

test('no raw content is retained or exposed', () => {
  const t = new PrefixTracker()
  const req = base()
  for (let i = 0; i < 20; i++) req.messages.push(msg('user', `${SECRET} turn ${i}`))
  const r = t.observe('s', req)
  t.observe('s', req)
  const dump = inspect(t, {
    depth: Infinity,
    showHidden: true,
    maxArrayLength: Infinity,
    maxStringLength: Infinity,
  })
  for (const needle of [SECRET, 'TOPSECRET', 'Read a file', 'provider/root', 'hello']) {
    assert.ok(!dump.includes(needle), needle)
    assert.ok(!JSON.stringify(r).includes(needle), needle)
  }
  // Fingerprints are keyed per tracker instance, so they can't be matched across processes.
  assert.notEqual(new PrefixTracker().observe('s', req).fingerprint, r.fingerprint)
})

test('measureReuse: normalized disjoint totals and rates', () => {
  assert.deepEqual(measureReuse(0, { input: 0, read: 0, write: 0, output: 5 }), {
    totalInput: 0,
    hitRate: null,
    retention: null,
    regression: false,
  })
  const warm = measureReuse(90_000, { input: 2_000, read: 90_000, write: 8_000, output: 500 })
  assert.equal(warm.totalInput, 100_000)
  assert.equal(warm.hitRate, 0.9)
  assert.equal(warm.retention, 1)
  assert.equal(warm.regression, false)
  // Output never counts towards the prompt.
  assert.equal(measureReuse(0, { input: 10, read: 0, write: 0, output: 1e9 }).totalInput, 10)
})

test('measureReuse flags substantial unexpected loss only', () => {
  const lost = measureReuse(100_000, { input: 5_000, read: 20_000, write: 85_000, output: 1 })
  assert.equal(lost.retention, 0.2)
  assert.equal(lost.regression, true)
  // Boundary: exactly 80% retained is fine, just under is not.
  assert.equal(
    measureReuse(100_000, { input: 20_000, read: 80_000, write: 0, output: 0 }).regression,
    false,
  )
  assert.equal(
    measureReuse(100_000, { input: 20_001, read: 79_999, write: 0, output: 0 }).regression,
    true,
  )
  // Tiny previous prompts are below provider cache minimums.
  assert.equal(
    measureReuse(MIN_PRIOR_TOKENS - 1, { input: 5_000, read: 0, write: 0, output: 0 }).regression,
    false,
  )
  assert.equal(
    measureReuse(MIN_PRIOR_TOKENS, { input: 5_000, read: 0, write: 0, output: 0 }).regression,
    true,
  )
  // A shrunk prompt (compaction, revert) is an expected loss.
  const compacted = measureReuse(150_000, { input: 30_000, read: 10_000, write: 0, output: 0 })
  assert.equal(compacted.regression, false)
  assert.ok(compacted.retention! < 0.1)
  // Over-reads clamp retention to 1.
  assert.equal(measureReuse(10_000, { input: 0, read: 50_000, write: 0, output: 0 }).retention, 1)
})

test('measureReuse sanitizes odd numbers', () => {
  const r = measureReuse(NaN, { input: -5, read: Infinity, write: Number.NaN, output: -1 })
  assert.deepEqual(r, { totalInput: 0, hitRate: null, retention: null, regression: false })
  const s = measureReuse(-100, { input: 10, read: 10, write: undefined as never, output: 0 })
  assert.deepEqual(s, { totalInput: 20, hitRate: 0.5, retention: null, regression: false })
})

function pick(r: { change: string; sharedMessages: number }) {
  return { change: r.change, sharedMessages: r.sharedMessages }
}
