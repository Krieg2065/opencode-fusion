#!/usr/bin/env node
// Summarizes a Fusion usage ledger (JSON Lines written by src/ledger.ts).
//
//   node scripts/report.mjs <ledger.jsonl> [<ledger.jsonl.1> ...] [--json]
//
// Malformed, partial or oversized lines are skipped and counted. Usage records
// are deduplicated by requestID within a session (the latest record wins).
// Requests without a price are counted, never treated as free.
import { createReadStream, realpathSync } from 'node:fs'
import { pathToFileURL } from 'node:url'
import { createInterface } from 'node:readline'

const MAX_LINE = 64 * 1024
const ROLES = new Set(['root', 'worker'])
const KINDS = new Set(['usage', 'decision', 'prefix'])

const isCount = (n) => typeof n === 'number' && Number.isFinite(n) && n >= 0
const isUSD = (n) => typeof n === 'number' && Number.isFinite(n) && n >= 0
const isText = (s, max = 256) => typeof s === 'string' && s.length > 0 && s.length <= max

/** Returns a validated record, or null when the line cannot be trusted. */
export function parse(line) {
  if (line.length > MAX_LINE) return null
  let r
  try {
    r = JSON.parse(line)
  } catch {
    return null
  }
  if (!r || typeof r !== 'object' || Array.isArray(r)) return null
  if (!ROLES.has(r.role) || !KINDS.has(r.kind)) return null
  if (!isText(r.session, 128) || !isText(r.model) || !isCount(r.at)) return null
  if (r.kind === 'usage') {
    const u = r.usage
    if (!u || typeof u !== 'object') return null
    if (!['input', 'read', 'write', 'output'].every((k) => isCount(u[k]))) return null
    if (r.requestID !== undefined && !isText(r.requestID, 128)) return null
  }
  return r
}

function bucket() {
  return {
    requests: 0,
    input: 0,
    read: 0,
    write: 0,
    output: 0,
    costUSD: 0,
    priced: 0,
    unpriced: 0,
    regressions: 0,
  }
}

function add(b, r) {
  const u = r.usage
  b.requests++
  b.input += u.input
  b.read += u.read
  b.write += u.write
  b.output += u.output
  if (isUSD(r.costUSD)) {
    b.costUSD += r.costUSD
    b.priced++
  } else b.unpriced++
  if (r.regression === true) b.regressions++
}

const hitRatio = (b) => {
  const total = b.input + b.read + b.write
  return total > 0 ? b.read / total : null
}

const reasonCode = (reason) =>
  typeof reason === 'string' && reason.trim() ? reason.split(':')[0].trim().slice(0, 48) : 'unspecified'

/** Builds the summary object from validated records, in ledger order. */
export function summarize(records, meta = {}) {
  const usage = new Map()
  let duplicates = 0
  let anonymous = 0
  const decisions = {
    background: 0,
    foreground: 0,
    resumed: 0,
    total: 0,
    delegated: 0,
    kept: 0,
    savingsUSD: 0,
    pricedDelegations: 0,
    reasons: {},
  }
  const prefix = { total: 0, changes: {}, invalidations: 0 }
  const sessions = new Set()
  let first = Infinity
  let last = -Infinity
  for (const r of records) {
    sessions.add(r.session)
    first = Math.min(first, r.at)
    last = Math.max(last, r.at)
    if (r.kind === 'usage') {
      const key = r.requestID === undefined ? `#${anonymous++}` : `${r.session}\u0000${r.requestID}`
      if (usage.has(key)) {
        duplicates++
        usage.delete(key)
      }
      usage.set(key, r)
    } else if (r.kind === 'decision') {
      decisions.total++
      if (r.allow === true) {
        decisions.delegated++
        if (r.dispatch === 'background' || r.dispatch === 'foreground') {
          decisions[r.dispatch]++
          if (r.resume === true) decisions.resumed++
        } else if (isUSD(r.stayUSD) && isUSD(r.delegateUSD)) {
          decisions.savingsUSD += r.stayUSD - r.delegateUSD
          decisions.pricedDelegations++
        }
      } else {
        decisions.kept++
        const code = reasonCode(r.reason)
        decisions.reasons[code] = (decisions.reasons[code] ?? 0) + 1
      }
    } else {
      prefix.total++
      const change = isText(r.change, 32) ? r.change : 'other'
      prefix.changes[change] = (prefix.changes[change] ?? 0) + 1
      if (!['first', 'append', 'identical'].includes(change)) prefix.invalidations++
    }
  }
  const groups = new Map()
  const total = bucket()
  for (const r of usage.values()) {
    const key = `${r.role}\u0000${r.model}`
    if (!groups.has(key)) groups.set(key, { role: r.role, model: r.model, ...bucket() })
    add(groups.get(key), r)
    add(total, r)
  }
  const rows = [...groups.values()]
    .sort((a, b) => a.role.localeCompare(b.role) || a.model.localeCompare(b.model))
    .map((g) => ({ ...g, hitRatio: hitRatio(g), costUSD: g.priced ? g.costUSD : null }))
  return {
    records: records.length,
    malformed: meta.malformed ?? 0,
    duplicates,
    sessions: sessions.size,
    from: Number.isFinite(first) ? first : null,
    to: Number.isFinite(last) ? last : null,
    byModel: rows,
    total: { ...total, hitRatio: hitRatio(total), costUSD: total.priced ? total.costUSD : null },
    decisions,
    prefix,
  }
}

export async function load(files) {
  const records = []
  let malformed = 0
  for (const file of files) {
    const lines = createInterface({
      input: createReadStream(file, { encoding: 'utf8' }),
      crlfDelay: Infinity,
    })
    for await (const line of lines) {
      if (!line.trim()) continue
      const r = parse(line)
      if (r) records.push(r)
      else malformed++
    }
  }
  return { records, malformed }
}

// ---- Text rendering ----

const int = (n) => Math.round(n).toLocaleString('en-US')
const pct = (n) => (n === null ? '-' : (n * 100).toFixed(1) + '%')
const money = (n) => {
  if (n === null) return 'n/a'
  const sign = n < 0 ? '-' : ''
  const a = Math.abs(n)
  return sign + '$' + (a !== 0 && a < 1 ? a.toFixed(4) : a.toFixed(2))
}
const cost = (b) => (b.costUSD === null ? 'n/a' : money(b.costUSD) + (b.unpriced ? '*' : ''))
const date = (ms) =>
  ms === null ? '-' : new Date(ms).toISOString().replace('T', ' ').slice(0, 16) + ' UTC'

function table(head, rows) {
  const widths = head.map((h, i) => Math.max(h.length, ...rows.map((r) => String(r[i]).length)))
  const fmt = (r) =>
    r.map((c, i) => (i < 2 ? String(c).padEnd(widths[i]) : String(c).padStart(widths[i]))).join('  ')
  return [fmt(head), widths.map((w) => '-'.repeat(w)).join('  '), ...rows.map(fmt)].join('\n')
}

export function render(s) {
  const out = []
  out.push('Fusion usage report')
  out.push(`Period: ${date(s.from)} to ${date(s.to)}`)
  const notes = [`Records: ${int(s.records)}`, `sessions: ${int(s.sessions)}`]
  if (s.duplicates) notes.push(`duplicate usage records merged: ${int(s.duplicates)}`)
  if (s.malformed) notes.push(`malformed lines skipped: ${int(s.malformed)}`)
  out.push(notes.join(', '))
  out.push('')
  if (!s.total.requests) {
    out.push('No usage recorded.')
  } else {
    const row = (b, role, model) => [
      role,
      model,
      int(b.requests),
      int(b.input),
      int(b.read),
      int(b.write),
      int(b.output),
      pct(b.hitRatio),
      int(b.regressions),
      cost(b),
    ]
    const head = [
      'Role',
      'Model',
      'Requests',
      'Input',
      'Cache read',
      'Cache write',
      'Output',
      'Hit ratio',
      'Regressions',
      'Cost',
    ]
    out.push(
      table(head, [
        ...s.byModel.map((g) => row(g, g.role === 'worker' ? 'sidekick' : g.role, g.model)),
        row(s.total, 'all', 'total'),
      ]),
    )
    if (s.total.unpriced) {
      out.push('')
      out.push(
        `* ${int(s.total.unpriced)} of ${int(s.total.requests)} requests had no price and are excluded from cost.` +
          ' Add rates for those models to price them.',
      )
    }
    out.push('Hit ratio = cache read / (input + cache read + cache write), weighted by tokens.')
  }
  out.push('')
  const d = s.decisions
  if (!d.total) out.push('Routing: no delegation decisions recorded.')
  else {
    out.push(
      `Routing decisions: ${int(d.total)} (delegated ${int(d.delegated)}, kept on root ${int(d.kept)})`,
    )
    if (d.background + d.foreground)
      out.push(
        `  Adaptive calls: ${int(d.background)} background, ${int(d.foreground)} foreground, ${int(d.resumed)} follow-ups`,
      )
    if (d.pricedDelegations) {
      out.push(
        `  Estimated savings from delegation: ${money(d.savingsUSD)} (${int(d.pricedDelegations)} priced)`,
      )
    }
    const reasons = Object.entries(d.reasons).sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]))
    for (const [code, n] of reasons) out.push(`  Kept on root, ${code}: ${int(n)}`)
  }
  const p = s.prefix
  const regressions = s.total.regressions
  out.push(`Cache regressions: ${int(regressions)}, prefix invalidations: ${int(p.invalidations)}`)
  if (p.total) {
    const changes = Object.entries(p.changes)
      .sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]))
      .map(([k, n]) => `${k} ${int(n)}`)
    out.push(`  Prefix changes: ${changes.join(', ')}`)
  }
  return out.join('\n')
}

async function main(argv) {
  const json = argv.includes('--json')
  const files = argv.filter((a) => a !== '--json')
  if (!files.length || files.some((f) => f.startsWith('-'))) {
    process.stderr.write('Usage: node scripts/report.mjs <ledger.jsonl> [more files...] [--json]\n')
    return 2
  }
  let data
  try {
    data = await load(files)
  } catch (error) {
    const code = error && typeof error === 'object' && 'code' in error ? error.code : 'error'
    process.stderr.write(`Cannot read ledger (${code}). Check the path and permissions.\n`)
    return 1
  }
  const summary = summarize(data.records, { malformed: data.malformed })
  process.stdout.write((json ? JSON.stringify(summary, null, 2) : render(summary)) + '\n')
  return 0
}

if (process.argv[1] && import.meta.url === pathToFileURL(realpathSync(process.argv[1])).href) {
  process.exitCode = await main(process.argv.slice(2))
}
