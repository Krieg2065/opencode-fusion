import { homedir } from 'node:os'
import { join } from 'node:path'
import type { Rates } from './policy.ts'

const RESERVED_AGENTS = new Set(['build', 'plan', 'general', 'explore', 'summary', 'title'])

export interface Config {
  agent: string
  description?: string
  pickerId?: string
  pickerName?: string
  mode: 'economy' | 'subscription'
  buildMarker?: string
  worker: string
  root?: string
  minSavings: number
  ttlMs: number
  workerStepMs: number
  ledger: string | false
  rates: Record<string, Rates>
}

export function config(input: Record<string, unknown>): Config {
  function model(value: unknown) {
    if (typeof value !== 'string' || !/^[\w.-]+\/[\w./:-]+(?:#[\w.-]+)?$/.test(value)) {
      throw new Error('Fusion expects a provider/model or provider/model#variant')
    }
    return value
  }
  function number(value: unknown, min: number, max: number) {
    if (typeof value !== 'number' || !Number.isFinite(value) || value < min || value > max)
      throw new Error(`Fusion expects a number between ${min} and ${max}`)
    return value
  }
  const agent = input.agent === undefined ? 'fusion' : input.agent
  if (typeof agent !== 'string' || !/^[a-z0-9][a-z0-9-]{0,63}$/.test(agent) || RESERVED_AGENTS.has(agent)) {
    throw new Error('Fusion expects a lowercase agent id (a-z, 0-9, hyphens) that is not a built-in agent')
  }
  const description = input.description === undefined ? undefined : input.description
  if (description !== undefined && (typeof description !== 'string' || !description.trim())) {
    throw new Error('Fusion expects a non-empty description string')
  }
  const pickerId = input.pickerId === undefined ? undefined : input.pickerId
  if (
    pickerId !== undefined &&
    (!input.root || typeof pickerId !== 'string' || !/^[a-z0-9][a-z0-9._-]{0,63}$/.test(pickerId))
  ) {
    throw new Error('Fusion pickerId requires a root model and a lowercase model id')
  }
  const pickerName = input.pickerName === undefined ? undefined : input.pickerName
  if (pickerName !== undefined && (typeof pickerName !== 'string' || !pickerName.trim())) {
    throw new Error('Fusion expects a non-empty pickerName string')
  }
  if (input.sidekick !== undefined && input.worker !== undefined && input.sidekick !== input.worker)
    throw new Error('Specify one sidekick model')
  const mode = input.mode ?? 'economy'
  if (mode !== 'economy' && mode !== 'subscription') throw new Error('Unknown Fusion mode')
  const buildMarker = input.buildMarker
  if (
    buildMarker !== undefined &&
    (mode !== 'subscription' ||
      !input.root ||
      typeof buildMarker !== 'string' ||
      buildMarker.trim().length < 12)
  )
    throw new Error('Scoped Build requires a subscription root and distinctive prompt marker')
  const rates: Record<string, Rates> = {}
  for (const [key, v] of Object.entries(input.rates ?? {})) {
    const price = (name: keyof Rates) => number(v?.[name], 0, 1_000_000)
    rates[model(key)] = {
      input: price('input'),
      read: price('read'),
      write: price('write'),
      output: price('output'),
    }
  }
  const state = process.env.XDG_STATE_HOME || join(homedir(), '.local', 'state')
  return {
    agent,
    description: description?.trim(),
    pickerId,
    pickerName: pickerName?.trim(),
    mode,
    buildMarker,
    worker: model(input.sidekick ?? input.worker),
    root: input.root === undefined ? undefined : model(input.root),
    minSavings: number(input.minSavings ?? 0.25, 0, 1),
    workerStepMs: number(input.workerStepMs ?? 8000, 1, 3_600_000),
    ttlMs: number(input.ttlMs ?? 300_000, 0, 86_400_000),
    ledger: input.ledger === false ? false : join(state, 'opencode-fusion', 'usage.jsonl'),
    rates,
  }
}

export type Cost = {
  tier?: { size: number }
  input: number
  output: number
  cache: { read: number; write: number }
}

export function ratesFor(
  config: Config,
  costs: Map<string, readonly Cost[]>,
  key: string,
  tokens: number,
): Rates | undefined {
  const name = key.split('#')[0]
  const custom = config.rates[key] ?? config.rates[name]
  if (custom) return custom
  const tier = costs
    .get(name)
    ?.filter((c) => !c.tier || tokens > c.tier.size)
    .sort((a, b) => (b.tier?.size ?? 0) - (a.tier?.size ?? 0))[0]
  // Empty or all-zero catalogs often mean a plan has no metered pricing.
  if (!tier || !(tier.input > 0 && tier.output > 0)) return
  return {
    input: tier.input,
    output: tier.output,
    read: tier.cache.read || tier.input,
    write: tier.cache.write || tier.input,
  }
}

export function modelName(ref: { providerID: string; id: string; variant?: string }) {
  return (
    ref.providerID + '/' + ref.id + (ref.variant && ref.variant !== 'default' ? '#' + ref.variant : '')
  )
}
