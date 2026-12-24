// The pinned footer states measured facts; only its glyph moves, and motion-off freezes it.
import { describe, expect, it } from 'vitest';
import { asStamped, type Stamped } from '../../core/events.js';
import { frameInput, paneInputOf, workerStarted } from '../../evals/frame-fixture.js';
import { cellsWide } from '../paint/lay.js';
import { star } from '../paint/living.js';
import type { Cell } from '../paint/model.js';
import { statusRow, type StatusInput } from './status-row.js';
import { ownPane } from './cockpit-own.js';

const TASK = '58';
const WORKER_ID = 'w-58';
const at = 1_757_000_000_000;
const started = workerStarted({ taskId: TASK, workerId: WORKER_ID, at });

const call = (id: string, name: string, input: unknown, seq: number): Stamped => asStamped({ type: 'worker.tool', id, taskId: TASK, workerId: WORKER_ID, name, input, parent: null }, { seq, at: at + seq, repo: '' });
const gave = (id: string, seq: number): Stamped => asStamped({ type: 'worker.result', taskId: TASK, workerId: WORKER_ID, id, tail: 'ok', ok: true, lines: ['ok'] }, { seq, at: at + seq, repo: '' });

const input = (events: readonly Stamped[], over: Partial<StatusInput> = {}): StatusInput => ({ ...paneInputOf({ events, taskId: TASK, at, to: 120 }), ...over });
const text = (cells: readonly Cell[]): string => cells.map((cell) => cell.text).join('');
const row = (events: readonly Stamped[], over: Partial<StatusInput> = {}): string => text(statusRow(input(events, over)));

const live = (type: 'worker.thinking' | 'worker.delta', seq: number): Stamped => asStamped(type === 'worker.delta' ? { type, taskId: TASK, workerId: WORKER_ID, text: 'The budget' } : { type, taskId: TASK, workerId: WORKER_ID, subject: 'the budget', ended: false }, { seq, at: at + seq, repo: '' });

describe('the status row', () => {
  // Changed on purpose (the owner, 2026-10-21: "ugly 'running' and 'checking' only"): the row said `running` through
  // every call. It says what the worker is doing now in its timeline's words — and, changed again on purpose (the owner,
  // 2026-10-22: "looks dead"), as the live line of the reference CLIs: the step lit, `Reading a.ts…`, what it cost dim in
  // brackets, and between calls the chat's own words for that wait (`reading the result`, then thinking).
  it('says the call the worker waits on in its row’s words, with the clock, and reads the answer once it came', () => {
    expect(row(started)).toMatch(/^. Thinking… \(0m05s/u);
    expect(row([...started, call('r1', 'Read', { file_path: 'src/a.ts' }, 3)])).toMatch(/^. Reading a\.ts… \(0m05s/u);
    expect(row([...started, call('b1', 'Bash', { command: 'npm test' }, 3)])).toMatch(/^. Running tests… \(0m05s/u);
    expect(row([...started, call('b1', 'Bash', { command: 'npm test' }, 3), gave('b1', 4)])).toMatch(/^. Reading the result… \(0m05s/u);
    const pass = call('x1', 'command', { command: '/bin/zsh -lc "pwd; sed -n 1,40p scripts/near.mts; rg -n BUDGET_MS scripts"', commandActions: [{ type: 'read', path: 'scripts/near.mts', name: 'near.mts' }, { type: 'search', query: 'BUDGET_MS', path: 'scripts' }] }, 3);
    expect(row([...started, pass])).toMatch(/^. Reading near\.mts · searching for BUDGET_MS in scripts… \(0m05s/u);
  });

  it('says thinking while a stretch is open, writing while words come, whichever began last, and never the check', () => {
    const read = call('r1', 'Read', { file_path: 'src/a.ts' }, 3);
    expect(row([...started, read, live('worker.thinking', 4)])).toMatch(/^. Thinking… \(0m05s/u);
    expect(row([...started, live('worker.delta', 3)])).toMatch(/^. Writing… \(0m05s/u);
    expect(row([...started, live('worker.delta', 2), read])).toMatch(/^. Reading a\.ts… /u);
    const red = asStamped({ type: 'task.progress', taskId: TASK, check: 'npm test', ok: false, ms: 52, runs: 1 }, { seq: 4, at: at + 4, repo: '' });
    expect(row([...started, red])).toMatch(/^. Thinking… \(0m05s/u);
  });

  // The owner, 2026-10-23 ("everything should look alive"): the call the model is writing is said from its first byte in
  // the words of the row it becomes, its lines counted beside the clock, and nothing jumps when it lands; a thought's
  // estimate counts up beside the clock as the chat's row counts it.
  it('says the call being written as its row will, with its lines, and a thought’s estimate counting up', () => {
    const writing = (seq: number, input: Readonly<Record<string, string>>, lines: number): Stamped => asStamped({ type: 'worker.calling', taskId: TASK, workerId: WORKER_ID, callId: 'w1', name: 'Write', input, lines }, { seq, at: at + seq, repo: '' });
    const named = writing(4, { file_path: '/repo/notes.md' }, 87);
    expect(row([...started, writing(3, {}, 0)])).toMatch(/^. Changing… \(0m05s\)/u);
    expect(row([...started, named])).toMatch(/^. Changing notes\.md… \(0m05s · 87 lines\)/u);
    expect(row([...started, named, call('w1', 'Write', { file_path: '/repo/notes.md', content: 'a\n' }, 5)])).toMatch(/^. Changing notes\.md… \(0m05s\)/u);
    const thought = (seq: number, tokens: number): Stamped => asStamped({ type: 'worker.thinking', taskId: TASK, workerId: WORKER_ID, subject: '', ended: false, tokens }, { seq, at: at + seq, repo: '' });
    expect(row([...started, thought(3, 0), thought(4, 1200)])).toMatch(/^. Thinking… \(0m05s · 1\.2k tokens\)/u);
  });

  // Live, 2026-11-27: `Reading the result…`, `Changing…`, `Changing soak.sh…` within a second. A call that has just
  // opened and has no file or command yet leaves the line as it stood; past a second it says its action alone.
  it('keeps what it said for the moment a call opens nameless, then says the call', () => {
    const opened = (ms: number, input: Readonly<Record<string, string>>): Stamped => asStamped({ type: 'worker.calling', taskId: TASK, workerId: WORKER_ID, callId: 'w1', name: 'Write', input, lines: 0 }, { seq: 9, at: at + ms, repo: '' });
    const answered = [...started, call('b1', 'Bash', { command: 'npm test' }, 3), gave('b1', 4)];
    expect(row([...answered, opened(4600, {})])).toMatch(/^. Reading the result… /u);
    expect(row([...answered, opened(4600, { file_path: '/repo/soak.sh' })])).toMatch(/^. Changing soak\.sh… /u);
    expect(row([...answered, opened(3900, {})])).toMatch(/^. Changing… /u);
  });

  // Live, 2026-11-27: `Thinking…` flashed between a worker's done card and Briefy's checks.
  it('says the hand-over once the report is in: nothing thinks then', () => {
    const report = asStamped({ type: 'worker.tool', id: 'r9', taskId: TASK, workerId: WORKER_ID, name: 'StructuredOutput', input: { summary: 'soak script added', changes: [] }, parent: null }, { seq: 3, at: at + 3, repo: '' });
    expect(row([...started, report])).toMatch(/^. Handing in its work… \(0m05s/u);
  });

  // Live, 2026-11-27: a review wrote its verdict for 14 s under `Running…`, the word for a tool with no name of ours.
  it('says a report being written as that, never as a tool that runs', () => {
    const reporting = asStamped({ type: 'worker.calling', taskId: TASK, workerId: WORKER_ID, callId: 'r9', name: 'StructuredOutput', input: {}, lines: 0 }, { seq: 3, at: at + 3, repo: '' });
    expect(row([...started, reporting])).toMatch(/^. Writing the report… \(0m05s\)/u);
  });

  // Live, 2026-11-27: `Running cat…` on the live line, over a row that said `Reading…`.
  it('says a command that only looks as the looking it is', () => {
    expect(row([...started, call('b1', 'Bash', { command: 'cat cart.js cart.test.js; ls' }, 3)])).toMatch(/^. Reading 2 files, listing the repo… \(0m05s/u);
    expect(row([...started, call('b1', 'Bash', { command: 'rg -n "owing" src | head -5' }, 3)])).toMatch(/^. Searching for "owing"… \(0m05s/u);
  });

  it('keeps a multiline command off the quiet footer and on one hover line', () => {
    const events = [...started, call('b1', 'Bash', { command: `npm test\n\t-- src/${'a'.repeat(90)}.test.ts` }, 3)];
    const i = input(events);
    const hovered = i.watched.calls[TASK]?.[0];
    if (hovered === undefined) throw new Error('missing command');
    expect(hovered.subject).toBe(`npm test -- src/${'a'.repeat(90)}.test.ts`);
    expect(row(events)).toMatch(/^. Running tests… \(0m05s/u);
    expect(text(statusRow({ ...i, hovered }))).toContain('bash npm test -- src/');
    expect(`${row(events)}${text(statusRow({ ...i, hovered }))}`).not.toMatch(/[\n\t]/u);
  });

  // Every worker's stream opens with a line of its setup shown plainly. Read as a call never answered, it was what the row
  // said between calls for the whole task, and a silence was never told while it stood.
  it('waits on no output shown plainly, and tells a silence with one on the timeline', () => {
    const setup = asStamped({ type: 'worker.unmodeled', taskId: TASK, workerId: WORKER_ID, kind: 'setup', text: 'your skills left out: docs' }, { seq: 2, at: at + 2, repo: '' });
    const between = [...started, setup, call('b1', 'Bash', { command: 'npm test' }, 3), gave('b1', 4)];
    expect(row(between)).toMatch(/^. Reading the result… \(0m05s/u);
    const mute = [...between, live('worker.thinking', 5)];
    expect(row(mute, { now: at + 200_000 })).toMatch(/^. Thinking… .*quiet 3m20s/u);
  });

  // A worker 24 minutes in read `Thinking… (24m05s)` over a thought seconds old: the clock was the task's.
  it('says how long the step has run beside how long the task has, past the first minute', () => {
    const MIN = 60_000;
    const until = call('b1', 'Bash', { command: 'until done; do sleep 5; done' }, 14 * MIN);
    expect(row([...started, until], { now: at + 24 * MIN })).toMatch(/^. Running until… \(10m\d\ds · 24m00s in all/u);
    const thought = live('worker.thinking', 24 * MIN - 7000);
    expect(row([...started, until, gave('b1', 23 * MIN), thought], { now: at + 24 * MIN })).toMatch(/^. Thinking… \(7s · 24m00s in all/u);
    // The row of the call above the line says its clock already: this one is named, from the first second.
    expect(row([...started, until], { now: at + 24 * MIN, rowSays: true })).toMatch(/^. 24m00s in all/u);
    expect(row([...started, call('b2', 'Bash', { command: 'npm run build' }, 3)], { rowSays: true })).toMatch(/^. 0m05s in all/u);
  });

  it('says a command being written as written, never as running, with its lines', () => {
    const written = (name: string, lines: number): Stamped => asStamped({ type: 'worker.calling', taskId: TASK, workerId: WORKER_ID, callId: 'b1', name, input: {}, lines }, { seq: 3, at: at + 3, repo: '' });
    expect(row([...started, written('Bash', 40)])).toMatch(/^. Writing a command… \(0m05s · 40 lines\)/u);
    expect(row([...started, written('mcp__x__run', 2)])).toMatch(/^. Writing a tool call… \(0m05s · 2 lines\)/u);
  });

  it('waits on nothing once a background call has launched, and never says its command', () => {
    const launched = row([...started, call('b1', 'Bash', { command: 'sleep 60', run_in_background: true }, 3), gave('b1', 4)]);
    expect(launched).toMatch(/^. Thinking… \(0m05s/u);
    expect(launched).not.toContain('sleep 60');
  });

  // Task row 102, a filmed demo: the `#g3` tab drew `✳ thinking 0m00s 0k`, frozen, beside its own `Merge? [m]`.
  it('names planned work from retained asks or its tasks and keeps its task counts and identity', () => {
    // Only the daemon makes a row (`ui/tree.ts filed`, 2026-12-09): the plan's second task is filed, as its first was.
    const second = asStamped({ type: 'task.created', taskId: '59', brief: 'cover the retry path with a test', compiled: null }, { seq: 8, at, repo: '' });
    const goal = [...started, second, asStamped({ type: 'goal.approved', goalId: 'g3', taskIds: [TASK, '59'] }, { seq: 9, at, repo: '' })];
    const names = { g3: 'Fix retry handling' };
    const i = input(goal, { taskId: 'g3', names });
    expect(text(statusRow(i))).toBe('Fix retry handling · 1 running · 1 queued');
    expect(row(goal, { taskId: 'g3' })).toBe('put the limiter on the retry path · 1 running · 1 queued');
    const task = i.tree.tasks[TASK];
    if (task === undefined) throw new Error('missing task');
    const named = { ...i.tree, tasks: { ...i.tree.tasks, [TASK]: { ...task, name: 'Retry recovery' } } };
    expect(row(goal, { taskId: 'g3', tree: named })).toBe('Retry recovery · 1 running · 1 queued');
    // The sixth walk, 2026-11-29: a review of one of its tasks is no task of its own, as its report counts them.
    const reviewed = { ...named, tasks: { ...named.tasks, r1: { ...task, taskId: 'r1', name: '', reviewOf: TASK, state: 'done' as const } } };
    expect(row(goal, { taskId: 'g3', tree: reviewed })).toBe('Retry recovery · 1 running · 1 queued');
    expect(row([], { taskId: 'g4' })).toBe('planned work');
    expect(row([], { taskId: 'g4', names: { g4: 'Restore uploads' } })).toBe('Restore uploads');
    const f = frameInput();
    const held = { ...f, live: { ...f.live, tree: i.tree }, conversation: { ...f.conversation, screen: { ...f.conversation.screen, names } } };
    for (const to of [30, 80, 160]) {
      const pane = ownPane(held, 'g3', { to, focused: true });
      expect(text(pane.living)).toBe('Fix retry handling · 1 running · 1 queued');
      expect(pane.living.map((cell) => cell.ink)).toEqual(['t3', 't4']);
    }
    const title = 'Keep retry handling and recovery consistent across every client while preserving the complete final sentinel';
    const renamed = { ...held, conversation: { ...held.conversation, screen: { ...held.conversation.screen, names: { g3: title } } } };
    // A title is a label of at most 72 cells, its cut marked (`work-title.ts`); the counts and their
    // inks stay whole.
    expect(text(ownPane(renamed, 'g3', { to: 30, focused: true }).living)).toBe('Keep retry handling and recovery consistent across every client while… · 1 running · 1 queued');
  });

  it('says the latest of simultaneous calls', () => {
    const three = [...started, call('r1', 'Read', { file_path: 'a' }, 3), call('r2', 'Read', { file_path: 'b' }, 4), call('r3', 'Read', { file_path: 'c' }, 5)];
    expect(row(three)).toMatch(/^. Reading c… /u);
    const mixed = [...started, call('r1', 'Read', { file_path: 'a' }, 3), call('g1', 'Grep', { pattern: 'x' }, 4)];
    expect(row(mixed)).toMatch(/^. Searching for x… /u);
  });

  // Changed on purpose (the owner, 2026-10-23: the pane's star "lagging" — it rested half a second at each end with nothing
  // else on its row moving; measured 514 ms still against the reference CLI's 230 ms): the step wears the light the chat's
  // row does, so between the star's steps a column of its words moves. The words themselves stay.
  it('breathes the glyph and sweeps a light along the step, and holds still when motion is off', () => {
    const a = statusRow(input(started, { now: at + 5_000 }));
    const b = statusRow(input(started, { now: at + 5_400 }));
    expect(text(a).slice(1)).toBe(text(b).slice(1));
    expect(text(a)).not.toBe(text(b));
    // Drawn every living step for two seconds, the row is never the same two steps running — the reference CLI's row was
    // still at most 230 ms (measured on a real terminal, 2026-10-23); the star alone left it still for 514.
    const looks = Array.from({ length: 21 }, (_, n) => statusRow(input(started, { now: at + 5_000 + n * 100 })).map((cell) => `${cell.ink}:${cell.text}`).join(' '));
    expect(looks.filter((look, n) => n > 0 && look === looks[n - 1])).toEqual([]);
    const stillA = statusRow(input(started, { still: true, now: at + 5_000 }));
    const stillB = statusRow(input(started, { still: true, now: at + 5_125 }));
    expect(stillA).toEqual(stillB);
    expect(text(stillA).startsWith(star(-1))).toBe(true);
  });

  // Changed on purpose (the owner, 2026-10-22, of the pane's foot: "a fixed dynamic footer"): the hint named where the
  // row's menu is, the same words on every frame. No key reaches a worker (`keymap-quit.ts ctrlC`), so the live line
  // carries no hint at all, whatever the pane hands in.
  it('carries no fixed hint on the live line', () => {
    const out = [...started, asStamped({ type: 'worker.subagents', taskId: TASK, workerId: WORKER_ID, running: 2 }, { seq: 3, at: at + 3, repo: '' })];
    expect(row(out, { hint: 'its row\'s menu pauses it' })).not.toContain('menu');
    expect(row(out, { hint: 'its row\'s menu pauses it' })).toMatch(/^. Thinking… \(0m05s\)/u);
  });

  it('is the waiting row while a card is open, and the ended row once the task stopped', () => {
    const waiting = statusRow(input(started, { waiting: 'run the migration?' }));
    expect(text(waiting)).toMatch(/^◉ waiting on you · run the migration\? +0m05s$/u);
    expect(waiting[0]).toEqual({ ink: 'fail', text: '◉' });
    expect(cellsWide(waiting)).toBe(120);
    expect(statusRow(input(started, { waiting: 'run the migration?', now: at + 5_400 }))).toEqual(waiting);
    const done: Stamped = asStamped({ type: 'task.done', taskId: TASK, summary: 'done', confidence: 1, workerId: WORKER_ID, kept: { facts: 0, decisions: 0 }, branch: 'b', firstDone: false, reviewOf: null }, { seq: 9, at: at + 3_000, repo: '' });
    // Nothing measured, nothing said after the clock (task row 107): not `done · 0m03s ·` on a dot.
    expect(row([...started, done]).trimEnd()).toBe('done · 0m03s');
    // A stop you made reads as its row reads it, `stopped` (task row 113): the owner's pane said `failed · 2h29m`.
    const stopped: Stamped = asStamped({ type: 'task.failed', taskId: TASK, message: 'killed by you: removed from the crew' }, { seq: 9, at: at + 3_000, repo: '' });
    expect(row([...started, stopped]).trimEnd()).toBe('stopped · 0m03s');
    // A pause opens on its glyph (the design, 2026-10-22).
    const paused: Stamped = asStamped({ type: 'task.paused', taskId: TASK, why: 'paused by you', lift: '/resume 58' }, { seq: 9, at: at + 3_000, repo: '' });
    expect(row([...started, paused])).toMatch(/^‖ /u);
  });

  // The design, 2026-10-22 (the reference CLI's stall drift): silence shows — amber after half a minute of nothing, red
  // past a minute, `quiet 45s` in the brackets — and never while a call runs, which the worker is waiting on.
  it('goes amber after 30 s of silence and red past a minute, and never while a call is out', () => {
    const answered = [...started, call('b1', 'Bash', { command: 'npm test' }, 3), gave('b1', 4)];
    const at45 = statusRow(input(answered, { now: at + 45_000 }));
    expect(text(at45)).toMatch(/· quiet 44s\)/u);
    expect([at45[0]?.ink, at45.find((cell) => cell.text.startsWith('quiet'))?.ink]).toEqual(['warn', 'warn']);
    expect(statusRow(input(answered, { now: at + 90_000 }))[0]?.ink).toBe('fail');
    expect(statusRow(input(answered, { now: at + 20_000 }))[0]?.ink).toBe('accent');
    // A test run two minutes long is the worker waiting on its call, not gone quiet.
    const running = statusRow(input([...started, call('b1', 'Bash', { command: 'npm test' }, 3)], { now: at + 120_000 }));
    expect([running[0]?.ink, text(running).includes('quiet')]).toEqual(['accent', false]);
    // A front that says nothing while it writes a change (Codex's app-server: 65–74 s, measured 2026-10-23) stays amber
    // through it, and goes red only past three minutes — red at a minute called a working worker stuck.
    const onCodex = answered.map((e) => (e.type === 'task.started' ? { ...e, adapter: 'codex-native' } : e));
    expect(statusRow(input(onCodex, { now: at + 90_000 }))[0]?.ink).toBe('warn');
    expect(statusRow(input(onCodex, { now: at + 200_000 }))[0]?.ink).toBe('fail');
  });
});
