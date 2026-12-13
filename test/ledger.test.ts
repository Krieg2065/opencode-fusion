import test from 'node:test'
import assert from 'node:assert/strict'
import { execFile } from 'node:child_process'
import { appendFile, chmod, mkdtemp, readFile, rm, stat, symlink, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { MAX_LINE_BYTES, normalizeUsage, price, record, serialize, type Entry } from '../src/ledger.ts'

const script = fileURLToPath(new URL('../scripts/report.mjs', import.meta.url))
const posix = process.platform !== 'win32'

async function temp() {
  const dir = await mkdtemp(join(tmpdir(), 'fusion-ledger-'))
  return {
    dir,
    file: join(dir, 'state', 'usage.jsonl'),
    done: () => rm(dir, { recursive: true, force: true }),
  }
}

function report(...args: string[]) {
  return new Promise<{ code: number; stdout: string; stderr: string }>((resolve) => {
    execFile(process.execPath, [script, ...args], (error, stdout, stderr) => {
      resolve({ code: error ? Number(error.code ?? 1) : 0, stdout, stderr })
    })
  })
}

const usage = (input: number, read: number, write: number, output: number) => ({
  input,
  read,
  write,
  output,
})
const base = {
  at: 1_765_000_000_000,
  session: 'a'.repeat(32),
  role: 'root',
  model: 'venice/claude-opus-5-5',
} as const

test('price uses $/million per disjoint field, null without rates, zero rates are free', () => {
  const rates = { input: 4, read: 0.2, write: 5, output: 20 }
  assert.equal(price(usage(1_000_000, 0, 0, 0), rates), 4)
  assert.equal(price(usage(500_000, 1_000_000, 200_000, 100_000), rates), 2 + 0.2 + 1 + 2)
  assert.equal(price(usage(10, 10, 10, 10), undefined), null)
  assert.equal(price(usage(10, 10, 10, 10), null), null)
  assert.equal(price(usage(10, 10, 10, 10), { input: 0, read: 0, write: 0, output: 0 }), 0)
  assert.equal(price(usage(10, 0, 0, 0), { input: Number.NaN, read: 0, write: 0, output: 0 }), null)
  assert.equal(price(usage(10, 0, 0, 0), { input: -1, read: 0, write: 0, output: 0 }), null)
  // Bad token counts never produce NaN or negative cost.
  assert.equal(price(usage(-5, Number.NaN, Infinity, 1_000_000), rates), 20)
  assert.deepEqual(normalizeUsage({ input: 1.9, read: -1 } as never), usage(1, 0, 0, 0))
})

test('records are allow-listed, bounded and free of prompts, paths and raw IDs', () => {
  const secret = 'Please refactor /Users/alice/secret-project/src/index.ts now'
  const entry = {
    ...base,
    session: 'ses_raw/../../etc',
    model: '/Users/alice/models/x',
    kind: 'decision',
    allow: false,
    reason: 'below-threshold: ' + secret + ' C:\\temp\\file ~/x ' + 'x'.repeat(5000),
    stayUSD: 0.5,
    delegateUSD: Number.POSITIVE_INFINITY,
    prompt: secret,
    path: '/Users/alice/secret-project',
  } as unknown as Entry
  const line = serialize(entry)
  assert.ok(line.endsWith('\n') && !line.slice(0, -1).includes('\n'))
  assert.ok(Buffer.byteLength(line) <= MAX_LINE_BYTES)
  const r = JSON.parse(line)
  assert.deepEqual(Object.keys(r), [
    'v',
    'at',
    'session',
    'role',
    'model',
    'kind',
    'allow',
    'reason',
    'stayUSD',
    'delegateUSD',
  ])
  assert.match(r.session, /^h[0-9a-f]{31}$/)
  assert.equal(r.model, 'unknown')
  assert.equal(r.delegateUSD, null)
  assert.ok(r.reason.startsWith('below-threshold:'))
  for (const leak of ['/Users', 'alice', 'secret-project', 'index.ts', 'C:', '~/', 'etc']) {
    assert.ok(!line.includes(leak), `leaked ${leak}`)
  }
  assert.throws(
    () => serialize({ ...base, kind: 'usage', role: 'admin' } as unknown as Entry),
    TypeError,
  )
  assert.throws(() => serialize({ ...base, kind: 'prompt' } as unknown as Entry), TypeError)

  const u = JSON.parse(
    serialize({
      ...base,
      kind: 'usage',
      usage: { input: 12.7, read: -3, write: Number.NaN, output: 4, extra: 9 } as never,
      requestID: 'msg_01ABC',
      costUSD: -1,
      retention: 3,
      regression: 'yes' as never,
    }),
  )
  assert.deepEqual(u.usage, usage(12, 0, 0, 4))
  assert.equal(u.requestID, 'msg_01ABC')
  assert.equal(u.costUSD, null)
  assert.equal(u.retention, 1)
  assert.equal(u.regression, false)
  const p = JSON.parse(serialize({ ...base, kind: 'prefix', change: 'Rewrote /etc/passwd' }))
  assert.equal(p.change, 'other')
  assert.equal(JSON.parse(serialize({ ...base, kind: 'prefix', change: 'append' })).change, 'append')
})

test('record appends durable 0600 lines in order and refuses symlinks', async () => {
  const t = await temp()
  try {
    await Promise.all(
      Array.from({ length: 25 }, (_, i) =>
        record(t.file, {
          ...base,
          at: base.at + i,
          kind: 'usage',
          usage: usage(i, 0, 0, 1),
          requestID: 'r' + i,
          costUSD: 0,
        }),
      ),
    )
    const lines = (await readFile(t.file, 'utf8')).trimEnd().split('\n')
    assert.equal(lines.length, 25)
    assert.deepEqual(
      lines.map((l) => JSON.parse(l).requestID),
      Array.from({ length: 25 }, (_, i) => 'r' + i),
    )
    if (posix) {
      assert.equal((await stat(t.file)).mode & 0o777, 0o600)
      await chmod(t.file, 0o644)
      await record(t.file, { ...base, kind: 'prefix', change: 'append' })
      assert.equal((await stat(t.file)).mode & 0o777, 0o600)
      const link = join(t.dir, 'link.jsonl')
      const target = join(t.dir, 'target.txt')
      await writeFile(target, 'keep\n')
      await symlink(target, link)
      await assert.rejects(record(link, { ...base, kind: 'prefix', change: 'append' }))
      assert.equal(await readFile(target, 'utf8'), 'keep\n')
    }
    await assert.rejects(record('', { ...base, kind: 'prefix' }), TypeError)
  } finally {
    await t.done()
  }
})

test('report summarizes by role and model with dedupe, missing prices and regressions', async () => {
  const t = await temp()
  try {
    const worker = {
      ...base,
      role: 'worker',
      model: 'venice/claude-haiku-5-5',
      session: 'b'.repeat(32),
    } as const
    const entries: Entry[] = [
      { ...base, kind: 'prefix', change: 'first' },
      { ...base, kind: 'prefix', change: 'append' },
      // Same requestID twice in one session: the later, complete record wins.
      { ...base, kind: 'usage', usage: usage(1000, 0, 500, 100), requestID: 'm1', costUSD: 0.01 },
      { ...base, kind: 'usage', usage: usage(1000, 0, 1000, 200), requestID: 'm1', costUSD: 0.02 },
      {
        ...base,
        kind: 'usage',
        usage: usage(100, 3000, 0, 50),
        requestID: 'm2',
        costUSD: 0.005,
        retention: 1,
      },
      // Same requestID in another session is a different request.
      {
        ...base,
        session: 'c'.repeat(32),
        kind: 'usage',
        usage: usage(10, 0, 0, 5),
        requestID: 'm1',
        costUSD: null,
      },
      {
        ...base,
        kind: 'usage',
        usage: usage(200, 100, 0, 10),
        requestID: 'm3',
        regression: true,
        retention: 0.03,
      },
      { ...base, kind: 'prefix', change: 'rewrite' },
      {
        ...base,
        kind: 'decision',
        allow: false,
        reason: 'below-threshold: saves $0.01 < minimum $0.05',
      },
      {
        ...base,
        kind: 'decision',
        allow: false,
        reason: 'missing rates',
        stayUSD: null,
        delegateUSD: null,
      },
      {
        ...base,
        kind: 'decision',
        allow: true,
        reason: 'delegate: saves $0.40',
        stayUSD: 0.5,
        delegateUSD: 0.1,
      },
      // Zero pricing is priced (free), not missing.
      { ...worker, kind: 'usage', usage: usage(4000, 0, 0, 800), requestID: 'w1', costUSD: 0 },
    ]
    for (const e of entries) await record(t.file, e)
    // Malformed, partial and hostile lines are skipped.
    await appendFile(
      t.file,
      [
        'not json',
        '{"kind":"usage","role":"root"',
        '[]',
        JSON.stringify({ ...base, kind: 'usage', usage: { input: 'x', read: 0, write: 0, output: 0 } }),
        JSON.stringify({ ...base, role: 'admin', kind: 'usage', usage: usage(1, 1, 1, 1) }),
        '',
        '{"v":1,"at":1,"session":"x","role":"root","model":"m","kind":"usage","usage":{"input":1',
      ].join('\n'),
    )

    const res = await report(t.file, '--json')
    assert.equal(res.code, 0, res.stderr)
    const s = JSON.parse(res.stdout)
    assert.equal(s.malformed, 6)
    assert.equal(s.duplicates, 1)
    assert.equal(s.sessions, 3)
    assert.equal(s.byModel.length, 2)
    const root = s.byModel.find((g: { role: string }) => g.role === 'root')
    assert.equal(root.requests, 4)
    assert.equal(root.input, 1000 + 100 + 10 + 200)
    assert.equal(root.read, 3100)
    assert.equal(root.write, 1000)
    assert.equal(root.output, 200 + 50 + 5 + 10)
    assert.equal(root.unpriced, 2)
    assert.equal(root.priced, 2)
    assert.ok(Math.abs(root.costUSD - 0.025) < 1e-12)
    assert.ok(Math.abs(root.hitRatio - 3100 / (1310 + 3100 + 1000)) < 1e-12)
    assert.equal(root.regressions, 1)
    const w = s.byModel.find((g: { role: string }) => g.role === 'worker')
    assert.equal(w.costUSD, 0)
    assert.equal(w.unpriced, 0)
    assert.equal(w.hitRatio, 0)
    assert.equal(s.total.requests, 5)
    assert.ok(Math.abs(s.total.hitRatio - 3100 / (5310 + 3100 + 1000)) < 1e-12)
    assert.equal(s.decisions.total, 3)
    assert.equal(s.decisions.delegated, 1)
    assert.ok(Math.abs(s.decisions.savingsUSD - 0.4) < 1e-12)
    assert.deepEqual(s.decisions.reasons, { 'below-threshold': 1, 'missing rates': 1 })
    assert.deepEqual(s.prefix, {
      total: 3,
      changes: { first: 1, append: 1, rewrite: 1 },
      invalidations: 1,
    })

    const text = await report(t.file)
    assert.equal(text.code, 0)
    assert.match(text.stdout, /venice\/claude-opus-5-5/)
    assert.match(text.stdout, /venice\/claude-haiku-5-5/)
    assert.match(text.stdout, /\$0\.0250\*/)
    assert.match(text.stdout, /2 of 5 requests had no price/)
    assert.match(text.stdout, /duplicate usage records merged: 1, malformed lines skipped: 6/)
    assert.match(text.stdout, /Routing decisions: 3 \(delegated 1, kept on root 2\)/)
    assert.match(text.stdout, /Cache regressions: 1, prefix invalidations: 1/)
  } finally {
    await t.done()
  }
})

test('report handles empty, all-unpriced, missing and invalid input', async () => {
  const t = await temp()
  try {
    await writeFile(join(t.dir, 'empty.jsonl'), '\n\n')
    const empty = await report(join(t.dir, 'empty.jsonl'))
    assert.equal(empty.code, 0)
    assert.match(empty.stdout, /No usage recorded/)
    assert.match(empty.stdout, /no delegation decisions/)

    await record(t.file, { ...base, kind: 'usage', usage: usage(5, 0, 0, 5), requestID: 'x' })
    const unpriced = await report(t.file, '--json')
    const s = JSON.parse(unpriced.stdout)
    assert.equal(s.total.costUSD, null)
    assert.equal(s.total.unpriced, 1)
    assert.match((await report(t.file)).stdout, /n\/a/)

    const missing = await report(join(t.dir, 'nope.jsonl'))
    assert.equal(missing.code, 1)
    assert.match(missing.stderr, /ENOENT/)
    assert.ok(!missing.stderr.includes(t.dir), 'error output must not echo the path')
    assert.equal((await report()).code, 2)
  } finally {
    await t.done()
  }
})

test('adaptive dispatches count worker reuse without summing a repeated job estimate', async () => {
  const d = await temp()
  try {
    for (const [dispatch, resume] of [
      ['background', false],
      ['foreground', true],
    ] as const) {
      await record(d.file, {
        ...base,
        kind: 'decision',
        allow: true,
        dispatch,
        resume,
        stayUSD: 5,
        delegateUSD: 3,
      })
    }
    const result = await report(d.file, '--json')
    assert.equal(result.code, 0)
    const { decisions } = JSON.parse(result.stdout)
    assert.equal(decisions.background, 1)
    assert.equal(decisions.foreground, 1)
    assert.equal(decisions.resumed, 1)
    assert.equal(decisions.pricedDelegations, 0)
    assert.equal(decisions.savingsUSD, 0)
  } finally {
    await d.done()
  }
})
