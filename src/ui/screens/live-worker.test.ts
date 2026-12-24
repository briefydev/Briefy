import { describe, expect, it } from 'vitest';
import { paths } from '../../core/paths.js';
import { REPORT_TOOL } from '../../workers/raw-tools.js';
import { answerOf } from '../../workers/filter.js';
import { stampedSchema, type Stamped } from '../../core/events.js';
import { planned } from '../../core/worker-plan.js';
import { emptyTree, reduceTree, type Tree } from '../tree.js';
import { emptyWatched, foldOf, liveStream, reduceWatched, SAID, withHistory } from './live-worker.js';
import { reportNote, reportSeen } from './worker-report.js';
import { cockpitFrom } from './cockpit-live.js';
import { paneOnWorker, workerStarted } from '../../evals/frame-fixture.js';
import { streamPane } from './stream-pane.js';
import { c } from '../paint/model.js';
import { tool } from './parts.js';
import { callRows } from './chat.js';
import { lastVerbOf, stepLine } from './live-fact.js';
import type { ToolRow } from './tool-rows.js';

const at = 1_700_000_000_000;
const TASK = '33';
const WORKER = 'w-33';
const WINDOW_1M = 1_000_000;
const CONTEXT = 250_000;

/** A task with one worker on it, as the reducer builds it from the bus. */
const started = (): Tree => {
  let t = emptyTree();
  t = reduceTree(t, { type: 'task.created', taskId: TASK, brief: 'build a palindrome number function', compiled: null, seq: 1, at, repo: '' });
  return reduceTree(t, { type: 'task.started', taskId: TASK, workerId: WORKER, adapter: 'a', cwd: '/x', rulesHash: 'abcdef12', cardHash: '12345678', reason: '', light: false, seq: 2, at: at + 1, repo: '' });
};

const watchedOf = (events: readonly Stamped[]) => events.reduce(reduceWatched, emptyWatched);
const callsOf = (events: readonly Stamped[], tree: Tree = started()) => liveStream({ tree, taskId: TASK, watched: watchedOf(events), now: at + 5000 }).calls;
const rowsOf = (tree: Tree, events: readonly Stamped[]) => callsOf(events, tree).map((call) => `${call.verb} ${call.subject.map((cell) => cell.text).join('')}`);
/** A call's words as its row says them. */
const wordsOf = (tool: ToolRow | undefined): string => (tool?.said ?? []).map((ph) => `${ph.doing} ${ph.on}`).join(' · ');

describe("the worker screen's timeline (S7, the owner's screenshots 2026-09-02)", () => {
  it('shows vendor output it does not model as a plain row, the same kind again straight after counted on it', () => {
    const plain = (text: string, seq: number, kind = 'system/compact_boundary'): Stamped => ({ type: 'worker.unmodeled', taskId: TASK, workerId: WORKER, kind, text, seq, at: at + seq, repo: '' });
    const rows = rowsOf(started(), [plain('{"pre":1}', 3), plain('{"pre":2}', 4), plain('a\n new  kind', 5, 'brand_new')]);
    expect(rows).toEqual(['system/compact_boundary {"pre":2}', 'brand_new a new kind']);
    const [counted] = callsOf([plain('{"pre":1}', 3), plain('{"pre":2}', 4)]);
    expect(counted?.fact).toEqual({ kind: 'note', text: '×2' });
  });

  it('draws no row for the CLI’s bookkeeping, and still draws the unknown row beside it', () => {
    const said = (kind: string, seq: number, known?: true): Stamped => ({ type: 'worker.unmodeled', taskId: TASK, workerId: WORKER, kind, text: '{}', ...(known === undefined ? {} : { known }), seq, at: at + seq, repo: '' });
    expect(rowsOf(started(), [said('command_lifecycle', 3, true), said('brand_new', 4), said('system/status', 5, true)])).toEqual(['brand_new {}']);
  });

  it('says a refused call was refused, never that it ran, with the whole reason under it at a narrow width', () => {
    const why = 'Permission to use this has been denied by your settings.';
    const call = (id: string, name: string, input: unknown, seq: number): Stamped => ({ type: 'worker.tool', taskId: TASK, workerId: WORKER, id, name, input, parent: null, seq, at: at + seq, repo: '' });
    const back = (id: string, seq: number, refused?: true): Stamped => ({ type: 'worker.result', taskId: TASK, workerId: WORKER, id, tail: why, ok: false, lines: [why], ...(refused === undefined ? {} : { refused }), seq, at: at + seq, repo: '' });
    const watched = watchedOf([call('a', 'Bash', { command: 'touch a' }, 3), back('a', 4, true), call('b', 'Read', { file_path: '/x/b.txt' }, 5), back('b', 6, true), call('c', 'Bash', { command: 'touch c' }, 7), back('c', 8)]);
    const rows = streamPane({ tree: started(), watched, taskId: TASK, now: at + 10, waiting: null, still: true, to: 40 }).rows.map((row) => row.map((cell) => cell.text).join('').trim());
    expect(rows.filter((row) => row.startsWith('⏺')).map((row) => row.replace(/ {2,}.*$/u, ''))).toEqual(['⏺ Refused: run touch ▸', '⏺ Refused: read b.txt', '⏺ Ran touch ▸']);
    expect(rows.join(' ').replace(/\s+/gu, ' ').split(why)).toHaveLength(3);
  });

  it.each([120, 80, 50])('says a Codex command and change refused, with the whole reason under each and no change drawn, at %i columns', (to) => {
    const why = 'refused by Briefy: src/a.ts is disallowed by the task’s Constraint: leave it as it is';
    const call = (id: string, name: string, input: unknown, seq: number): Stamped => ({ type: 'worker.tool', taskId: TASK, workerId: WORKER, id, name, input, parent: null, seq, at: at + seq, repo: '' });
    const back = (id: string, seq: number): Stamped => ({ type: 'worker.result', taskId: TASK, workerId: WORKER, id, tail: why, ok: false, lines: [why], refused: true, seq, at: at + seq, repo: '' });
    const command = { command: "/bin/zsh -lc 'touch a'", commandActions: [{ type: 'unknown', command: 'touch a' }] };
    const change = { changes: [{ path: 'src/a.ts', kind: 'update', added: 2, removed: 1 }] };
    const watched = watchedOf([call('a', 'command', command, 3), back('a', 4), call('b', 'file_change', change, 5), back('b', 6)]);
    const rows = streamPane({ tree: started(), watched, taskId: TASK, now: at + 10, waiting: null, still: true, to }).rows.map((row) => row.map((cell) => cell.text).join('').trim());
    expect(rows.filter((row) => row.startsWith('⏺')).map((row) => row.replace(/ {2,}.*$/u, '').replace(/ ▸$/u, ''))).toEqual(['⏺ Refused: run touch', '⏺ Refused: edit a.ts']);
    const drawn = rows.join(' ').replace(/\s+/gu, ' ');
    expect(drawn.split(why)).toHaveLength(3);
    expect(drawn).not.toContain('+2');
  });

  it('draws a write by the path the worker means, not the home-long worktree prefix', () => {
    const file = `${paths.worktrees}/triage-4bc874/slot-1/src/palindrome.js`;
    const rows = rowsOf(started(), [{ type: 'worker.tool', id: '', taskId: TASK, workerId: WORKER, name: 'Write', input: { file_path: file }, parent: null, seq: 3, at: at + 2, repo: '' }]);
    expect(rows).toEqual(['write src/palindrome.js']);
  });

  it.each(['structured first', 'text first', 'fragmented'] as const)('reconciles the final Report once and preserves prose containing its summary (%s)', (delivery) => {
    const report = {
      kind: 'report', summary: 'palindrome check added with tests',
      changes: [{ path: 'src/palindrome.ts', kind: 'added', note: 'checks numbers', added: 12, removed: 0 }], decisions: ['Keep the number API'],
      open_questions: ['Ship the number API?'], lessons: ['Check zero too'], confidence: 0.5,
      done_when: [{ criterion: 'palindromes checked', met: true, command: 'test palindrome', evidence: 'passed' }],
      findings: [{ path: 'src/palindrome.ts', line: 1, severity: 'nit', claim: 'Keep the public name' }],
      risks: ['Number precision'], notes: 'The checks cover zero.', brief: 'palindrome-brief',
      facts_used: [1], facts_wrong: [{ id: 2, why: 'The API takes numbers' }], conflict: '', conflict_sides: [],
    };
    const echo = { kind: 'report', summary: report.summary, decisions: ['Keep "}" and "\\" in strings'], open_questions: [], lessons: [], confidence: null, done_when: [], findings: [], risks: [], notes: null, facts_used: [], facts_wrong: [] };
    const text = JSON.stringify(echo);
    const split = text.indexOf('\\"}') + 3;
    const prose = (text: string, seq: number): Stamped => ({ type: 'worker.text', taskId: TASK, workerId: WORKER, text, seq, at: at + seq, repo: '' });
    const structured: Stamped = { type: 'worker.tool', id: 'r1', taskId: TASK, workerId: WORKER, name: 'StructuredOutput', input: report, parent: null, seq: 5, at: at + 5, repo: '' };
    const deliveries = delivery === 'fragmented' ? [structured, ...[text.slice(0, 18), text.slice(18, split), text.slice(split)].map((chunk, n) => prose(chunk, 6 + n))] : delivery === 'text first' ? [prose(text, 5), { ...structured, seq: 6 }] : [structured, prose(text, 6)];
    const before = `I checked why ${report.summary} appears in the notes.\nKeep that complete sentence.`;
    const after = `The phrase ${report.summary} remains useful in this explanation.`;
    const events = [...call('b1', 1), prose(before, 3), ...deliveries, prose(after, 9)];
    const rows = rowsOf(started(), events);
    expect(rows).toEqual(['bash npm test', ` ${before}`, ` Report\n${report.summary}`, ` ${after}`]);
    const merged = watchedOf(events).calls[TASK]?.find((seen) => seen.id === `report:${WORKER}`)?.report;
    expect(merged).toEqual({ ...report, decisions: delivery === 'text first' ? [...echo.decisions, ...report.decisions] : [...report.decisions, ...echo.decisions] });
    const replayed = withHistory(watchedOf(events.slice(0, -2)), TASK, events);
    expect(replayed.calls[TASK]?.find((seen) => seen.id === `report:${WORKER}`)?.report).toEqual(merged);
    expect(liveStream({ tree: started(), taskId: TASK, watched: replayed, now: at }).calls.map((call) => call.subject.map((cell) => cell.text).join(''))).toEqual(['npm test', before, `Report\n${report.summary}`, after]);
    const drawn = liveStream({ tree: started(), taskId: TASK, watched: replayed, now: at }).calls.flatMap((call) => callRows({ ...call, to: 36 })).map((row) => row.cells.map((cell) => cell.text).join('').trim()).join(' ').replace(/\s+/gu, ' ');
    expect(drawn).toContain(before.replace(/\s+/gu, ' '));
    expect(drawn).toContain(after);
    const task = started().tasks[TASK];
    if (task === undefined) throw new Error('The fixture did not start the task');
    const saved = { ...task, state: 'done' as const, report: JSON.stringify({ ...echo, summary: 'Canonical final summary' }) };
    const reconciled = reportSeen(replayed.calls[TASK], saved);
    expect(reconciled.filter((seen) => seen.report !== undefined).map((seen) => seen.report)).toEqual([{ ...merged, summary: 'Canonical final summary' }]);
    expect(reconciled.filter((seen) => seen.report === undefined).map((seen) => seen.subject)).toEqual(['npm test', before, after]);
    expect(reportSeen(replayed.calls[TASK], saved)).toBe(reconciled);
  });

  it("draws a structured-output call as the report's summary, never a `struc` verb with nothing after it", () => {
    const rows = rowsOf(started(), [
      { type: 'worker.tool', id: '', taskId: TASK, workerId: WORKER, name: 'StructuredOutput', input: { summary: 'palindrome check added with tests', changes: [] }, parent: null, seq: 3, at: at + 2, repo: '' },
      { type: 'worker.tool', id: '', taskId: TASK, workerId: WORKER, name: 'structured_output', input: { nothing: 1 }, parent: null, seq: 4, at: at + 3, repo: '' },
    ]);
    // The worker's own words are a row of words — `⏺ text`, no verb column (the reference CLI's, 2026-09-16).
    // Invalid structured deliveries now leave a visible error instead of silently disappearing.
    expect(rows).toEqual([' Report\npalindrome check added with tests', ' Report could not be read.']);
    // Briefy's API worker's own report call drew as `⏺ Repor` (2026-10-13).
    const raw = rowsOf(started(), [{ type: 'worker.tool', id: '', taskId: TASK, workerId: WORKER, name: REPORT_TOOL.name, input: { kind: 'report', summary: 'hello.txt added' }, parent: null, seq: 3, at: at + 2, repo: '' }]);
    expect(raw).toEqual([' Report\nhello.txt added']);
  });

  it('refuses invalid reports visibly, then accepts narration and a valid report', () => {
    const text = (text: string, seq: number): Stamped => ({ type: 'worker.text', taskId: TASK, workerId: WORKER, text, seq, at: at + seq, repo: '' });
    const invalid: Stamped = { type: 'worker.tool', id: 'r1', taskId: TASK, workerId: WORKER, name: REPORT_TOOL.name, input: { summary: 3 }, parent: null, seq: 3, at: at + 3, repo: '' };
    expect(rowsOf(started(), [invalid, text('{broken', 4), text('{"kind":oops}', 5), text('Still explaining the work.', 6), text('{"kind":"report","summary":"Finished"}', 7)])).toEqual([' Report could not be read. {broken Report could not be read. Still explaining the work.', ' Report\nFinished']);
    expect(rowsOf(started(), [text('', 3), text('  ', 4)])).toEqual([]);
  });

  // S265 (the owner, 2026-10-22 12:37): #1409, #1430, #1433 and #1435 each handed over with a checkpoint, and their
  // panes and sidebar rows said `Report could not be read.` — a checkpoint is no report, and no failed one either.
  // Changed on purpose (the design, 2026-10-22): the row is the hand-over line — which step, what it did last, what is
  // next — dim, never the paragraph that said the brief again on every leg. The sidebar still names the checkpoint.
  it("draws a worker's checkpoint as one quiet hand-over row, never as a report it could not read", () => {
    const handover = { kind: 'checkpoint', goal: 'Start a paused review once on resume', done: ['found the starter'], remaining: ['share the start rule', 'add the restart test'], hypothesis: 'reuse the review loop starter' };
    const line = 'Checkpoint · Start a paused review once on resume · next: share the start rule';
    const drawn = 'Handed over at step 1 · done: found the starter · next: share the start rule';
    const handed = (seq: number): Stamped => ({ type: 'worker.tool', id: `cp${String(seq)}`, taskId: TASK, workerId: WORKER, name: 'StructuredOutput', input: handover, parent: null, seq, at: at + seq, repo: '' });
    const said: Stamped = { type: 'worker.text', taskId: TASK, workerId: WORKER, text: 'I read the starter.', seq: 3, at: at + 3, repo: '' };
    // An adapter that also says the object as text delivers the same checkpoint twice.
    const echo: Stamped = { ...said, text: JSON.stringify(handover), seq: 6, at: at + 6 };
    const events = [...call('b1', 1), said, handed(5), echo];
    const rows = rowsOf(started(), events);
    expect(rows.filter((row) => row.includes('Handed over'))).toEqual([` ${drawn}`]);
    expect(rows.join('\n')).not.toContain('Report could not be read.');
    expect(reportNote({ taskId: TASK, workerId: WORKER, at }, handover)).toBeNull();
    // Its own row under the prose before it, in that prose's ink.
    expect(rows).toEqual(['bash npm test', ' I read the starter.', ` ${drawn}`]);
    expect(callsOf(events).slice(1).map((c) => c.ink)).toEqual([SAID, 't3']);
    expect(callRows({ ...(callsOf(events)[2] ?? { verb: '', subject: [], fact: { kind: 'none' } }), to: 120 }).map((row) => row.cells.map((cell) => cell.text).join(''))).toEqual([`↻ ${drawn}`]);
    // The sidebar says the live step (the owner, 2026-10-22), and the board keeps the checkpoint's own words.
    const leg = [...workerStarted({ taskId: TASK, workerId: WORKER, at }), ...call('b1', 3), handed(5)];
    const f = paneOnWorker({ events: leg, taskId: TASK, now: at + 10 });
    expect(cockpitFrom(f).sidebar.workers.map((w) => w.label)).toEqual([stepLine(f.watched, TASK, f.live.now)]);
    expect(lastVerbOf(f.watched, TASK)).toBe(line);
  });

  it.each(['done', 'failed', 'paused', 'verifying', 'rotated'] as const)('releases unfinished brace-led prose as narration (%s)', (ending) => {
    const text = (text: string, seq: number): Stamped => ({ type: 'worker.text', taskId: TASK, workerId: WORKER, text, seq, at: at + seq, repo: '' });
    const prose = ['{"note": still thinking', 'Real prose after.', 'More prose.'];
    const tail = { taskId: TASK, seq: 6, at: at + 6, repo: '' };
    const end: Stamped = ending === 'done' ? { ...tail, type: 'task.done', workerId: WORKER, summary: 'Finished', confidence: null, kept: { facts: 0, decisions: 0 }, branch: '', firstDone: false, reviewOf: null }
      : ending === 'failed' ? { ...tail, type: 'task.failed', message: 'Stopped' }
      : ending === 'paused' ? { ...tail, type: 'task.paused', why: 'by you', lift: '/resume 33' }
      : ending === 'verifying' ? { ...tail, type: 'task.verifying', checks: [] }
      : { ...tail, type: 'worker.rotated', from: WORKER, to: 'next', contextTokens: 0 };
    const events = [...prose.map((chunk, i) => text(chunk, i + 3)), end];
    const expected = prose.join('');
    const watched = watchedOf(events);
    expect(rowsOf(started(), events)).toEqual([` ${expected}`]);
    expect(watched.reportChunks?.[WORKER]).toBeUndefined();
    const replayed = withHistory(emptyWatched, TASK, events);
    const tree = events.reduce(reduceTree, started());
    expect(liveStream({ tree, taskId: TASK, watched: replayed, now: at + 10 }).calls.map((call) => call.subject.map((cell) => cell.text).join(''))).toEqual([expected]);
    expect(streamPane({ tree, taskId: TASK, watched: replayed, now: at + 10, waiting: null, still: true, to: 80 }).rows.map((row) => row.map((cell) => cell.text).join('')).join('\n')).toContain(expected);
  });

  it('keeps a separate closing Report for each resumed worker', () => {
    const closing = (workerId: string, summary: string, seq: number): Stamped => ({ type: 'worker.tool', taskId: TASK, workerId, name: REPORT_TOOL.name, input: { summary }, parent: null, id: '', seq, at: at + seq, repo: '' });
    expect(rowsOf(started(), [closing('earlier', 'First run', 3), closing(WORKER, 'Second run', 4), closing(WORKER, 'Second run completed', 5)])).toEqual([' Report\nFirst run', ' Report\nSecond run completed']);
  });

  it('names every tool a worker adapter emits by its verb, never a five-letter cut (`comma`, `file_`, `mcp:s`)', () => {
    const named = (name: string, seq: number): Stamped => ({ type: 'worker.tool', id: `c${String(seq)}`, taskId: TASK, workerId: WORKER, name, input: 'x', parent: null, seq: seq + 3, at: at + seq, repo: '' });
    const verbs = liveStream({ tree: started(), taskId: TASK, watched: watchedOf(['command', 'file_change', 'web_search', 'mcp:docs/lookup', 'edit_file', 'write_file'].map(named)), now: at + 5000 }).calls.map((c) => c.verb);
    expect(verbs).toEqual(['bash', 'edit', 'find', 'mcp', 'edit', 'write']);
  });

  it("measures context against the window the worker's adapter reported, and says the count alone until then", () => {
    const events = (window: number | null): Stamped[] => [{ type: 'worker.usage', taskId: TASK, workerId: WORKER, usage: { input: 5000, output: 2000, cacheRead: 0, cacheWrite: 0 }, contextTokens: CONTEXT, costUsd: 0.46, model: 'big-1m', window, seq: 3, at: at + 2, repo: '' }];
    const gauge = (window: number | null) => liveStream({ tree: events(window).reduce(reduceTree, started()), taskId: TASK, watched: emptyWatched, now: at + 5000 }).instruments.context;
    // 250k of context on a 1M window is a quarter; divided by a guessed 200k it read as a full gauge.
    expect(gauge(WINDOW_1M)).toEqual({ share: CONTEXT / WINDOW_1M, used: '250k', window: '1M' });
    expect(gauge(null)).toEqual({ share: null, used: '250k', window: '' });
  });
});

describe("the row's check, in the timeline", () => {
  const progress = (seq: number, said: { readonly ok: boolean; readonly excerpt?: string; readonly timedOut?: boolean }): Stamped => ({ type: 'task.progress', taskId: TASK, check: 'test', ms: 10, runs: seq, ...said, seq: seq + 3, at: at + seq, repo: '' });

  // Task 188: red three times, and nobody could tell which test was. The owner, 2026-10-21: #1216's 33 green quick
  // checks were 33 rows, so a run is a row only where it turns red or back to green.
  it('says only where it turns: the red with what it said under it, then the green, and no row per green run', () => {
    const excerpt = 'FAIL  src/a.test.ts > adds\nFAIL  src/b.test.ts > b';
    const runs = [progress(1, { ok: true }), progress(2, { ok: false, excerpt }), progress(3, { ok: false, excerpt }), progress(4, { ok: true }), progress(5, { ok: true })];
    const calls = callsOf(runs);
    expect(calls.map((call) => call.fact)).toEqual([{ kind: 'exit', code: 1 }, { kind: 'exit', code: 0 }]);
    expect(calls.map((call) => call.tool?.lines)).toEqual([['FAIL  src/a.test.ts > adds', 'FAIL  src/b.test.ts > b'], []]);
    // Read back, the pane is the one a client watching from the start holds.
    expect(withHistory(emptyWatched, TASK, runs).calls[TASK]).toEqual(watchedOf(runs).calls[TASK]);
  });

  it("says how long a red run took: the run's own length, not the nothing between two equal stamps (2026-11-27)", () => {
    const [red] = callsOf([progress(1, { ok: false, excerpt: 'FAIL  src/a.test.ts > adds' })]);
    expect(red?.tool?.took).toBe('10 ms');
  });

  it('says a run killed at its cap as timed out, never as an exit', () => {
    const [run] = callsOf([progress(1, { ok: false, timedOut: true })]);
    expect(run?.fact).toEqual({ kind: 'note', text: 'timed out' });
  });
});

// The owner, 2026-10-21: a worker's thinking showed nothing on its pane. The reference CLIs fold a stretch into one quiet
// line once it ends, how long and what about, and say nothing of a moment's thought.
describe("a worker's thought, in the timeline", () => {
  const thinks = (seq: number, ms: number, o: { readonly subject?: string; readonly ended?: true } = {}): Stamped => ({ type: 'worker.thinking', tokens: 0, taskId: TASK, workerId: WORKER, subject: o.subject ?? '', ended: o.ended === true, seq, at: at + ms, repo: '' });
  const read = (seq: number, ms: number): Stamped => ({ type: 'worker.tool', id: `r${String(seq)}`, taskId: TASK, workerId: WORKER, name: 'Read', input: { file_path: 'near.mts' }, parent: null, seq, at: at + ms, repo: '' });
  const events = [thinks(3, 1000), thinks(4, 3000, { subject: 'the budget mismatch' }), thinks(5, 7000, { ended: true }), read(6, 8000), thinks(7, 9000), read(8, 9500), thinks(9, 10_000), read(10, 12_000)];

  it('says a stretch of a second or more as one line where it ends, a call never, and nothing of a shorter one', () => {
    const rows = [' Thought for 6s · the budget mismatch', 'read near.mts', 'read near.mts', ' Thought for 2s', 'read near.mts'];
    expect(rowsOf(started(), events)).toEqual(rows);
    const [line] = callsOf(events);
    if (line === undefined) throw new Error('The thought left no row');
    expect(line.tool).toBeUndefined();
    expect(callRows({ ...line, to: 80 }).map((row) => row.cells.map((cell) => `${cell.ink}:${cell.text}`).join(''))).toEqual(['t4:✻ t4:Thought for 6s · the budget mismatch']);
    // Open, the stretch is the status row's to say; the pane holds no row for it yet.
    expect(watchedOf(events.slice(0, 2)).thinking?.[TASK]).toMatchObject({ key: WORKER, since: at + 1000, subject: 'the budget mismatch' });
    expect(watchedOf(events.slice(0, 2)).calls[TASK]).toBeUndefined();
    // Live only, as the chat's are: a read-back from the store, which holds none, keeps the ones this client saw.
    const replayed = withHistory(watchedOf(events), TASK, events);
    expect(liveStream({ tree: started(), taskId: TASK, watched: replayed, now: at + 5000 }).calls.map((call) => `${call.verb} ${call.subject.map((cell) => cell.text).join('')}`)).toEqual(rows);
  });

  it('says once that reasoning is not kept where a read-back held some this client did not see', () => {
    const NOTE = ' Reasoning is shown live and not kept';
    const after = (seq: number, ms: number): Stamped => stampedSchema.parse({ ...read(seq, ms), thought: true });
    const stored = [after(6, 8000), read(8, 9500), after(10, 12_000), read(11, 13_000)];
    const drawn = (watched: ReturnType<typeof withHistory>): readonly string[] => liveStream({ tree: started(), taskId: TASK, watched, now: at + 20_000 }).calls.map((call) => `${call.verb} ${call.subject.map((cell) => cell.text).join('')}`);
    const READ = 'read near.mts';
    const back = withHistory(emptyWatched, TASK, stored);
    // Over the newest one, so scrolling up from the end meets it first.
    expect(drawn(back)).toEqual([READ, READ, NOTE, READ, READ]);
    expect(drawn(withHistory(back, TASK, stored))).toEqual([READ, READ, NOTE, READ, READ]);
    expect(foldOf(stored, TASK)).toEqual(back.calls[TASK]);
    // A stream with no thought in it, one stored before the mark, and one watched live from its start say nothing.
    expect(drawn(withHistory(emptyWatched, TASK, [read(6, 8000), read(8, 9500)]))).toEqual([READ, READ]);
    const live = [thinks(3, 1000), after(6, 8000), read(8, 9500)];
    expect(drawn(withHistory(watchedOf(live), TASK, live))).toEqual([' Thought for 7s', READ, READ]);
    // Joined halfway: the thoughts seen stay, and the note stands over the last one missed.
    const joined = watchedOf([thinks(9, 10_000), after(10, 12_000)]);
    expect(drawn(withHistory(joined, TASK, stored))).toEqual([NOTE, READ, READ, ' Thought for 2s', READ, READ]);
    // Lost after the first thought and joined again: the one missed since has the note, the one seen keeps its row.
    const lost = watchedOf([thinks(3, 1000), after(6, 8000)]);
    expect(drawn(withHistory(lost, TASK, stored))).toEqual([' Thought for 7s', READ, READ, NOTE, READ, READ]);
    const line = liveStream({ tree: started(), taskId: TASK, watched: back, now: at + 20_000 }).calls[2];
    if (line === undefined) throw new Error('The note left no row');
    for (const to of [50, 80, 120]) expect(callRows({ ...line, to }).map((row) => row.cells.map((cell) => `${cell.ink}:${cell.text}`).join(''))).toEqual([`t4:✻ t4:${NOTE.trim()}`]);
  });
});

describe('a long subject (A4)', () => {
  it('keeps its head and its tail, never the middle: the basename survives', () => {
    const long = `src/${'deeply/'.repeat(12)}component.tsx`;
    const rows = rowsOf(started(), [{ type: 'worker.tool', taskId: TASK, workerId: WORKER, name: 'Read', input: { file_path: long }, parent: null, id: 't1', seq: 3, at: at + 2, repo: '' }]);
    // Stored whole (design #286, slice 5): the row is cut to its pane when it is drawn, never at a count.
    expect(rows[0]?.replace(/^read /u, '')).toBe(long);
    const drawn = tool({ ink: 't3', verb: 'read', subject: [c('t3', long)], fact: [], to: 50 }).cells.map((cell) => cell.text).join('');
    expect(drawn).toMatch(/^⏺ read {2}src\/…\/component\.tsx$/u);
  });
});

describe('the work, in the timeline (Phase 2, #1)', () => {
  const edit = (id: string, seq: number, file: string): Stamped => ({ type: 'worker.tool', taskId: TASK, workerId: WORKER, name: 'Edit', input: { file_path: file, old_string: 'a', new_string: 'b' }, parent: null, id, seq, at: at + seq, repo: '' });

  it('carries the change on the call, and its counts as the fact', () => {
    const stream = liveStream({ tree: started(), taskId: TASK, watched: watchedOf([edit('e1', 3, 'src/a.ts')]), now: at + 5000 });
    const call = stream.calls[0];
    expect(call?.fact).toEqual({ kind: 'delta', added: 1, removed: 1 });
    expect(call?.edit?.change.lines.map((l) => l.sign).join('')).toBe('-+');
  });

  // Changed on purpose (the design, 2026-10-22): changes come forward — every edit open, its hunk cut at twelve lines.
  it('opens every edit', () => {
    const stream = liveStream({ tree: started(), taskId: TASK, watched: watchedOf([edit('e1', 3, 'src/a.ts'), edit('e2', 4, 'src/b.ts')]), now: at + 5000 });
    expect(stream.calls.map((call) => call.edit?.open)).toEqual([true, true]);
  });

  // The owner, 2026-10-21: a Codex read-and-search pass drew as `running pwd`, its shell and not what it did.
  it("says a Codex command's reads and searches as plain actions, and a change as an edit with its lines", () => {
    const codex = (name: string, input: unknown): Stamped => ({ type: 'worker.tool', taskId: TASK, workerId: WORKER, name, input, parent: null, id: 'x1', seq: 3, at: at + 3, repo: '' });
    const answered: Stamped = { type: 'worker.result', taskId: TASK, workerId: WORKER, id: 'x1', tail: 'BUDGET_MS = 90', ok: true, lines: ['BUDGET_MS = 90'], seq: 4, at: at + 4, repo: '' };
    const pass = codex('command', { command: '/bin/zsh -lc "pwd; sed -n 1,40p scripts/near.mts; rg -n BUDGET_MS scripts"', commandActions: [{ type: 'read', path: 'scripts/near.mts', name: 'near.mts' }, { type: 'search', query: 'BUDGET_MS', path: 'scripts' }] });
    const running = callsOf([pass])[0];
    expect(wordsOf(running?.tool)).toBe('Reading near.mts · Searching for BUDGET_MS in scripts');
    expect(running?.tool).not.toHaveProperty('command');
    const done = callsOf([pass, answered]);
    expect(wordsOf(done[0]?.tool)).toBe('Read near.mts · Searched for BUDGET_MS in scripts');
    expect(done.flatMap((call) => callRows({ ...call, to: 80 })).map((row) => row.cells.map((cell) => cell.text).join('')).join('\n')).not.toContain('pwd');
    const change = callsOf([codex('file_change', { changes: [{ path: 'src/a.ts', kind: 'update', added: 2, removed: 1 }] })])[0];
    expect(wordsOf(change?.tool)).toBe('Editing a.ts');
    expect(change?.fact).toEqual({ kind: 'delta', added: 2, removed: 1 });
  });
});

// The folds you set with a click (slice #2) ride the same reducer that opens the latest edit: one map, keyed by
// the task and the call, and the default — the latest edit open, the rest folded — is what every golden draws.
const editCall = (id: string, seq: number, file: string): Stamped => ({ type: 'worker.tool', taskId: TASK, workerId: WORKER, name: 'Edit', input: { file_path: file, old_string: 'a', new_string: 'b' }, parent: null, id, seq, at: at + seq, repo: '' });
const call = (id: string, seq: number): readonly Stamped[] => [
  { type: 'worker.tool', taskId: TASK, workerId: WORKER, name: 'Bash', input: { command: 'npm test' }, parent: null, id, seq, at: at + seq, repo: '' },
  { type: 'worker.result', taskId: TASK, workerId: WORKER, id, tail: 'ok', ok: true, lines: ['ok'], seq: seq + 1, at: at + seq + 1, repo: '' },
];
const events: readonly Stamped[] = [editCall('e1', 3, 'src/a.ts'), ...call('t1', 4), editCall('e2', 6, 'src/b.ts')];
const foldedStream = (folds: Readonly<Record<string, boolean>>) => liveStream({ tree: started(), taskId: TASK, watched: events.reduce(reduceWatched, emptyWatched), now: at + 5000, folds });

describe('folds over the timeline', () => {
  it('leaves the default alone when nothing is set: every edit open', () => {
    expect(foldedStream({}).calls.map((c) => c.edit?.open ?? null)).toEqual([true, null, true]);
    expect(foldedStream({}).calls[1]?.result).toBeDefined();
  });

  it('closes the latest and opens an earlier one, by the task and the call', () => {
    const calls = foldedStream({ [`${TASK}:e2`]: false, [`${TASK}:e1`]: true }).calls;
    expect(calls.map((c) => c.edit?.open ?? null)).toEqual([true, null, false]);
  });

  it('folds a call that has only a result to its row alone', () => {
    expect(foldedStream({ [`${TASK}:t1`]: false }).calls[1]?.result).toBeUndefined();
    expect(foldedStream({ [`${TASK}:t1`]: true }).calls[1]?.result).toBeDefined();
  });

  it('carries the id on every call, which is what a click names', () => {
    expect(foldedStream({}).calls.map((c) => c.id)).toEqual(['e1', 't1', 'e2']);
  });
});

// Design #286 slice 9: the run a command's output was rides its answer into the client, and on to the pane's row.
describe('a test run under its call', () => {
  it('is kept with the answer and handed to the row that draws it', () => {
    const tests = { passed: 18, failed: 2, ms: 1400, failures: [{ name: 'a.test.ts > adds', why: 'AssertionError: expected 1 to be 2' }] };
    const watched = call('t1', 4).map((e) => (e.type === 'worker.result' ? { ...e, tests } : e)).reduce(reduceWatched, emptyWatched);
    expect(watched.calls[TASK]?.map((seen) => seen.gave?.tests)).toEqual([tests]);
    const stream = liveStream({ tree: started(), taskId: TASK, watched, now: at + 5000 });
    expect(stream.calls.map((c) => c.tool?.tests)).toEqual([tests]);
    // An answer that was no run hands the row none.
    expect(foldedStream({}).calls.map((c) => c.tool?.tests)).toEqual([undefined, undefined, undefined]);
  });

  // Changed on purpose (the design, 2026-10-22): how the run went is the row's dot and its counts' words, never a mark on
  // the row's own words.
  it('draws the runner’s failures as failed and passes as passed even when the shell exits successfully', () => {
    for (const { output, mark, counts } of [
      { output: ' FAIL src/harness/forced-park.test.ts > parks\n Tests  4 failed (4)\n Duration  22.7s', mark: 'fail', counts: '✕ 4 failed · 0 passed · 22.7s' },
      { output: ' Tests  4 passed (4)\n Duration  22.7s', mark: 'ok', counts: '✓ 4 passed · 22.7s' },
    ]) {
      const answer = answerOf(output, { ok: true });
      const watched = watchedOf(call('t1', 4).map((e) => (e.type === 'worker.result' ? { ...e, ...answer, lines: [...answer.lines] } : e)));
      const pane = streamPane({ tree: started(), taskId: TASK, watched, now: at + 5000, waiting: null, still: true, to: 100 });
      const rows = pane.rows.map((row) => row.map((cell) => cell.text).join(''));
      const head = pane.rows.find((row) => row.some((cell) => cell.text === 'Ran'));
      expect(head?.[0]).toMatchObject({ ink: mark, text: '⏺' });
      expect(head?.map((cell) => cell.text).join('')).not.toMatch(/[✓✕]/u);
      expect(rows.join('\n')).toContain(counts);
    }
  });

  // Live, 2026-11-27: `node --test money.test.js 2>&1 | head -20` crashed on a missing module. The shell's exit was
  // `head`'s, so the row wore a green dot over node's own crash, and showed its first three lines: none the error.
  const CRASH = ['node:internal/modules/esm/resolve:271', '    throw new ERR_MODULE_NOT_FOUND(', '          ^', "Error [ERR_MODULE_NOT_FOUND]: Cannot find module '/repo/money.js' imported from /repo/money.test.js", '    at finalizeResolution (node:internal/modules/esm/resolve:271:11)', '    at moduleResolve (node:internal/modules/esm/resolve:861:10)', "  code: 'ERR_MODULE_NOT_FOUND',", 'Node.js v22.11.0'];
  const paneOf = (command: string) => {
    const watched = watchedOf(call('t1', 4).map((e) => (e.type === 'worker.result' ? { ...e, tail: CRASH[0] ?? '', lines: CRASH } : e.type === 'worker.tool' ? { ...e, input: { command } } : e)));
    return streamPane({ tree: started(), taskId: TASK, watched, now: at + 5000, waiting: null, still: true, to: 100 });
  };
  it('draws a program that crashed behind a pipe as failed, its error line first', () => {
    const pane = paneOf('node --test money.test.js 2>&1 | head -20');
    const rows = pane.rows.map((row) => row.map((cell) => cell.text).join('').trim());
    expect(pane.rows.find((row) => row.some((cell) => cell.text === 'Ran'))?.[0]).toMatchObject({ ink: 'fail', text: '⏺' });
    const said = rows.findIndex((row) => row.startsWith('⎿'));
    expect(rows[said]).toContain('Error [ERR_MODULE_NOT_FOUND]: Cannot find module');
    expect(rows[said + 1]).toBe('… +7 lines · ctrl+o');
  });
  // Live, 2026-11-27: a rule refused a worker's write, and its row read `Changed discount.js +2 −0` over two green
  // lines, with the reason cut at both ends: `…hook error: refused by Briefy: discount.js is disallowe…`.
  it('says a refused write as one that did not happen: no counts, no lines, its reason whole', () => {
    const why = 'refused by Briefy: discount.js is disallowed by the task’s Constraint: Do not create discount.js before the failing run has been seen';
    const refused: readonly Stamped[] = [
      { type: 'worker.tool', taskId: TASK, workerId: WORKER, name: 'Write', input: { file_path: '/x/discount.js', content: 'export const applyDiscount = 1;\nexport const more = 2;\n' }, parent: null, id: 'w1', seq: 4, at: at + 4, repo: '' },
      { type: 'worker.result', taskId: TASK, workerId: WORKER, id: 'w1', tail: `${why.slice(0, 60)}…`, ok: false, lines: [why], seq: 5, at: at + 5, repo: '' },
    ];
    const pane = streamPane({ tree: started(), taskId: TASK, watched: watchedOf(refused), now: at + 5000, waiting: null, still: true, to: 70 });
    const rows = pane.rows.map((row) => row.map((cell) => cell.text).join('').trimEnd());
    expect(rows.find((row) => row.includes('discount.js'))).toMatch(/^⏺ Could not change discount\.js +1 ms$/u);
    expect(rows.join('\n')).not.toMatch(/\+2 −0|export const/u);
    expect(rows.join(' ').replace(/\s+/gu, ' ')).toContain(why);
  });

  it('leaves a command that only printed a crash someone else had unfailed: it looked, it did not crash', () => {
    const pane = paneOf('cat crash.log | head -20');
    expect(pane.rows.flat().filter((cell) => cell.ink === 'fail')).toEqual([]);
  });
});

// Design #286 slice 10: a call that runs reads a clock from when it started; one sent to the background runs on past
// its launch and wears `⇣`; a foreground call that runs long never does.
describe('a long command, while it runs', () => {
  const bashCall = (id: string, input: Record<string, unknown>): Stamped => ({ type: 'worker.tool', taskId: TASK, workerId: WORKER, name: 'Bash', input, parent: null, id, seq: 3, at, repo: '' });
  const answer = (id: string, seq: number, o: { readonly ok: boolean; readonly tail: string }): Extract<Stamped, { type: 'worker.result' }> => ({ type: 'worker.result', taskId: TASK, workerId: WORKER, id, tail: o.tail, ok: o.ok, lines: [o.tail], seq, at: at + seq * 1000, repo: '' });
  const toolAt = (events: readonly Stamped[], now: number) => liveStream({ tree: started(), taskId: TASK, watched: watchedOf(events), now }).calls[0]?.tool;

  it('a foreground call keeps its clock and discloses the complete command behind a plain label', () => {
    const command = `npm test -- src/a.test.ts\nprintf 'keep  both spaces and ${'x'.repeat(90)}'`;
    const events = [bashCall('b1', { command })];
    const tool = toolAt(events, at + 15_000);
    expect(tool).toMatchObject({ state: 'running', took: '   15s', since: at });
    expect(tool).not.toHaveProperty('background');
    const draw = (o: { readonly open?: boolean } = {}) => liveStream({ tree: started(), taskId: TASK, watched: watchedOf(events), now: at + 15_000, folds: o.open === undefined ? {} : { [`${TASK}:b1:command`]: o.open } }).calls.flatMap((call) => callRows({ ...call, to: 36 }));
    const shut = draw();
    expect(shut).toHaveLength(1);
    expect(shut[0]?.cells.map((cell) => cell.text).join('').trimEnd()).toMatch(/^⏺ Running tests · a\.test\.ts ▸ +15s$/u);
    expect(shut[0]?.hit).toMatchObject({ kind: 'call', id: 'b1', open: false, next: true });
    const open = draw({ open: true });
    expect(open[0]?.hit).toMatchObject({ kind: 'call', id: 'b1', open: true, next: false });
    expect(open.slice(1).flatMap((row) => row.cells.filter((cell) => cell.ink === 't3').map((cell) => cell.text)).join('')).toBe(command.replace('\n', ''));
    expect(draw({ open: false })).toEqual(shut);
    for (const input of [{}, { command: 7 }, { command: ' \t' }]) {
      const empty = toolAt([bashCall('b1', input)], at + 15_000);
      expect(wordsOf(empty)).toBe('Running a command');
      expect(empty?.command).toBeUndefined();
    }
  });

  it('opens and closes a command without changing its output’s three fold states', () => {
    const lines = ['one', 'two', 'three', 'four', 'five', 'six'];
    const watched = watchedOf([bashCall('b1', { command: 'printf output' }), { ...answer('b1', 4, { ok: true, tail: 'six' }), lines }]);
    const draw = (folds: Readonly<Record<string, boolean>>) => liveStream({ tree: started(), taskId: TASK, watched, now: at + 15_000, folds }).calls.flatMap((call) => callRows({ ...call, to: 60 }));
    const text = (folds: Readonly<Record<string, boolean>>) => draw(folds).map((row) => row.cells.map((cell) => cell.text).join('').trimEnd());
    const shut = text({});
    expect(shut.slice(1)).toEqual(['  ⎿  one', '     two', '     three', '     … +3 lines · ctrl+o']);
    expect(text({ [`${TASK}:b1:command`]: true }).slice(1)).toEqual(['     printf output', ...shut.slice(1)]);
    expect(text({ [`${TASK}:b1:command`]: false })).toEqual(shut);
    expect(draw({}).at(-1)?.hit).toMatchObject({ id: 'b1', next: true });
    const all = { [`${TASK}:b1`]: true };
    expect(text(all).slice(1)).toEqual(['  ⎿  one', '     two', '     three', '     four', '     five', '     six']);
    expect(draw(all)[1]?.hit).toMatchObject({ id: 'b1', next: false });
    const none = { [`${TASK}:b1`]: false, [`${TASK}:b1:command`]: true };
    expect(text(none).slice(1)).toEqual(['     printf output', '  ⎿  … +6 lines · ctrl+o']);
    expect(draw(none).at(-1)?.hit).toMatchObject({ id: 'b1', next: null });
  });

  it('a call sent to the background runs on past its launch, and its second answer ends it', () => {
    const launched = [bashCall('b1', { command: 'sleep 60', run_in_background: true }), answer('b1', 4, { ok: true, tail: 'Command running in background with ID: b1x' })];
    expect(toolAt(launched, at + 15_000)).toMatchObject({ state: 'running', took: '   15s', since: at, background: true });
    const ended = toolAt([...launched, answer('b1', 61, { ok: true, tail: 'exit 0' })], at + 90_000);
    expect(ended).toMatchObject({ state: 'done', took: '1m01s', lines: ['exit 0'] });
    expect(ended).not.toHaveProperty('background');
    // A launch that failed is the call's end, red.
    expect(toolAt([bashCall('b1', { command: 'sleep 60', run_in_background: true }), answer('b1', 4, { ok: false, tail: 'refused' })], at + 15_000)).toMatchObject({ state: 'failed' });
  });

  // S136: the CLI backgrounded the call by itself, so its input has no flag; its launch answer says so instead.
  it('a call whose launch answer says the CLI sent it to the background wears `⇣` and runs on to its second answer', () => {
    const launch = { ...answer('b1', 4, { ok: true, tail: 'Command running in background with ID: b1x' }), background: true as const };
    const launched = [bashCall('b1', { command: 'npm run build' }), launch];
    expect(toolAt(launched, at + 15_000)).toMatchObject({ state: 'running', took: '   15s', since: at, background: true });
    expect(toolAt([...launched, answer('b1', 61, { ok: true, tail: 'exit 0' })], at + 90_000)).toMatchObject({ state: 'done', lines: ['exit 0'] });
  });

  // E52 S8, 2026-10-16: a call stamped at 0 ran `497807h57m` on the live client, read against the wall, and `0s` on
  // the plan, read at 0. The clock is the call's stamp against the frame's now, whatever the stamp: on one clock
  // both draw the same, and it stays visible and ticking.
  it('a running call stamped at 0 reads its clock from 0 against the frame’s now', () => {
    const early = (input: Record<string, unknown>): Stamped => ({ ...bashCall('b1', input), at: 0 });
    expect(toolAt([early({ command: 'npm test' })], 0)).toMatchObject({ state: 'running', took: '    0s', since: 0 });
    expect(toolAt([early({ command: 'npm test' })], 15_000)).toMatchObject({ state: 'running', took: '   15s', since: 0 });
    expect(toolAt([early({ command: 'sleep 60', run_in_background: true })], 15_000)).toMatchObject({ state: 'running', took: '   15s', since: 0, background: true });
  });

  it('a running call read back from the store keeps the start it was stamped with, so its clock does not restart', () => {
    const live = watchedOf([bashCall('b1', { command: 'npm test' })]);
    const read = withHistory(live, TASK, [bashCall('b1', { command: 'npm test' })]);
    const toolOf = (w: ReturnType<typeof watchedOf>) => liveStream({ tree: started(), taskId: TASK, watched: w, now: at + 15_000 }).calls[0]?.tool;
    expect(toolOf(read)).toMatchObject({ state: 'running', took: '   15s', since: at });
    expect(toolOf(read)).toEqual(toolOf(live));
  });
});

// 2026-09-25 (the owner's #83): a merged task's pane said `nothing yet` over 59 stored calls, because the pane is
// drawn from the live stream and a client that restarted held nothing it had not seen arrive. The read-back folds
// the stored events through the same reducer, once each, and leaves everything but the timeline alone.
describe('a pane read back from the store', () => {
  const tool = (seq: number, taskId = TASK): Stamped => ({ type: 'worker.tool', id: `c${String(seq)}`, taskId, workerId: WORKER, name: 'Read', input: { file_path: `f${String(seq)}.ts` }, parent: null, seq, at: at + seq, repo: '' });
  const subjects = (w: ReturnType<typeof watchedOf>): readonly string[] => (w.calls[TASK] ?? []).map((s) => s.subject);

  it('draws the calls, their answers and the words the store kept, and no other task’s', () => {
    const stored: readonly Stamped[] = [
      tool(10),
      { type: 'worker.result', taskId: TASK, workerId: WORKER, id: 'c10', tail: '12 lines', ok: true, lines: [], seq: 11, at: at + 11, repo: '' },
      { type: 'worker.text', taskId: TASK, workerId: WORKER, text: 'the todo list is done', seq: 12, at: at + 12, repo: '' },
      tool(13, '99'),
    ];
    const read = withHistory(emptyWatched, TASK, stored);
    expect(subjects(read)).toEqual(['f10.ts', 'the todo list is done']);
    expect(read.calls[TASK]?.[0]?.gave?.tail).toBe('12 lines');
    expect(read.calls['99']).toBeUndefined();
  });

  it('folds an event once when it is both stored and still on its way through the frame’s batch', () => {
    const read = withHistory(emptyWatched, TASK, [tool(10), tool(11)]);
    // The batch lands after the read: 11 is on the timeline already, 12 is news.
    const after = [tool(11), tool(12)].reduce(reduceWatched, read);
    expect(subjects(after)).toEqual(['f10.ts', 'f11.ts', 'f12.ts']);
  });

  it('keeps what arrived while the read was out, and the count of trips it did not read', () => {
    const verified: Stamped = { type: 'task.verified', taskId: TASK, passed: false, checks: [{ name: 'tests', ok: false, evidence: '', rule: 'R1' }], seq: 9, at: at + 9, repo: '' };
    // Live before the answer: a trip (from the connect's replay) and a call that came after the store was read.
    const live = [verified, tool(12)].reduce(reduceWatched, emptyWatched);
    const read = withHistory(live, TASK, [tool(10), tool(11), verified, tool(12)]);
    expect(subjects(read)).toEqual(['f10.ts', 'f11.ts', 'f12.ts']);
    expect(read.tripped[TASK]).toBe(1);
  });
});

// The design, 2026-10-22 (the reference CLI's task list): the worker's own to-do calls keep its task's plan and are no
// row of the timeline; a new worker keeps its own; a leg's checkpoint stands in until a worker keeps one.
describe("a worker's plan", () => {
  const todo = (seq: number, todos: readonly { content: string; status: string }[], workerId = WORKER): Extract<Stamped, { type: 'worker.tool' }> => ({ type: 'worker.tool', id: `p${String(seq)}`, taskId: TASK, workerId, name: 'TodoWrite', input: { todos }, parent: null, seq, at: at + seq, repo: '' });
  const task = (seq: number, name: 'TaskCreate' | 'TaskUpdate', input: Record<string, unknown>, workerId = WORKER): Stamped => ({ type: 'worker.tool', id: `t${String(seq)}`, taskId: TASK, workerId, name, input, parent: null, seq, at: at + seq, repo: '' });

  it.each(['TodoWrite', 'update_plan'])('is the list the worker writes with %s, whole or a task at a time, and draws no row', (name) => {
    const list = { ...todo(3, [{ content: 'read the fetcher', status: 'completed' }, { content: 'add the cursor', status: 'in_progress' }, { content: 'test it', status: 'pending' }]), name };
    const w = watchedOf([list]);
    const items = w.plans?.[TASK]?.items ?? [];
    expect(items.map((i) => `${i.state}:${i.text}`)).toEqual(['done:read the fetcher', 'doing:add the cursor', 'todo:test it']);
    expect([items.filter((i) => i.state === 'done').length, items.length]).toEqual([1, 3]);
    expect(w.calls[TASK]).toBeUndefined();
    const one = watchedOf([task(3, 'TaskCreate', { subject: 'read', description: '' }), task(4, 'TaskCreate', { subject: 'write', description: '', activeForm: 'Writing' }), task(5, 'TaskUpdate', { taskId: '1', status: 'completed' }), task(6, 'TaskUpdate', { taskId: '2', status: 'in_progress' })]);
    expect(one.plans?.[TASK]?.items).toEqual([{ text: 'read', state: 'done' }, { text: 'write', state: 'doing', doing: 'Writing' }]);
    // A new worker on the task starts its own list; a read-back from the store builds the same plan once.
    expect(watchedOf([...[3, 4].map((n) => task(n, 'TaskCreate', { subject: `s${String(n)}` })), task(5, 'TaskCreate', { subject: 'fresh' }, 'next')]).plans?.[TASK]?.items.map((i) => i.text)).toEqual(['fresh']);
    const events = [task(3, 'TaskCreate', { subject: 'read' }), task(4, 'TaskCreate', { subject: 'write' })];
    expect(withHistory(watchedOf(events), TASK, events).plans?.[TASK]?.items).toHaveLength(2);
  });

  it('refuses malformed whole lists without replacing a kept plan, and accepts an explicitly empty list', () => {
    const first = todo(3, [{ content: 'read', status: 'completed' }]);
    const had = watchedOf([first]);
    for (const name of ['TodoWrite', 'update_plan']) {
      for (const input of [null, [], {}, { todos: 'not a list' }]) {
        const invalid = { ...todo(4, []), name, input };
        const refused = reduceWatched(had, invalid);
        expect(refused.calls[TASK]).toBeUndefined();
        expect(reduceWatched(emptyWatched, invalid).calls[TASK]).toBeUndefined();
        expect(planned(had.plans ?? {}, invalid)).toBe(had.plans);
        expect(refused.plans).toEqual(had.plans);
      }
      expect(watchedOf([first, { ...todo(4, []), name }]).plans?.[TASK]?.items).toEqual([]);
    }
  });

  it('is a leg’s hand-over until a worker keeps its own', () => {
    const handover = { kind: 'checkpoint', goal: 'g', done: ['found the starter'], remaining: ['share the rule', 'add the test'], hypothesis: '' };
    const handed: Stamped = { type: 'worker.tool', id: 'cp', taskId: TASK, workerId: WORKER, name: 'StructuredOutput', input: handover, parent: null, seq: 3, at: at + 3, repo: '' };
    expect(watchedOf([handed]).plans?.[TASK]).toEqual({ by: 'checkpoint', items: [{ text: 'found the starter', state: 'done' }, { text: 'share the rule', state: 'doing' }, { text: 'add the test', state: 'todo' }] });
    expect(watchedOf([handed, todo(4, [{ content: 'mine', status: 'pending' }], 'next')]).plans?.[TASK]?.items.map((i) => i.text)).toEqual(['mine']);
  });
});

// A settlement kept for a goal is shown on the goal's row and card (one fact, every surface): `goal.owner` carries the
// whole of its owner words each time, so the screen keeps the last one per goal, live and read back alike.
describe("a goal's kept owner words", () => {
  const owner = (goalId: string, words: string, seq: number): Stamped => ({ type: 'goal.owner', goalId, owner: words, seq, at: at + seq, repo: '' });
  const settled = 'rename the rows\nYou reported a conflict: the tests need the word goal\nThe owner settled it: this holds — the rows drop it';
  const events: readonly Stamped[] = [
    { type: 'goal.planning', goalId: 'g1', line: 'rename the rows', step: '', seq: 1, at: at + 1, repo: '' },
    owner('g1', 'rename the rows', 2),
    owner('g2', 'a goal of its own', 3),
    { type: 'goal.approved', goalId: 'g1', taskIds: ['7'], seq: 4, at: at + 4, repo: '' },
    owner('g1', settled, 5),
    { type: 'worker.tool', id: 'c6', taskId: TASK, workerId: WORKER, name: 'Read', input: { file_path: 'a.ts' }, parent: null, seq: 6, at: at + 6, repo: '' },
    { type: 'goal.dropped', goalId: 'g2', reason: 'stopped by you', seq: 7, at: at + 7, repo: '' },
  ];

  it('replaces them whole, keeps each goal its own, and holds them through the plan, its approval and its end', () => {
    const w = events.reduce(reduceWatched, emptyWatched);
    expect(w.owners).toEqual({ g1: settled, g2: 'a goal of its own' });
    expect(w.goals?.['g1']).toBeUndefined();
  });

  it('reads the same back from the store as it did live, and an unchanged word is the same screen', () => {
    const live = events.reduce(reduceWatched, emptyWatched);
    const replayed = [...events].reduce(reduceWatched, { ...emptyWatched });
    expect(replayed.owners).toEqual(live.owners);
    expect(reduceWatched(live, owner('g1', settled, 8))).toBe(live);
  });
});
