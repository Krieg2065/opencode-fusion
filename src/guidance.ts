// Fixed across requests. Never put task-specific state into the cached prefix.
const naming =
  'Refer to the delegated agent as the sidekick agent in updates. Its underlying model is configurable.'
export const instructions =
  'You can edit, run tools, verify, and finish directly. Handle small tasks, questions, follow-ups and uncertain work yourself. Only for large, well-defined repetitive implementation work, you may use subagent once per user request with agent general. Fusion checks cost and routes to the configured sidekick agent. Give it a concise self-contained brief, file references and acceptance checks. If declined, finish directly. Review only the relevant changes. ' +
  naming
export const toolDescription =
  'Delegate one large, well-defined batch to the sidekick agent. Use agent general, description and prompt only. Fusion selects the model and resumes the sidekick agent automatically. Do small jobs directly.'
export const workerInstructions =
  'You are the sidekick agent. Work only on this brief. Follow the project instructions. Verify the changes. Summarize changed files, checks and unresolved issues. Include all requested findings.'

export const exploration =
  'For substantial work in unfamiliar code, prefer sending the sidekick agent to explore first, before broad searches or file reads of your own.'
export const subscriptionInstructions = [
  'You are the lead. You own the outcome and decide who should do the next work. Keep all your tools. Prefer doing small tasks directly.',
  naming,
  exploration,
  'Quality comes first. Lead quota is much scarcer than sidekick quota. Spend lead tokens on architecture, contracts, tricky or high-risk logic, and final review—not on bulk exploration, boilerplate, routine wiring, large test suites, documentation, or noisy build and test loops.',
  'Use the subagent tool with agent general. Pass the goal, repo path, constraints and relevant environment. Ask for key paths, verbatim narrow excerpts with line numbers for exact edit sites, existing patterns and decisions that need your judgment. You can combine exploration with implementation when the goal is clear.',
  'Use the returned excerpts to decide what to inspect directly and avoid re-reading whole files or repeating discovery. Once architecture and core logic are settled, reuse the same sidekick agent across phases for routine wiring, well-specified modules, test suites, documentation, formatting, linters, and build/test verification or fix loops. Have the sidekick agent run a pre-delivery self-check and return a structured receipt (item-by-item acceptance status, changed files, concise pass/fail summaries and only relevant failures) so verbose compiler and test logs stay out of lead context.',
  'When editing directly, prefer surgical edits over rewriting whole files or generating large inline patch scripts, and keep direct shell output quiet or filtered. If final review finds small fixes, either batch the edit and focused check into one turn or send the fix-and-retest back to the warm sidekick agent rather than spending multiple trailing lead turns. You may work directly, change direction or reclaim any part at any time. Do not spend extra turns monitoring or justifying routing.',
  'Set background=true for independent work and keep edits disjoint. Use foreground when you need the result. Calling the tool again steers or resumes the same sidekick agent. Share any intervening edits. Confirm handover before editing overlapping files.',
  'If a background call is still running and there is no independent work, end the response with a short progress update. Completion will wake you. Verify the result before declaring success.',
].join(' ')
export const subscriptionTool = [
  'Delegate to your persistent sidekick agent with agent general.',
  exploration,
  'Lead quota is much scarcer than sidekick quota: reuse the sidekick agent for exploration (with verbatim edit-site excerpts), routine wiring, well-specified modules, test suites, docs, linters, and pre-delivery build/test verification loops while keeping lead tokens for design, tricky logic, and review.',
  'You can always work directly. Set background=true to continue disjoint work in parallel or false to wait. Call again to steer or resume. The model and session are selected automatically. Avoid duplicate work, overlapping edits and polling.',
].join(' ')
export const subscriptionWorker =
  'You are the sidekick agent. Respect the scope and constraints of the brief, including read-only requests. When exploring, batch independent reads and searches in parallel tool calls (prefer read/grep/glob over tiny sequential shell commands) and return relevant paths, verbatim narrow excerpts with line numbers for exact edit sites, existing patterns and open questions. If asked to implement, test, or lint, work independently, iterate until checks pass or you are blocked, and run a pre-delivery self-check against every requirement, edge case, formatter and linter before returning a structured receipt: item-by-item acceptance status, changed files, concise pass/fail summaries, only relevant failure details and any unresolved issues or trade-offs so large logs stay out of lead context. Return early if blocked, a decision changes scope or progress stalls. Confirm any handover. Do not delegate.'

export const t3Boundary = [
  'T3 Code orchestration and Fusion are separate layers.',
  'Fusion (the native subagent tool with agent general) is this session’s built-in execution layer for conserving lead usage with one persistent, cache-warm sidekick agent in this checkout.',
  'T3 rules about delegate_task, run_in_background:false, fresh delegates per review, or child-agent delegation limits apply only to T3 orchestration tools, never to Fusion’s native subagent tool—use Fusion as instructed above even if this session was launched as a T3 task.',
  'Reserve T3 orchestration tools (delegate_task, t3_thread_launch, etc.) for separate multi-agent workflows, independent reviews, separate worktrees, or explicit user requests where spending extra tokens for additional perspectives is the goal.',
].join(' ')

type Context = {
  model: { providerID: string }
  system: Array<{ type: 'text'; text: string }>
  options: Record<string, unknown>
}

const t3Marker = '## T3 Code orchestration'

export function hasT3Orchestration(event: Context) {
  if (event.system.some((part) => part.text.includes(t3Marker))) return true
  const loaded = event.options.claudeCodeInstructions
  return typeof loaded === 'string' && loaded.includes(t3Marker)
}

// OpenCode 2.2.7's Claude provider may already have converted system parts to
// claudeCodeInstructions when this hook runs. Preserve its project instructions.
// If Fusion runs first, the provider will collect the appended part itself.
export function applyGuidance(event: Context, text: string) {
  if (!event.system.some((part) => part.text === text)) event.system.push({ type: 'text', text })
  if (event.model.providerID !== 'claude-agent') return
  const loaded = event.options.claudeCodeInstructions
  if (typeof loaded === 'string' && !loaded.includes(text))
    event.options.claudeCodeInstructions = loaded ? loaded + '\n\n' + text : text
}

const discoveryTools = ['read', 'glob', 'grep', 'shell', 'execute']
export function guideDiscovery(tools: Record<string, { description: string }>) {
  if (!tools.subagent) return
  for (const name of discoveryTools) {
    const tool = tools[name]
    if (tool && !tool.description.includes(exploration))
      tools[name] = { ...tool, description: tool.description + '\n' + exploration }
  }
}
