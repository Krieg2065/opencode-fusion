import { createHmac, randomBytes } from 'node:crypto'

/**
 * Prefix-stability diagnostics for the request OpenCode assembles.
 *
 * Provider prompt caches (explicit or implicit) reuse the longest byte-identical
 * prefix of a request. A request is roughly `model | system | tools | messages[0..n]`,
 * so any change in an earlier block invalidates everything after it. This module
 * tells the caller which block broke the prefix and how many leading messages are
 * still reusable, without keeping any request content.
 *
 * Design rationale:
 * - Privacy: only keyed digests (HMAC-SHA256 truncated to 128 bits) are stored or
 *   returned. The HMAC key is random per tracker instance and never leaves memory,
 *   so a logged fingerprint can't be matched against guessed content (for example
 *   "yes") outside this process, and nothing raw is persisted.
 * - Order-preserving: arrays and object keys are hashed in the order they would be
 *   serialized. Reordering tools or keys changes the bytes sent to the provider and
 *   therefore breaks the provider cache, so it must not be hidden by sorting.
 * - JSON-like semantics: values are encoded the way JSON.stringify would put them on
 *   the wire (toJSON is honored, undefined/function properties are skipped), but the
 *   encoding is type-tagged, so it can't collide by accident.
 * - Robustness: cycles, BigInt, symbols, throwing getters/proxies, huge sparse arrays
 *   and deep nesting are encoded as markers and never throw or stall the request path.
 *   Depth and node budgets bound the work for each block.
 * - Hash once per block: system, tools, and each message are serialized exactly once
 *   per observe. Messages are folded into a running chain c[i] = H(c[i-1], m[i]), so
 *   an equal c[i] implies the whole prefix 0..i is equal.
 * - Bounded state: per key we keep three digests, chain checkpoints for at most
 *   CHAIN_CAP messages (16 bytes each) and a final chain digest. Keys are kept in an
 *   LRU capped at MAX_KEYS, so a long-running process doesn't leak sessions that were
 *   never reset. Identity caching (WeakMap) is deliberately avoided: OpenCode hooks
 *   mutate messages in place, and that mutation is exactly what must be detected.
 */

export type PrefixChange = 'first' | 'model' | 'system' | 'tools' | 'history' | 'append' | 'identical'

export interface PrefixInput {
  system: unknown
  tools: unknown
  messages: readonly unknown[]
  model: string
}

export interface PrefixObservation {
  change: PrefixChange
  /** Leading messages whose prefix (including model, system and tools) is unchanged. */
  sharedMessages: number
  /** Short, process-local digest of the whole request; safe to log. */
  fingerprint: string
}

/** Digest size in bytes. 128 bits makes accidental collisions negligible for diagnostics. */
const DIGEST = 16
/** Sessions tracked at once; least-recently observed are evicted first. */
export const MAX_KEYS = 256
/** Messages that get an individual chain checkpoint. Messages past this get only a final digest. */
export const CHAIN_CAP = 4096
/** Messages scanned individually. The rest are summarized by their count only. */
const MAX_MESSAGES = 65_536
/** Nesting depth limit; deeper values are replaced by a marker instead of overflowing the stack. */
const MAX_DEPTH = 256
/** Values visited per block. Keeps hostile or gigantic inputs from stalling the request path. */
const MAX_NODES = 2_000_000
/** Keys longer than this are stored as a digest so that key memory stays bounded too. */
const MAX_KEY_LENGTH = 128
/** Pending text before it is flushed into the hash; avoids building multi-MB strings. */
const FLUSH = 1 << 16

interface Entry {
  model: Buffer
  system: Buffer
  tools: Buffer
  /** Chain checkpoints c[0..min(length,CHAIN_CAP)-1], DIGEST bytes each. */
  chain: Buffer
  /** Chain digest after the last message (or the empty seed). */
  final: Buffer
  length: number
}

type Hmac = ReturnType<typeof createHmac>

/** Streams a JSON-like, type-tagged encoding of a value into an HMAC. */
class Encoder {
  private out = ''
  private nodes = 0
  private readonly ancestors = new Set<object>()
  private readonly mac: Hmac
  constructor(mac: Hmac) {
    this.mac = mac
  }
  private write(s: string) {
    this.out += s
    if (this.out.length >= FLUSH) this.flush()
  }
  flush() {
    if (this.out) this.mac.update(this.out)
    this.out = ''
  }
  value(v: unknown, depth = 0): void {
    if (++this.nodes > MAX_NODES) return this.write('!budget')
    switch (typeof v) {
      case 'string':
        return this.write('s' + v.length + ':' + v)
      case 'number':
        return this.write('n' + (Object.is(v, -0) ? '-0' : String(v)) + ';')
      case 'boolean':
        return this.write(v ? 't' : 'f')
      case 'bigint':
        return this.write('b' + v.toString() + ';')
      case 'undefined':
        return this.write('u')
      case 'symbol':
        return this.write('y')
      case 'function':
        return this.write('F')
    }
    if (v === null) return this.write('z')
    const o = v as object
    if (depth >= MAX_DEPTH) return this.write('!deep')
    if (this.ancestors.has(o)) return this.write('!cycle')
    this.ancestors.add(o)
    try {
      this.object(o, depth + 1)
    } catch {
      // Throwing proxies, revoked proxies and hostile getters end up here.
      this.write('!throw')
    } finally {
      this.ancestors.delete(o)
    }
  }
  private object(o: object, depth: number) {
    // Mirror JSON.stringify: an object with toJSON (like Date) is sent as its result.
    const toJSON = (o as { toJSON?: unknown }).toJSON
    if (typeof toJSON === 'function') {
      this.write('J')
      return this.value(toJSON.call(o), depth)
    }
    if (ArrayBuffer.isView(o)) {
      // Hash the bytes directly instead of walking every index as a key.
      this.flush()
      this.mac.update(`B${o.byteLength}:`)
      this.mac.update(new Uint8Array(o.buffer, o.byteOffset, o.byteLength))
      return
    }
    if (Array.isArray(o)) {
      const n = o.length
      this.write('[' + n + ':')
      for (let i = 0; i < n; i++) {
        if (this.nodes > MAX_NODES) return this.write('!budget]')
        this.value(o[i], depth)
      }
      return this.write(']')
    }
    this.write('{')
    for (const k of Object.keys(o)) {
      if (this.nodes > MAX_NODES) return this.write('!budget}')
      let x: unknown
      try {
        x = (o as Record<string, unknown>)[k]
      } catch {
        this.write('k' + k.length + ':' + k + '!throw')
        continue
      }
      // JSON omits these properties entirely, so they don't affect the wire bytes.
      if (x === undefined || typeof x === 'function' || typeof x === 'symbol') continue
      this.write('k' + k.length + ':' + k)
      this.value(x, depth)
    }
    this.write('}')
  }
}

const eq = (a: Buffer, b: Buffer) => a.length === b.length && a.equals(b)

export class PrefixTracker {
  /** Random per instance: digests are only comparable inside this process. */
  private readonly secret = randomBytes(32)
  private readonly entries = new Map<string, Entry>()

  /** Sessions currently tracked. Never exceeds MAX_KEYS. */
  get size() {
    return this.entries.size
  }

  private slot(raw: string) {
    const key = typeof raw === 'string' ? raw : String(raw)
    return key.length > MAX_KEY_LENGTH ? 'h:' + this.hex(this.digest('key', key)) : 'k:' + key
  }

  private hex(b: Buffer) {
    return b.toString('hex')
  }

  /** Keyed digest of one block. The label keeps blocks in separate domains. */
  private digest(label: string, value: unknown, seed?: Buffer) {
    const mac = createHmac('sha256', this.secret).update(label + '\0')
    if (seed) mac.update(seed)
    const enc = new Encoder(mac)
    enc.value(value)
    enc.flush()
    return mac.digest().subarray(0, DIGEST)
  }

  observe(key: string, input: PrefixInput): PrefixObservation {
    const model = this.digest('model', input?.model)
    const system = this.digest('system', input?.system)
    const tools = this.digest('tools', input?.tools)

    // Odd data: a non-array messages value is treated as a single message, and an
    // unreadable one (like a revoked proxy) as empty.
    let list: ArrayLike<unknown> = []
    let length = 0
    try {
      const raw = input?.messages as unknown
      list = Array.isArray(raw) ? raw : raw == null ? [] : [raw]
      length = list.length >>> 0
    } catch {}
    const scanned = Math.min(length, MAX_MESSAGES)

    const slot = this.slot(key)
    const prev = this.entries.get(slot)
    const stored = Math.min(length, CHAIN_CAP)
    // Buffer.alloc, not allocUnsafe: a pooled slice would pin a shared 8 KiB slab for the entry's lifetime.
    const chain = Buffer.alloc(stored * DIGEST)
    let c = this.digest('seed', null)
    // While prev is reusable, track whether the previous final digest shows up in this chain.
    const prevLength = prev?.length ?? -1
    let prevFinalMatched = prevLength === 0
    for (let i = 0; i < scanned; i++) {
      let m: unknown
      try {
        m = list[i]
      } catch {
        m = Symbol()
      }
      c = this.digest('msg', m, c)
      if (i < stored) c.copy(chain, i * DIGEST)
      if (prev && i + 1 === prevLength && eq(c, prev.final)) prevFinalMatched = true
    }
    if (length > scanned) {
      // Count-only tail summary. Messages this far out are diagnostically irrelevant.
      c = this.digest('overflow', length - scanned, c)
      if (prev && length === prevLength && eq(c, prev.final)) prevFinalMatched = true
    }
    const final = c

    const fp = createHmac('sha256', this.secret)
      .update('fingerprint\0')
      .update(model)
      .update(system)
      .update(tools)
      .update(final)
      .digest('hex')
      .slice(0, 16)

    // LRU: move this key to the newest position, evict the oldest past the cap.
    this.entries.delete(slot)
    this.entries.set(slot, { model, system, tools, chain, final, length })
    while (this.entries.size > MAX_KEYS) {
      const oldest = this.entries.keys().next().value
      if (oldest === undefined) break
      this.entries.delete(oldest)
    }

    if (!prev) return { change: 'first', sharedMessages: 0, fingerprint: fp }
    // Precedence follows the cache prefix: an earlier block change invalidates all messages.
    if (!eq(model, prev.model)) return { change: 'model', sharedMessages: 0, fingerprint: fp }
    if (!eq(system, prev.system)) return { change: 'system', sharedMessages: 0, fingerprint: fp }
    if (!eq(tools, prev.tools)) return { change: 'tools', sharedMessages: 0, fingerprint: fp }

    // Longest common chain prefix among checkpoints both requests stored.
    const both = Math.min(stored, prev.chain.length / DIGEST)
    let shared = 0
    while (
      shared < both &&
      chain.compare(
        prev.chain,
        shared * DIGEST,
        (shared + 1) * DIGEST,
        shared * DIGEST,
        (shared + 1) * DIGEST,
      ) === 0
    )
      shared++
    let change: PrefixChange
    if (prevFinalMatched) {
      // The previous final chain digest appears in this chain, so the whole old prefix survived.
      // That holds even past CHAIN_CAP, where no checkpoints exist.
      change = length === prev.length ? 'identical' : 'append'
      shared = prev.length
    } else {
      // A message was edited, removed or reordered (compaction, revert, hook mutation).
      // Past CHAIN_CAP, this is a lower bound.
      change = 'history'
      shared = Math.min(shared, length, prev.length)
    }
    return { change, sharedMessages: shared, fingerprint: fp }
  }

  reset(key: string): void {
    this.entries.delete(this.slot(key))
  }
}

export interface ReuseUsage {
  input: number
  read: number
  write: number
  output: number
}

export interface Reuse {
  /** All prompt tokens: uncached input + cache reads + cache writes. */
  totalInput: number
  /** Share of this prompt served from cache, or null for an empty prompt. */
  hitRate: number | null
  /** Share of the previous prompt read back from cache (0..1), or null with no previous prompt. */
  retention: number | null
  /** True when a large previous prompt that should have been reused was mostly not. */
  regression: boolean
}

/** Previous prompts smaller than this are below typical provider cache minimums, so they say nothing. */
export const MIN_PRIOR_TOKENS = 2048
/** Retention below this fraction of the previous prompt counts as a substantial loss. */
export const RETENTION_FLOOR = 0.8

const count = (n: unknown) => (typeof n === 'number' && Number.isFinite(n) && n > 0 ? n : 0)

/**
 * Cache reuse between two consecutive requests of one session.
 *
 * Usage fields are treated as disjoint (OpenCode reports `input` without cached
 * tokens), so the whole prompt is input + read + write. Retention compares cache reads
 * with the previous prompt's total. In an append-only conversation, the previous prompt
 * is a prefix of this one and should be read back almost entirely.
 *
 * A regression is flagged only when the loss is unexpected:
 * - the previous prompt was big enough to be cacheable at all (MIN_PRIOR_TOKENS), and
 * - this prompt did not shrink. A smaller prompt means content was removed (compaction,
 *   revert), so a lower hit rate is expected. PrefixTracker reports that as 'history'.
 */
export function measureReuse(previousInput: number, usage: ReuseUsage): Reuse {
  const input = count(usage?.input)
  const read = count(usage?.read)
  const write = count(usage?.write)
  const prev = count(previousInput)
  const totalInput = input + read + write
  const hitRate = totalInput > 0 ? read / totalInput : null
  const retention = prev > 0 ? Math.min(1, read / prev) : null
  const regression =
    retention !== null && prev >= MIN_PRIOR_TOKENS && totalInput >= prev && retention < RETENTION_FLOOR
  return { totalInput, hitRate, retention, regression }
}
