import test from 'node:test'
import assert from 'node:assert/strict'
import {
  applyGuidance,
  guideDiscovery,
  hasT3Orchestration,
  exploration,
  subscriptionInstructions,
  subscriptionTool,
  subscriptionWorker,
  t3Boundary,
} from '../src/guidance.ts'
import { config } from '../src/config.ts'
import { classifyPrompt } from '../src/policy.ts'

test('Claude instructions are synchronized after provider capture without changing the user or role', () => {
  const request = {
    model: { providerID: 'claude-agent' },
    system: [{ type: 'text' as const, text: 'original' }],
    options: { claudeCodeAgent: 'build', claudeCodeInstructions: 'existing project rules' },
    messages: [{ role: 'user', content: 'Implement this feature' }],
  }
  applyGuidance(request, subscriptionInstructions)
  applyGuidance(request, subscriptionInstructions)
  assert.equal(
    request.options.claudeCodeInstructions,
    'existing project rules\n\n' + subscriptionInstructions,
  )
  assert.equal(request.options.claudeCodeAgent, 'build')
  assert.equal(request.system.length, 2)
  assert.deepEqual(request.messages, [{ role: 'user', content: 'Implement this feature' }])
})
test('early hooks and other providers rely on the standard system path', () => {
  for (const providerID of ['claude-agent', 'test']) {
    const request = {
      model: { providerID },
      system: [] as { type: 'text'; text: string }[],
      options: {},
    }
    applyGuidance(request, subscriptionWorker)
    assert.deepEqual(request.options, {})
    assert.equal(request.system[0].text, subscriptionWorker)
  }
})
test('T3 orchestration boundary is detected in either system or Claude instructions and omitted standalone', () => {
  const standalone = {
    model: { providerID: 'claude-agent' },
    system: [{ type: 'text' as const, text: 'plain instructions' }],
    options: { claudeCodeInstructions: 'plain project rules' },
  }
  assert.equal(hasT3Orchestration(standalone), false)

  const inClaude = {
    model: { providerID: 'claude-agent' },
    system: [{ type: 'text' as const, text: 'plain instructions' }],
    options: { claudeCodeInstructions: '<context>\n## T3 Code orchestration\n</context>' },
  }
  assert.equal(hasT3Orchestration(inClaude), true)
  const text = subscriptionInstructions + '\n\n' + t3Boundary
  applyGuidance(inClaude, text)
  applyGuidance(inClaude, text)
  assert.equal(
    inClaude.options.claudeCodeInstructions,
    '<context>\n## T3 Code orchestration\n</context>\n\n' + text,
  )

  const inSystem = {
    model: { providerID: 'test' },
    system: [{ type: 'text' as const, text: '## T3 Code orchestration\nrules' }],
    options: {},
  }
  assert.equal(hasT3Orchestration(inSystem), true)
})
test('stable discovery hints preserve tool schemas, native permissions and independent sessions', () => {
  const base = { description: 'Read the file', input: { type: 'object' } }
  const tools = { read: base, subagent: { description: subscriptionTool }, write: base }
  guideDiscovery(tools)
  const snapshot = JSON.stringify(tools)
  guideDiscovery(tools)
  assert.equal(JSON.stringify(tools), snapshot)
  assert.ok(tools.read.description.includes(exploration))
  assert.equal(tools.read.input, base.input)
  assert.equal(tools.write, base)
  assert.equal(base.description, 'Read the file')
  const noDelegate = { read: base }
  guideDiscovery(noDelegate)
  assert.equal(noDelegate.read, base)
})
test('guidance and opt-outs work with any configured sidekick model', () => {
  for (const s of [subscriptionInstructions, subscriptionTool, subscriptionWorker, t3Boundary]) {
    assert.match(s, /sidekick agent/)
    assert.doesNotMatch(s, /\b(opus|fable|worker|partner)\b/i)
  }
  assert.match(subscriptionInstructions, /test suites/)
  assert.match(subscriptionInstructions, /linters/)
  assert.match(subscriptionInstructions, /verbatim narrow excerpts/)
  assert.match(subscriptionInstructions, /structured receipt/)
  assert.match(subscriptionWorker, /parallel tool calls/)
  assert.match(subscriptionWorker, /pre-delivery self-check/)
  assert.match(subscriptionWorker, /verbatim narrow excerpts/)
  assert.match(t3Boundary, /delegate_task/)
  assert.equal(config({ sidekick: 'provider/alternative' }).worker, 'provider/alternative')
  assert.throws(() => config({ worker: 'a/a', sidekick: 'b/b' }))
  for (const text of [
    'No sidekick agent',
    'Implement this without any sidekick',
    'Do not use a sidekick agent',
  ])
    assert.equal(classifyPrompt(text).kind, 'opt-out')
})
