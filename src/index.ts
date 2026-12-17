import { Model, Plugin } from '@opencode/plugin'
import { PrefixTracker } from './cache.ts'
import { config, modelName, ratesFor, type Cost } from './config.ts'
import { price, record, type Entry } from './ledger.ts'
import { digest, hasBackgroundParam, isCompletionNotice, route, Session } from './state.ts'
import {
  applyGuidance,
  guideDiscovery,
  hasT3Orchestration,
  instructions,
  t3Boundary,
  toolDescription,
  workerInstructions,
  subscriptionInstructions,
  subscriptionWorker,
  subscriptionTool,
} from './guidance.ts'

const keyFor = (id: string) => 'worker/' + digest(id)
const sizeKey = (id: string, model: string) => 'input/' + digest(id + '/' + model)
const denied = (why: string) =>
  new Error(
    'Fusion kept this task on the root (' + why + '). Finish it directly without retrying delegation.',
  )

export default Plugin.define({
  id: 'opencode-fusion',
  async setup(ctx) {
    const cfg = config(ctx.options)
    const agentName = cfg.agent
    const workerKey = (id: string) =>
      agentName === 'fusion' ? keyFor(id) : 'worker/' + agentName + '/' + digest(id)
    const adaptive = cfg.mode === 'subscription'
    // Some hosts (including T3) select Build themselves. Scoped attachments never
    // replace Build or register a new agent. Both the root model and marker must match.
    const attached = !!cfg.buildMarker
    const costs = new Map<string, readonly Cost[]>()
    const sessions = new Map<string, Session>()
    const virtualSessions = new Set<string>()
    const tracker = new PrefixTracker()
    const controller = new AbortController()
    const writes = new Set<Promise<void>>()
    let warned = false
    const rootRef = cfg.root ? Model.Ref.parse(cfg.root) : undefined
    const pickerId = cfg.pickerId
    let registered = attached || Boolean(pickerId && rootRef)
    function warn() {
      if (!warned)
        console.warn('Fusion telemetry is incomplete. Check your ledger path and plugin compatibility.')
      warned = true
    }
    function log(id: string, session: Session, entry: Omit<Entry, 'session' | 'at' | 'role' | 'model'>) {
      if (!cfg.ledger) return
      const task = record(cfg.ledger, {
        session: digest(id),
        role: session.role,
        model: session.model,
        at: Date.now(),
        ...entry,
      })
        .catch(warn)
        .finally(() => writes.delete(task))
      writes.add(task)
    }
    function drop(id: string) {
      sessions.delete(id)
      virtualSessions.delete(id)
      tracker.reset(id)
    }
    function track(id: string, model: string, role: 'worker' | 'root') {
      let session = sessions.get(id)
      if (!session || session.role !== role || session.model !== model) {
        session = new Session(model, role)
      }
      sessions.delete(id)
      sessions.set(id, session)
      if (sessions.size > 256) drop(sessions.keys().next().value!)
      return session
    }
    let catalog: Promise<void> | undefined
    async function refresh() {
      const { data } = await ctx.model.list()
      costs.clear()
      for (const model of data) {
        if (model.enabled) costs.set(model.providerID + '/' + model.id, model.cost)
      }
    }
    if (pickerId && rootRef) {
      await ctx.model.transform((editor) => {
        const base = editor.get(rootRef.providerID, rootRef.id)
        if (!base || editor.get(rootRef.providerID, pickerId)) return
        const clone = structuredClone(base)
        editor.update(rootRef.providerID, pickerId, (m) => {
          Object.assign(m, clone, {
            id: pickerId,
            name: cfg.pickerName ?? cfg.description ?? pickerId,
            enabled: true,
            status: 'active',
          })
        })
      })
      await ctx.session.hook('experimental.model.resolve', (event) => {
        if (event.model.providerID === rootRef.providerID && event.model.id === pickerId) {
          if (event.kind === 'primary') virtualSessions.add(event.sessionID)
          const variant =
            event.model.variant && event.model.variant !== 'default'
              ? event.model.variant
              : rootRef.variant
          event.model = {
            providerID: rootRef.providerID,
            id: rootRef.id,
            ...(variant ? { variant } : {}),
          }
        } else if (event.kind === 'primary') {
          virtualSessions.delete(event.sessionID)
        }
      })
    }

    if (!attached)
      await ctx.agent.transform((editor) => {
        const build = editor.get('build')
        if (!build || editor.get(agentName)) return
        registered = true
        editor.update(agentName, (agent) => {
          // Preserve the host's configured edit/shell and subagent permissions.
          agent.permissions = structuredClone(build.permissions)
          agent.request = structuredClone(build.request)
          agent.steps = build.steps
          agent.system = build.system
          agent.mode = 'primary'
          agent.description =
            cfg.description ??
            (adaptive ? 'Adaptive coding with a sidekick agent' : 'Cost-gated delegation to a sidekick agent')
          agent.model = cfg.root ? Model.Ref.parse(cfg.root) : build.model
        })
      })

    // After a restart a resumed worker can be much larger than the cold-start estimate.
    // Restore only its size. Never assume a provider still has the prefix.
    async function restoreSize(id: string, session: Session) {
      const size = await ctx.storage.get(sizeKey(id, session.model)).catch(() => undefined)
      if (!session.total && typeof size === 'number' && Number.isSafeInteger(size) && size > 0)
        session.previousSize = size
    }
    await ctx.session.hook('experimental.idle', async ({ sessionID }) => {
      const session = sessions.get(sessionID)
      if (session?.total)
        await ctx.storage.set(sizeKey(sessionID, session.model), session.total).catch(warn)
      if (session?.role === 'worker') {
        for (const parent of sessions.values()) {
          if (parent.child === sessionID) parent.busy = false
        }
      }
    })

    // Listen to normalized host usage rather than intercepting provider streams.
    // Tail events can be delivered after execute.after, in particular on localhost.
    const watch = async () => {
      for await (const event of ctx.event.subscribe({
        signal: controller.signal,
        types: [
          'session.created',
          'session.deleted',
          'session.step.ended',
          'session.step.failed',
          'session.compaction.ended',
        ],
      })) {
        const id = event.data.sessionID
        if (event.type === 'session.created') {
          const { parentID, agent, model } = event.data
          const parent = parentID && sessions.get(parentID)
          if (
            parent &&
            parent.role === 'root' &&
            agent === 'general' &&
            model &&
            modelName(model) === cfg.worker &&
            (parent.pending || parent.busy || parent.child === id)
          ) {
            track(id, cfg.worker, 'worker')
          }
          continue
        }
        if (event.type === 'session.deleted') {
          const deleted = sessions.get(id)
          for (const [parentID, parent] of sessions) {
            if (parent.child !== id) continue
            parent.child = undefined
            parent.busy = false
            parent.lostChild = true
            await ctx.storage.remove(workerKey(parentID)).catch(warn)
          }
          if (deleted) await ctx.storage.remove(sizeKey(id, deleted.model)).catch(warn)
          if (deleted?.role === 'root') await ctx.storage.remove(workerKey(id)).catch(warn)
          drop(id)
          continue
        }
        const session = sessions.get(id)
        if (!session) continue
        if (event.type === 'session.compaction.ended') {
          tracker.reset(id)
          session.total = session.previousSize = 0
          await ctx.storage.remove(sizeKey(id, session.model)).catch(warn)
          session.tools.reset()
          session.invalidate()
          continue
        }
        const { tokens, assistantMessageID, cost } = event.data
        if (!tokens) continue
        const usage = {
          input: tokens.input,
          output: tokens.output + tokens.reasoning,
          read: tokens.cache.read,
          write: tokens.cache.write,
        }
        const m = session.observe(usage, Date.now())
        const rates = ratesFor(cfg, costs, session.model, m.totalInput)
        const costUSD =
          cost && cost > 0 && !cfg.rates[session.model] && !cfg.rates[session.model.split('#')[0]]
            ? cost
            : price(usage, rates)
        log(id, session, {
          kind: 'usage',
          usage,
          requestID: digest(assistantMessageID),
          costUSD,
          retention: m.retention,
          regression: m.regression,
        })
      }
    }
    void watch().catch(() => {
      if (!controller.signal.aborted) warn()
    })

    await ctx.session.hook('context', async (event) => {
      if (!registered) return
      const id = event.sessionID
      const model = modelName(event.model)
      let previous = sessions.get(id)
      // A child can request context before session.created reaches the event stream.
      if (!previous && event.agent === 'general' && model === cfg.worker) {
        const child = await ctx.session.get({ sessionID: id }).catch(() => undefined)
        const owner = child?.parentID && sessions.get(child.parentID)
        if (owner && owner.role === 'root' && (owner.pending || owner.busy || owner.child === id))
          previous = track(id, model, 'worker')
      }
      const viaPicker = virtualSessions.has(id) && event.agent !== 'general'
      const root = viaPicker
        ? true
        : attached
          ? event.agent === 'build' &&
            model === cfg.root &&
            (previous?.role === 'root' ||
              event.messages.some(
                (m) => m.role === 'user' && JSON.stringify(m.content).includes(cfg.buildMarker!),
              ))
          : event.agent === agentName
      if (!root && previous?.role !== 'worker') {
        if (sessions.has(id)) drop(id)
        return
      }
      const session = track(id, model, root ? 'root' : 'worker')
      if (root) {
        session.dispatchedInStep = false
        const latestUser = event.messages.findLast((m) => m.role === 'user')
        if (latestUser && isCompletionNotice(latestUser.content)) session.busy = false
      }
      const last = event.messages.findLast((m) => {
        if (m.role !== 'user') return false
        // Native completion notices must not override a user's delegation opt-out.
        return !isCompletionNotice(m.content)
      })
      if (last && last.role === 'user') {
        const text =
          typeof last.content === 'string'
            ? last.content
            : last.content.map((p) => (p.type === 'text' ? p.text : '')).join('\n')
        const turn = last.id ?? digest(text)
        if (root) session.startTurn(turn, text)
      }
      event.tools = session.tools.assemble(event.tools)
      if (root) {
        await (catalog ??= refresh().catch(() => {
          catalog = undefined
          warn()
        }))
        const baseGuidance = adaptive ? subscriptionInstructions : instructions
        applyGuidance(
          event,
          hasT3Orchestration(event) ? baseGuidance + '\n\n' + t3Boundary : baseGuidance,
        )
        if (adaptive) guideDiscovery(event.tools)
        if (event.tools.subagent) {
          session.subagentHasBackground = hasBackgroundParam(event.tools.subagent.input)
          event.tools.subagent = {
            ...event.tools.subagent,
            description: adaptive ? subscriptionTool : toolDescription,
          }
        }
        if (!session.restored) {
          session.restored = true
          await restoreSize(id, session)
          const saved = await ctx.storage.get(workerKey(id)).catch(() => undefined)
          if (typeof saved === 'string') {
            const child = await ctx.session.get({ sessionID: saved }).catch(() => undefined)
            if (
              child?.parentID === id &&
              child.agent === 'general' &&
              child.model &&
              modelName(child.model) === cfg.worker
            ) {
              session.child = saved
              await restoreSize(saved, track(saved, cfg.worker, 'worker'))
            } else if (adaptive) {
              session.lostChild = true
              await ctx.storage.remove(workerKey(id)).catch(warn)
            }
          }
        }
      } else {
        applyGuidance(event, adaptive ? subscriptionWorker : workerInstructions)
      }
      try {
        const { change } = tracker.observe(id, {
          model,
          tools: event.tools,
          system: event.system,
          messages: event.messages,
        })
        if (change !== 'append' && change !== 'identical') session.invalidate()
        log(id, session, { kind: 'prefix', change })
      } catch {
        session.invalidate()
        warn()
      }
    })

    await ctx.tool.hook('execute.before', (event) => {
      if (!registered || event.tool !== 'subagent') return
      if (sessions.get(event.sessionID)?.role === 'worker') throw denied('nested sidekick agent')
      const root = sessions.get(event.sessionID)
      const viaPicker = virtualSessions.has(event.sessionID) && event.agent !== 'general'
      if (
        !viaPicker &&
        (attached ? event.agent !== 'build' || root?.role !== 'root' : event.agent !== agentName)
      )
        return
      if (!root || root.role !== 'root') throw denied('missing root')
      if (root.pending)
        throw new Error('A sidekick agent call is in flight. Wait for its result before steering it.')
      if (root.dispatchedInStep)
        throw new Error(
          'Only one sidekick agent call per assistant turn. Wait for its result or steer it on a later turn.',
        )
      if (!adaptive && root.attempted) throw denied('one sidekick agent call per turn')
      if (adaptive && root.lostChild) {
        root.lostChild = false
        throw new Error(
          'The sidekick agent session was lost. Check the worktree before starting a new session or continuing directly.',
        )
      }
      root.attempted = true
      const input = event.input as Record<string, unknown>
      if (
        input?.agent !== 'general' ||
        typeof input.prompt !== 'string' ||
        !input.prompt.trim() ||
        typeof input.description !== 'string'
      )
        throw denied('invalid brief')
      const brief = digest(input.prompt.trim())
      if (adaptive && root.lastBrief === brief)
        throw new Error('Duplicate brief. Use new evidence or a different approach.')
      // OpenCode >= 2.5 removed the `background` param; subagent calls always run in the background.
      const supportsBackground = root.subagentHasBackground === true
      const background = supportsBackground ? adaptive && input.background === true : true
      const worker = root.child ? sessions.get(root.child) : undefined
      const decision = route(cfg, costs, root, worker, Date.now())
      const { allow, reason, stayUSD, delegateUSD } = decision
      log(event.sessionID, root, {
        kind: 'decision',
        allow,
        reason,
        stayUSD,
        delegateUSD,
        ...(adaptive
          ? { dispatch: background ? 'background' : 'foreground', resume: !!root.child }
          : {}),
      })
      if (!allow) throw denied(reason)
      root.lastBrief = brief
      root.dispatchedInStep = true
      root.pending = event.id
      // Never accept a model-supplied sessionID or alternative provider.
      event.input = {
        agent: 'general',
        description: input.description,
        ...(supportsBackground ? { background } : {}),
        prompt: input.prompt,
        ...(root.child ? { sessionID: root.child } : { model: cfg.worker }),
      }
    })
    await ctx.tool.hook('execute.after', async (event) => {
      if (!registered || event.tool !== 'subagent') return
      const root = sessions.get(event.sessionID)
      if (root?.pending !== event.id) return
      if (event.status === 'error') {
        root.pending = undefined
        root.dispatchedInStep = false
        // A failed attempt to steer a live worker must not silently fork a second one.
        if (adaptive) return
        if (root.child) {
          drop(root.child)
          root.child = undefined
          root.busy = false
          await ctx.storage.remove(workerKey(event.sessionID)).catch(warn)
        }
        return
      }
      const id = event.result.metadata?.sessionID
      const asyncLaunch =
        root.subagentHasBackground === false ||
        event.result.metadata?.status === 'running' ||
        event.result.metadata?.state === 'running'
      root.pending = undefined
      if (
        typeof id === 'string' &&
        id.startsWith('ses') &&
        id !== event.sessionID &&
        (!root.child || root.child === id)
      ) {
        root.child = id
        if (asyncLaunch) root.busy = true
        track(id, cfg.worker, 'worker')
        await ctx.storage.set(workerKey(event.sessionID), id).catch(warn)
      }
    })
    return async () => {
      controller.abort()
      await Promise.allSettled([...writes])
    }
  },
})
