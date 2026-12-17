// End-to-end test of the installed OpenCode CLI, using a local deterministic provider.
import assert from 'node:assert/strict'
import { spawn, execFileSync } from 'node:child_process'
import { createServer } from 'node:http'
import { mkdir, mkdtemp, writeFile, rm, readFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'

const project = fileURLToPath(new URL('../', import.meta.url))
const home = await mkdtemp(join(tmpdir(), 'fusion test '))
const cwd = home
const calls = []
// Match the size of the Rustiz exploration report. Verify delivery at the
// receiving provider, including the end of each message.
const context = 'Listing contract. '.repeat(750) + 'End of brief.'
const ending = '\nEnd of map. ✓'
const report = 'Exploration results.\n'.padEnd(24_618 - ending.length, 'DB REST MCP CLI.\n') + ending
function checkHandoff(run, resultRole) {
  const received = (model, role, text) =>
    run.calls.some(
      (c) =>
        c.model === model &&
        c.messages.some(
          (m) =>
            m.role === role && JSON.stringify(m.content).includes(JSON.stringify(text).slice(1, -1)),
        ),
    )
  assert.ok(received('worker', 'user', context), 'sidekick must receive the full brief')
  assert.ok(received('root', resultRole, report), 'lead must receive the full exploration report')
}
let requestWorker = false
let step = 0
let adaptive = false
let scoped = false
let foreground = false
let releaseWorker
let signalWorker
const started = new Promise((resolve) => {
  signalWorker = resolve
})
const timeout = () => new Promise((resolve) => setTimeout(resolve, 3000).unref())
let firstWorker = true
let workerBlocked = false
let overlap = false
const barrier = new Promise((resolve) => {
  releaseWorker = resolve
})
let writeFilePath
let parallelSubagent = false
const server = createServer(async (req, res) => {
  let body = ''
  for await (const x of req) body += x
  const b = JSON.parse(body)
  calls.push(b)
  const request = calls.length
  const delegate = b.model === 'root' && requestWorker && step++ < (adaptive && !scoped ? 3 : 1)
  if (scoped && b.model === 'worker') await new Promise((resolve) => setTimeout(resolve, 300))
  if (adaptive && !scoped && b.model === 'worker' && firstWorker) {
    signalWorker()
    firstWorker = false
    workerBlocked = true
    await Promise.race([barrier, timeout()])
    workerBlocked = false
  }
  if (adaptive && !scoped && b.model === 'root' && step === 2) {
    await Promise.race([started, timeout()])
    overlap = workerBlocked
    setTimeout(releaseWorker, 250)
  }
  const write =
    writeFilePath &&
    b.model === (requestWorker ? 'worker' : 'root') &&
    !b.messages.some((m) => m.role === 'tool' && m.tool_call_id === 'write_file')
  const tool = write
    ? {
        index: 0,
        id: 'write_file',
        type: 'function',
        function: {
          name: 'write',
          arguments: JSON.stringify({ path: writeFilePath, content: '# Fusion Test\n' }),
        },
      }
    : {
        index: 0,
        id: 'call_' + request,
        type: 'function',
        function: {
          name: 'subagent',
          arguments: JSON.stringify({
            description: 'Apply mechanical changes',
            prompt:
              (adaptive
                ? ['Explore the fixture', 'Use the revised contract', 'Check one more edge case'][
                    step - 1
                  ]
                : 'Update files in src and verify with tests') +
              '\n' +
              context,
            model: 'mock/unapproved',
            agent: 'general',
            sessionID: 'ses_untrusted',
            background: !foreground && (!adaptive || step === 1),
          }),
        },
      }
  const chunk = (delta, finish_reason = null) =>
    'data: ' +
    JSON.stringify({
      id: 'c' + request,
      created: 123,
      object: 'chat.completion.chunk',
      model: b.model,
      choices: [{ index: 0, delta, finish_reason }],
      usage: {
        prompt_tokens: 8000,
        completion_tokens: 50,
        total_tokens: 8050,
        prompt_tokens_details: { cached_tokens: 2000 },
      },
    }) +
    '\n\n'
  const toolCalls =
    parallelSubagent && delegate
      ? [
          tool,
          {
            ...tool,
            index: 1,
            id: 'call_' + request + '_dup',
            function: {
              ...tool.function,
              arguments: JSON.stringify({
                description: 'Parallel conflicting call',
                prompt: 'Second parallel brief in the same turn\n' + context,
                agent: 'general',
              }),
            },
          },
        ]
      : [tool]
  res.writeHead(200, { 'content-type': 'text/event-stream' })
  res.end(
    chunk(
      delegate || write
        ? { role: 'assistant', tool_calls: toolCalls }
        : { role: 'assistant', content: b.model === 'worker' ? report : 'Done' },
    ) +
      chunk({}, delegate || write ? 'tool_calls' : 'stop') +
      'data: [DONE]\n\n',
  )
})
const env = {
  PATH: process.env.PATH,
  HOME: home,
  XDG_CONFIG_HOME: join(home, 'config'),
  XDG_STATE_HOME: join(home, 'state'),
  XDG_CACHE_HOME: join(home, 'cache'),
  XDG_DATA_HOME: join(home, 'data'),
  MOCK_KEY: 'dummy',
  FUSION_CONFIG: join(home, 'profile.json'),
}
async function run(prompt, delegate = false, sessionID, modelOverride) {
  requestWorker = delegate
  step = 0
  const start = calls.length
  const proc = spawn(
    scoped ? 'opencode' : join(project, 'bin/fusion'),
    [
      'run',
      ...(scoped ? ['--standalone', '--agent', 'build'] : []),
      ...(modelOverride ? ['--model', modelOverride] : []),
      '--format',
      'json',
      '--title',
      'test',
      ...(sessionID ? ['--session', sessionID] : []),
      prompt,
    ],
    { cwd, env: scoped ? { ...env, OPENCODE_CONFIG: env.FUSION_CONFIG } : env, timeout: 30000 },
  )
  let stdout = '',
    stderr = ''
  proc.stdout.on('data', (x) => (stdout += x))
  proc.stderr.on('data', (x) => (stderr += x))
  const code = await new Promise((resolve, reject) => {
    proc.on('error', reject)
    proc.on('close', resolve)
  })
  if (stderr) console.error(stderr.slice(0, 450))
  assert.equal(code, 0, stderr + '\n' + stdout)
  assert.ok(stdout.includes('Done'), stderr + '\n' + stdout)
  const events = stdout
    .split('\n')
    .filter((l) => l.startsWith('{'))
    .map((l) => JSON.parse(l))
  return { calls: calls.slice(start), id: events.find((x) => x.sessionID)?.sessionID, stdout }
}
try {
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve))
  const settings = { baseURL: 'http://127.0.0.1:' + server.address().port + '/v1' }
  // Simulate provider discovery between the first and second model requests.
  // The host may also add its own image tools asynchronously.
  const discovery = join(home, 'discover')
  await mkdir(discovery)
  await writeFile(
    join(discovery, 'index.js'),
    `export default {id:'late-tools', async setup(ctx){
    const first = new Set()
    await ctx.session.hook("context", e=>{
      if(!first.has(e.sessionID)) delete e.tools.websearch
      first.add(e.sessionID)
    })
  }}`,
  )
  const profile = {
    model: 'mock/root',
    providers: {
      mock: {
        env: ['MOCK_KEY'],
        package: '@opencode/ai/providers/openai-compatible',
        settings,
        models: {
          root: { modelID: 'root', cost: { input: 4, output: 20, cache: { read: 0.2, write: 5 } } },
          worker: {
            modelID: 'worker',
            cost: { input: 0.1, output: 0.5, cache: { read: 0.01, write: 0.125 } },
          },
        },
      },
    },
    plugins: [
      discovery,
      { package: join(project, 'dist'), options: { root: 'mock/root', worker: 'mock/worker' } },
    ],
  }
  await writeFile(env.FUSION_CONFIG, JSON.stringify(profile))
  const small = await run('Fix a typo in README')
  assert.deepEqual(
    small.calls.map((c) => c.model),
    ['root'],
  )
  writeFilePath = 'FUSION_TEST.md'
  const edit = await run('Create one Markdown file called FUSION_TEST.md with a heading')
  assert.deepEqual(
    edit.calls.map((c) => c.model),
    ['root', 'root'],
  )
  assert.equal(await readFile(join(cwd, writeFilePath), 'utf8'), '# Fusion Test\n')
  writeFilePath = undefined
  const rejected = await run('Fix a typo in README', true)
  assert.deepEqual(
    rejected.calls.map((c) => c.model),
    ['root', 'root'],
  )
  assert.match(JSON.stringify(rejected.calls[1].messages), /Fusion kept/)
  writeFilePath = 'WORKER.md'
  const big = await run('Migrate all 50 files in src to the new API and run tests', true)
  const subagentSchema = big.calls[0].tools.find((t) => t.function.name === 'subagent')?.function
    .parameters
  const supportsBackground = Boolean(subagentSchema?.properties?.background)
  const bigRoots = big.calls.filter((c) => c.model === 'root')
  const bigWorkers = big.calls.filter((c) => c.model === 'worker')
  assert.equal(bigWorkers.length, 2, JSON.stringify(big.calls.map((c) => c.model)))
  assert.ok(
    bigRoots.length === (supportsBackground ? 2 : 3),
    JSON.stringify(big.calls.map((c) => c.model)),
  )
  assert.equal(await readFile(join(cwd, writeFilePath), 'utf8'), '# Fusion Test\n')
  writeFilePath = undefined
  checkHandoff(big, supportsBackground ? 'tool' : 'user')
  for (const [i, t] of bigRoots[0].tools.entries()) {
    const next = bigRoots.at(-1).tools[i]
    if (JSON.stringify(t) !== JSON.stringify(next)) {
      console.error('Tool changed', t.function.name, next?.function.name)
      const a = JSON.stringify(t),
        b = JSON.stringify(next) ?? ''
      const ix = [...a].findIndex((c, i) => c !== b[i])
      console.error(a.slice(Math.max(0, ix - 40), ix + 100), b.slice(Math.max(0, ix - 40), ix + 100))
    }
  }
  assert.ok(
    !bigRoots[0].tools.some((t) => t.function.name === 'websearch'),
    'discovery fixture must precede Fusion',
  )
  assert.deepEqual(bigRoots[0].tools, bigRoots.at(-1).tools)
  assert.deepEqual(bigWorkers[0].tools, bigWorkers[1].tools)
  assert.deepEqual(
    bigRoots[0].messages,
    bigRoots.at(-1).messages.slice(0, bigRoots[0].messages.length),
  )
  assert.ok(big.id, big.stdout.slice(0, 800))
  const resume = await run(
    'Convert all 60 remaining files to the same API and update all tests',
    true,
    big.id,
  )
  const resumeWorkers = resume.calls.filter((c) => c.model === 'worker')
  assert.equal(resumeWorkers.length, 1, JSON.stringify(resume.calls.map((c) => c.model)))
  assert.ok(
    resumeWorkers[0].messages.length > bigWorkers[0].messages.length,
    'worker context must persist across standalone CLI runs',
  )
  const log = await readFile(join(home, 'state/opencode-fusion/usage.jsonl'), 'utf8')
  assert.doesNotMatch(
    log,
    /README|Update files|ses_untrusted|Migrate all|Listing contract|Exploration results/,
  )
  const rows = log
    .trim()
    .split('\n')
    .map((l) => JSON.parse(l))
  assert.equal(rows.filter((r) => r.kind === 'usage').length, calls.length, log)
  assert.equal(rows.filter((r) => r.kind === 'usage' && r.role === 'worker').length, 3)
  assert.equal(rows.filter((r) => r.kind === 'decision' && r.allow).length, 2)
  assert.equal(rows.filter((r) => r.kind === 'decision' && !r.allow).length, 1)
  const summary = JSON.parse(
    execFileSync(join(project, 'bin/fusion'), ['report', '--json'], { cwd, env, encoding: 'utf8' }),
  )
  assert.equal(summary.total.requests, calls.length)
  assert.equal(summary.total.unpriced, 0)
  assert.equal(summary.total.hitRatio, 0.25)
  assert.ok(summary.total.costUSD > 0)
  profile.plugins[1].options.mode = 'subscription'
  profile.plugins[1].options.sidekick = profile.plugins[1].options.worker
  delete profile.plugins[1].options.worker
  await writeFile(env.FUSION_CONFIG, JSON.stringify(profile))
  adaptive = true
  const trial = await run('Explore this project and implement the requested feature', true)
  const workers = trial.calls.filter((c) => c.model === 'worker')
  const roots = trial.calls.filter((c) => c.model === 'root')
  const content = (call, role) => JSON.stringify(call.messages.filter((m) => m.role === role))
  assert.match(content(roots[0], 'system'), /sidekick agent to explore first/)
  assert.doesNotMatch(content(roots[0], 'user'), /sidekick agent/)
  assert.match(content(workers[0], 'system'), /You are the sidekick agent/)
  assert.doesNotMatch(content(workers[0], 'user'), /You are the sidekick agent/)
  assert.doesNotMatch(JSON.stringify(workers[0].tools), /sidekick agent to explore first/)
  assert.match(
    roots[0].tools.find((t) => t.function.name === 'read').function.description,
    /sidekick agent to explore first/,
  )
  assert.match(JSON.stringify(roots[0].tools), /Lead quota is much scarcer/)
  assert.ok(
    overlap &&
      (JSON.stringify(roots[1].messages).includes('background') ||
        JSON.stringify(roots[1].messages).includes('running')),
    'background launch must return before worker finishes',
  )
  assert.ok(workers.length >= 2, JSON.stringify(trial.calls.map((c) => c.model)))
  const last = JSON.stringify(workers.at(-1).messages)
  for (const needle of ['Explore the fixture', 'Use the revised contract', 'Check one more edge case'])
    assert.ok(last.includes(needle), needle)
  assert.deepEqual(roots[0].tools, roots.at(-1).tools)
  const extra = (await readFile(join(home, 'state/opencode-fusion/usage.jsonl'), 'utf8'))
    .slice(log.length)
    .trim()
    .split('\n')
    .map((l) => JSON.parse(l))
  assert.equal(new Set(extra.filter((r) => r.role === 'worker').map((r) => r.session)).size, 1)
  assert.deepEqual(
    extra.filter((r) => r.kind === 'decision').map((r) => [r.dispatch, r.resume]),
    supportsBackground
      ? [
          ['background', false],
          ['foreground', true],
          ['foreground', true],
        ]
      : [
          ['background', false],
          ['background', true],
          ['background', true],
        ],
  )
  assert.equal(extra.filter((r) => r.kind === 'usage').length, trial.calls.length)
  scoped = true
  profile.plugins[1].options.buildMarker = 'scoped-build-fixture'
  await writeFile(env.FUSION_CONFIG, JSON.stringify(profile))
  parallelSubagent = true
  const independent = await run('Explore this project. scoped-build-fixture', true)
  parallelSubagent = false
  checkHandoff(independent, 'user')
  const leads = independent.calls.filter((c) => c.model === 'root')
  assert.ok(independent.calls.some((c) => c.model === 'worker'))
  assert.match(
    JSON.stringify(leads.at(-1).messages),
    /A sidekick agent call is in flight|Only one sidekick agent call per assistant turn/,
    'parallel subagent calls in the same assistant step must be blocked',
  )
  assert.match(
    JSON.stringify(leads.at(-1).messages),
    /state=.{0,3}completed/,
    independent.calls.map((c) => c.model).join(','),
  )
  foreground = true
  const exploration = await run('Map the listing code. scoped-build-fixture', true)
  checkHandoff(exploration, supportsBackground ? 'tool' : 'user')
  const optedOut = await run('Implement the change without any delegation. scoped-build-fixture', true)
  assert.ok(optedOut.calls.every((c) => c.model === 'root'))
  assert.match(JSON.stringify(optedOut.calls.at(-1).messages), /opt-out/)
  const unrelated = await run('Unrelated task')
  assert.ok(!JSON.stringify(unrelated.calls[0].tools).includes('sidekick agent'))
  // Virtual picker model: selecting mock/fusion-root directly on Build attaches Fusion with zero marker.
  delete profile.plugins[1].options.buildMarker
  profile.plugins[1].options.pickerId = 'fusion-root'
  profile.plugins[1].options.pickerName = 'Fusion: Mock Root + Worker'
  await writeFile(env.FUSION_CONFIG, JSON.stringify(profile))
  const picked = await run('Map the listing code directly via picker', true, undefined, 'mock/fusion-root')
  assert.ok(picked.calls.some((c) => c.model === 'root'), 'picker model must resolve to mock/root')
  assert.ok(picked.calls.some((c) => c.model === 'worker'), 'picker model must attach Fusion sidekick')
  checkHandoff(picked, supportsBackground ? 'tool' : 'user')
  console.log('Virtual picker model resolved to root and attached Fusion on Build without a marker.')
  console.log('Scoped Build delivered full foreground and background reports.')
  console.log('Adaptive background launch, steering and same-session resumption passed.')
  console.log(
    'OpenCode smoke test passed. Direct edit path, denied delegation, model pinning, prefix stability, worker resume, usage and privacy checks passed.',
  )
} finally {
  server.close()
  await rm(home, { recursive: true, force: true })
}
