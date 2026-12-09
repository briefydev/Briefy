// The event streams a real turn produces, in the order the daemon emits them. Not a picture of a conversation
// and not a hand-built view model — the same events that travel the bus when a developer types one line and a
// task runs to completion. This is what E44 and E63 could never see: both compare renderers to the drawn spec,
// so the spec's own screens can be byte-perfect while the live conversation prints a row twice (1.4a).
import { stampedSchema, type Stamped } from '../../core/events.js';

const SECOND = 1000;
const BACK_MS = 7_200_000;
/** Two hours before the run, never a fixed date: the strip counts from an event to the wall clock, and from a fixed
 *  2025 moment that count passed 10,000 h on 2026-10-14 (23:30 IST) — one digit more, and the row lost its last word on
 *  every tree. Two hours back reads `1h59m` or `2h00m`, the same width any day. */
const AT = Date.now() - BACK_MS;

/** Stamp a bare event the way the bus does, and parse it with the daemon's own schema. Parsing rather than
 *  casting is the point: a fixture that only typechecks can drift from the events the daemon really emits, and
 *  then the snapshot gates a conversation nobody will ever have. A wrong field throws here, at import. */
const stamped = (events: readonly Record<string, unknown>[]): readonly Stamped[] =>
  events.map((e, i) => stampedSchema.parse({ ...e, seq: i + 1, at: AT + i * SECOND, repo: 'demo' }));

/** One line, delegated, run and finished: the shape the owner sees most and the one that reads wrong today. */
const ONE_TASK: readonly Stamped[] = stamped([
  { type: 'turn.started', turnId: 't1', kind: 'task', input: 'add a health endpoint' },
  { type: 'task.created', taskId: '1', brief: 'add a health endpoint', compiled: { task: 'add a health endpoint', constraints: ['keep the existing routes untouched'], doneWhen: ['GET /health returns 200'], mode: 'run' } },
  // The ack `local()` really emits, from `ackOf`. It carries the constraints and the done-when as prose while
  // the client renders the same intent as chips from `task.created` — which is the doubled row (1.5).
  { type: 'turn.delta', turnId: 't1', text: '→ run #1 · constraints: keep the existing routes untouched · done when: GET /health returns 200' },
  { type: 'turn.done', turnId: 't1', usage: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 }, ttftMs: null, totalMs: 40 },
  { type: 'task.started', taskId: '1', workerId: 'raw-openai-1', adapter: 'raw-openai', cwd: '/demo/task-1', rulesHash: 'r1', cardHash: 'c1', reason: 'declared first', light: false },
  { type: 'worker.tool', taskId: '1', workerId: 'raw-openai-1', name: 'read_file', input: 'src/server.ts', parent: null },
  { type: 'worker.tool', taskId: '1', workerId: 'raw-openai-1', name: 'write_file', input: 'src/health.ts', parent: null },
  { type: 'task.verified', taskId: '1', passed: true, checks: [{ name: 'branch has a commit', ok: true, evidence: '1 commit', rule: '' }] },
  { type: 'task.done', taskId: '1', summary: 'added GET /health', confidence: 0.9, workerId: 'raw-openai-1', kept: { facts: 1, decisions: 0 }, branch: 'briefy/task-1', firstDone: false, reviewOf: null },
]);

/** The same, but the work failed: the one coloured line, and nothing else pretending to be progress. */
const FAILED_TASK: readonly Stamped[] = stamped([
  { type: 'turn.started', turnId: 't1', kind: 'task', input: 'make the flaky test pass' },
  { type: 'task.created', taskId: '2', brief: 'make the flaky test pass', compiled: { task: 'make the flaky test pass', constraints: [], doneWhen: ['the suite is green'], mode: 'run' } },
  { type: 'turn.delta', turnId: 't1', text: '→ run #2 · done when: the suite is green' },
  { type: 'turn.done', turnId: 't1', usage: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 }, ttftMs: null, totalMs: 30 },
  { type: 'task.started', taskId: '2', workerId: 'codex-1', adapter: 'codex', cwd: '/demo/task-2', rulesHash: 'r1', cardHash: 'c1', reason: 'pinned for this repo', light: false },
  { type: 'task.failed', taskId: '2', message: 'verifier: declared checks failed' },
]);

/** A question answered from state: no task, no worker, one reply. The shape M16 16.0 made common. */
const A_QUESTION: readonly Stamped[] = stamped([
  { type: 'turn.started', turnId: 't1', kind: 'chat', input: 'what merged' },
  { type: 'turn.delta', turnId: 't1', text: '| # | state | what |\n|---|---|---|\n| #1 | merged | add a health endpoint |' },
  { type: 'turn.done', turnId: 't1', usage: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 }, ttftMs: null, totalMs: 12 },
]);

/** Caught mid-flight: a worker is running and in a tool. The strip under the composer draws from exactly this
 *  shape (2.1e), and no other stream shows it — the others snapshot after the work is over. */
const MID_TASK: readonly Stamped[] = stamped([
  { type: 'turn.started', turnId: 't1', kind: 'task', input: 'add a health endpoint' },
  { type: 'task.created', taskId: '3', brief: 'add a health endpoint', compiled: { task: 'add a health endpoint', constraints: [], doneWhen: ['GET /health returns 200'], mode: 'run' } },
  { type: 'turn.delta', turnId: 't1', text: '→ run #3' },
  { type: 'turn.done', turnId: 't1', usage: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 }, ttftMs: null, totalMs: 20 },
  { type: 'task.started', taskId: '3', workerId: 'raw-openai-1', adapter: 'raw-openai', cwd: '/demo/task-3', rulesHash: 'r1', cardHash: 'c1', reason: 'declared first', light: false },
  { type: 'worker.tool', taskId: '3', workerId: 'raw-openai-1', name: 'read_file', input: 'src/server.ts', parent: null },
]);

/** The screenshot's sequence (UITodo A5): a task finishes, its review is filed and priced, the reviewer's first
 *  model never starts and the task rotates, the verdict lands under the row that filed it, and the finished
 *  branch is held by its disposition. Every visible row is a flow-map form; not one is prose. */
const REVIEW_CHAIN: readonly Stamped[] = stamped([
  { type: 'turn.started', turnId: 't1', kind: 'task', input: 'rate limit the upload endpoint' },
  { type: 'task.created', taskId: '23', brief: 'rate limit the upload endpoint', compiled: { task: 'rate limit the upload endpoint', constraints: ['never widen an existing public type'], doneWhen: ['npm test → 0'], mode: 'implement' } },
  { type: 'turn.delta', turnId: 't1', text: '→ implement #23 · constraints: never widen an existing public type · done when: npm test → 0' },
  { type: 'turn.done', turnId: 't1', usage: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 }, ttftMs: null, totalMs: 40 },
  { type: 'task.started', taskId: '23', workerId: 'raw-openai-1', adapter: 'raw-openai', cwd: '/demo/task-23', rulesHash: 'r1', cardHash: 'c1', reason: 'declared first', light: false },
  { type: 'task.verified', taskId: '23', passed: true, checks: [{ name: 'npm test', ok: true, evidence: '18 passing', rule: '' }] },
  { type: 'task.done', taskId: '23', summary: 'wrapped the upload route in the limiter', confidence: 0.9, workerId: 'raw-openai-1', kept: { facts: 0, decisions: 1 }, branch: 'briefy/task-23', firstDone: false, reviewOf: null },
  { type: 'review.priced', taskId: '23', reviewTaskId: '26', ms: 120_000, costUsd: 0, tokens: 305_587 },
  { type: 'task.created', taskId: '26', brief: 'review #23', compiled: null },
  { type: 'task.alert', taskId: '26', kind: 'no-start', detail: "codex → raw-ollama · couldn't start", why: 'codex exec: exit 1 — sandbox refused' },
  { type: 'task.started', taskId: '26', workerId: 'raw-ollama-1', adapter: 'raw-ollama', cwd: '/demo/task-26', rulesHash: 'r1', cardHash: 'c1', reason: 'next in line', light: false },
  { type: 'task.reviewed', taskId: '23', reviewTaskId: '26', adapter: 'raw-ollama', blockers: 0, blocking: 0, fixTaskId: '', findings: [{ path: 'src/limit.ts', line: 22, severity: 'nit', claim: 'a' }, { path: 'src/limit.ts', line: 30, severity: 'nit', claim: 'b' }, { path: 'src/routes/upload.ts', line: 31, severity: 'nit', claim: 'c' }, { path: 'src/routes/upload.ts', line: 40, severity: 'nit', claim: 'd' }] },
  { type: 'task.done', taskId: '26', summary: 'no blockers', confidence: 0.9, workerId: 'raw-ollama-1', kept: { facts: 0, decisions: 0 }, branch: 'briefy/task-26', firstDone: false, reviewOf: '23' },
  { type: 'task.alert', taskId: '23', kind: 'no-take', detail: 'not taken — cannot tell which model wrote this or which reviewed it — it waits for you' },
]);

/** A front on a path that keeps its own thread (T67): the news answered with a bare command is Briefy's to show,
 *  marked as a command under the news; a typed turn says how much the thread holds; past its share of the
 *  window the thread restarts, and the conversation says so where the gauge drops. */
const THREAD_FRONT: readonly Stamped[] = stamped([
  { type: 'turn.started', turnId: 't2', kind: 'chat', input: 'what is left?' },
  { type: 'turn.delta', turnId: 't2', text: 'Nothing is running; #3 waits on `/merge 3`.' },
  { type: 'turn.done', turnId: 't2', usage: { input: 121_000, output: 14, cacheRead: 118_000, cacheWrite: 0 }, ttftMs: 800, totalMs: 1300, held: 121_014 },
  { type: 'front.selected', candidate: 'plan-b:model-b', reason: 'restarted to keep the thread short' },
  { type: 'front.restarted', candidate: 'plan-b:model-b', held: 121_014, carried: 6 },
  { type: 'turn.started', turnId: 't3', kind: 'event', input: 'event: review of #3: no must-fix — /report 3 has the details' },
  { type: 'turn.delta', turnId: 't3', text: '→ merge 3' },
  { type: 'turn.done', turnId: 't3', usage: { input: 2100, output: 7, cacheRead: 0, cacheWrite: 0 }, ttftMs: 900, totalMs: 1400 },
]);

export const STREAMS: Readonly<Record<string, readonly Stamped[]>> = { 'one-task': ONE_TASK, 'failed-task': FAILED_TASK, 'a-question': A_QUESTION, 'mid-task': MID_TASK, 'review-chain': REVIEW_CHAIN, 'thread-front': THREAD_FRONT };
