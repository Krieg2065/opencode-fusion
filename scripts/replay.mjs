// Offline diagnostic for MiMo's historical, disjoint token counters. No prompts
// or raw session IDs enter the output. This does not simulate model quality.
import { DatabaseSync } from 'node:sqlite'
import { measureReuse } from '../src/cache.ts'
import { Session, route } from '../src/state.ts'
import { config } from '../src/config.ts'

if (!process.argv[2]) {
  console.error('Usage: node scripts/replay.mjs /path/to/mimocode.db')
  process.exit(2)
}
const db = new DatabaseSync(process.argv[2], { readOnly: true })
const sessions = new Map()
const summary = new Map()
const cfg = config({
  worker: 'historical/worker',
  rates: {
    'historical/root': { input: 4, read: 0.2, write: 5, output: 20 },
    'historical/worker': { input: 0.1, read: 0.01, write: 0.125, output: 0.5 },
  },
})
const prompts = { total: 0, stay: 0, eligible: 0 }
try {
  const rows = db.prepare(`
    SELECT m.session_id AS sid, m.id, m.time_created AS created,
      m.data->>'$.role' AS role, m.data->>'$.modelID' AS model,
      m.data->>'$.tokens' AS tokens,
      CASE WHEN m.data->>'$.role' = 'user' THEN (
        SELECT group_concat(p.data->>'$.text',char(10)) FROM part p
        WHERE p.message_id=m.id AND p.data->>'$.type'='text'
          AND coalesce(p.data->>'$.synthetic',0)=0
      ) END AS prompt
    FROM message m WHERE m.data->>'$.agent'='Fusion' AND m.agent_id='main'
    ORDER BY m.session_id,m.time_created,m.id`)
  for (const row of rows.iterate()) {
    if (!sessions.has(row.sid)) sessions.set(row.sid, { root: new Session('historical/root', 'root') })
    const state = sessions.get(row.sid)
    if (row.role === 'user' && row.prompt) {
      state.root.startTurn(row.id, row.prompt)
      const decision = route(cfg, new Map(), state.root, undefined, row.created)
      prompts.total++
      if (decision.allow) prompts.eligible++
      else prompts.stay++
      continue
    }
    if (!row.model || !row.tokens || row.role !== 'assistant') continue
    const t = JSON.parse(row.tokens)
    const usage = {
      input: t.input ?? 0,
      read: t.cache?.read ?? 0,
      write: t.cache?.write ?? 0,
      output: t.output ?? 0,
    }
    const m = measureReuse(state.model === row.model ? state.root.total : 0, usage)
    if (!m.totalInput) continue
    if (!summary.has(row.model))
      summary.set(row.model, { requests: 0, total: 0, read: 0, withinMinute: 0, lowReuse: 0 })
    const model = summary.get(row.model)
    model.requests++
    model.total += m.totalInput
    model.read += usage.read
    if (m.retention !== null && row.created - state.root.updated < 60_000) {
      model.withinMinute++
      if (m.retention < 0.8) model.lowReuse++
    }
    state.root.observe(usage, row.created)
    state.model = row.model
  }
} finally {
  db.close()
}
console.log('Historical MiMo Fusion lead usage, nonempty requests')
for (const [id, m] of summary)
  console.log(
    id,
    m.requests,
    'calls,',
    ((100 * m.read) / m.total).toFixed(1) + '% cached,',
    m.lowReuse + '/' + m.withinMinute,
    'rapid follow-ups below 80% prior coverage',
  )
console.log(
  'Offline policy simulation with an isolated cold worker, a 25% threshold and illustrative root/worker rates in scripts/replay.mjs',
)
console.log(
  prompts.total,
  'text prompts,',
  prompts.stay,
  'stay on root,',
  prompts.eligible,
  'eligible for delegation',
)
