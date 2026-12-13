// Privacy-safe, append-only local usage ledger (JSON Lines).
//
// Every record is rebuilt from an allow-list of fields, so prompts, file paths,
// tool input and raw host IDs never reach disk. Strings that do not match a
// strict shape are hashed (IDs) or replaced (models, reasons). Each line is
// bounded in size and written with a single O_APPEND write, the file is created
// 0600 inside a 0700 directory, symlinks are refused, and the file rotates to
// `<file>.1` once it would exceed MAX_FILE_BYTES.
import { createHash } from 'node:crypto'
import { constants } from 'node:fs'
import { mkdir, open, rename } from 'node:fs/promises'
import { dirname } from 'node:path'

export type Usage = { input: number; read: number; write: number; output: number }
export type Rates = { input: number; read: number; write: number; output: number }
export type Entry = {
  at: number
  session: string
  role: 'root' | 'worker'
  model: string
  kind: 'usage' | 'decision' | 'prefix'
  usage?: Usage
  requestID?: string
  costUSD?: number | null
  change?: string
  retention?: number | null
  regression?: boolean
  allow?: boolean
  dispatch?: 'background' | 'foreground'
  resume?: boolean
  reason?: string
  stayUSD?: number | null
  delegateUSD?: number | null
}

export const LEDGER_VERSION = 1
export const MAX_LINE_BYTES = 1024
export const MAX_FILE_BYTES = 16 * 1024 * 1024
const MAX_TOKENS = 1e10
const MAX_USD = 1e7
const ID = /^[A-Za-z0-9_-]{1,64}$/
const MODEL = /^[A-Za-z0-9][A-Za-z0-9._:@#+/-]{0,127}$/
const CHANGE = /^[a-z][a-z0-9-]{0,31}$/

const hash = (s: string) => 'h' + createHash('sha256').update(s).digest('hex').slice(0, 31)

/** Opaque IDs pass through when already safe; anything else is replaced by its hash. */
function opaque(value: unknown): string {
  const s = typeof value === 'string' ? value : String(value ?? '')
  return ID.test(s) ? s : hash(s)
}

/** Model names are `provider/model[#variant]`. Anything path-like is dropped. */
function safeModel(value: unknown): string {
  if (typeof value !== 'string' || !MODEL.test(value)) return 'unknown'
  if (value.includes('..') || value.includes('//')) return 'unknown'
  return value
}

/** Reason codes may carry short numeric summaries; never paths or control characters. */
function safeReason(value: unknown): string | undefined {
  if (typeof value !== 'string') return undefined
  const words = value
    .replace(/[^\x20-\x7e]+/g, ' ')
    .split(/\s+/)
    .filter(Boolean)
    .map((w) => (/[/\\~`]/.test(w) ? '[redacted]' : w))
  const out = words.join(' ').slice(0, 160).trim()
  return out || undefined
}

const count = (n: unknown) =>
  typeof n === 'number' && Number.isFinite(n) && n > 0 ? Math.min(Math.floor(n), MAX_TOKENS) : 0

function usd(n: unknown): number | null {
  return typeof n === 'number' && Number.isFinite(n) && n >= 0 && n <= MAX_USD ? n : null
}

/** Normalizes a usage object to disjoint, non-negative integer token counts. */
export function normalizeUsage(usage: Partial<Usage> | undefined | null): Usage {
  return {
    input: count(usage?.input),
    read: count(usage?.read),
    write: count(usage?.write),
    output: count(usage?.output),
  }
}

/**
 * Cost in USD for one request. Rates are $ per million tokens for each disjoint
 * usage field. Returns null when rates are absent or invalid; zero rates price to 0.
 */
export function price(usage: Usage, rates?: Rates | null): number | null {
  if (!rates) return null
  const keys = ['input', 'read', 'write', 'output'] as const
  for (const k of keys) {
    const r = rates[k]
    if (typeof r !== 'number' || !Number.isFinite(r) || r < 0) return null
  }
  const u = normalizeUsage(usage)
  const total = keys.reduce((sum, k) => sum + u[k] * rates[k], 0) / 1e6
  return Number.isFinite(total) ? total : null
}

/** Builds the exact object that is written, from an allow-list of fields. */
export function sanitize(entry: Entry): Record<string, unknown> {
  if (!entry || typeof entry !== 'object') throw new TypeError('ledger entry must be an object')
  if (entry.role !== 'root' && entry.role !== 'worker')
    throw new TypeError('ledger entry has an invalid role')
  if (entry.kind !== 'usage' && entry.kind !== 'decision' && entry.kind !== 'prefix') {
    throw new TypeError('ledger entry has an invalid kind')
  }
  const at =
    typeof entry.at === 'number' && Number.isFinite(entry.at) && entry.at > 0
      ? Math.floor(entry.at)
      : Date.now()
  const out: Record<string, unknown> = {
    v: LEDGER_VERSION,
    at,
    session: opaque(entry.session),
    role: entry.role,
    model: safeModel(entry.model),
    kind: entry.kind,
  }
  if (entry.kind === 'usage') {
    out.usage = normalizeUsage(entry.usage)
    if (entry.requestID !== undefined && entry.requestID !== '') out.requestID = opaque(entry.requestID)
    out.costUSD = usd(entry.costUSD)
    if (entry.retention !== undefined) {
      const r = entry.retention
      out.retention = typeof r === 'number' && Number.isFinite(r) ? Math.min(1, Math.max(0, r)) : null
    }
    if (entry.regression !== undefined) out.regression = entry.regression === true
  } else if (entry.kind === 'decision') {
    out.allow = entry.allow === true
    if (entry.dispatch === 'foreground' || entry.dispatch === 'background') {
      out.dispatch = entry.dispatch
      out.resume = entry.resume === true
    }
    const reason = safeReason(entry.reason)
    if (reason) out.reason = reason
    out.stayUSD = usd(entry.stayUSD)
    out.delegateUSD = usd(entry.delegateUSD)
  } else {
    out.change = typeof entry.change === 'string' && CHANGE.test(entry.change) ? entry.change : 'other'
  }
  return out
}

/** Serializes one record to a single bounded line (including the trailing newline). */
export function serialize(entry: Entry): string {
  const record = sanitize(entry)
  let line = JSON.stringify(record) + '\n'
  if (Buffer.byteLength(line) > MAX_LINE_BYTES) {
    delete record.reason
    line = JSON.stringify(record) + '\n'
  }
  if (Buffer.byteLength(line) > MAX_LINE_BYTES) throw new RangeError('ledger record exceeds size bound')
  return line
}

// Writes to one file are serialized within the process to preserve order.
const queues = new Map<string, Promise<void>>()

async function append(file: string, line: string) {
  await mkdir(dirname(file), { recursive: true, mode: 0o700 })
  const flags = constants.O_WRONLY | constants.O_APPEND | constants.O_CREAT | (constants.O_NOFOLLOW ?? 0)
  let handle = await open(file, flags, 0o600)
  try {
    let stat = await handle.stat()
    if (!stat.isFile()) throw new Error('ledger path is not a regular file')
    if (stat.size > 0 && stat.size + Buffer.byteLength(line) > MAX_FILE_BYTES) {
      await handle.close()
      await rename(file, file + '.1')
      handle = await open(file, flags, 0o600)
      stat = await handle.stat()
    }
    if (process.platform !== 'win32' && (stat.mode & 0o777) !== 0o600) await handle.chmod(0o600)
    await handle.write(line)
    await handle.datasync()
  } finally {
    await handle.close().catch(() => {})
  }
}

/** Appends one sanitized record. Rejects on invalid entries or I/O failure. */
export async function record(file: string, entry: Entry): Promise<void> {
  if (typeof file !== 'string' || !file) throw new TypeError('ledger file path is required')
  const line = serialize(entry)
  const prev = queues.get(file) ?? Promise.resolve()
  const task = prev.then(
    () => append(file, line),
    () => append(file, line),
  )
  queues.set(file, task)
  try {
    await task
  } finally {
    if (queues.get(file) === task) queues.delete(file)
  }
}
