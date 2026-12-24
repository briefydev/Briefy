// P1 accept 1 — **one composer, by construction.** The second pass moved Briefy's composer and action bar to
// the foot of the work area, and the worker pane still showed the vendor's own `❯` box and two status lines:
// ours, injected through the vendor's status-line setting, and the vendor's own mode hint under it. The setting
// adds a line; it does not replace one.
//
// The fix is not to crop the picture — cropping reads it to decide, differs per vendor, and hides the very line
// you want to see. The worker runs headless, so there **is** no picture: what the pane draws is Briefy's own
// rendering of the stream, and no vendor chrome can appear in it because none of it ever reaches the client.
//
// Each case here fails on a one-line revert of the fix it is about.
import { describe, expect, it } from 'vitest';
import type { Stamped } from '../../core/events.js';
import { cockpitFrom } from './cockpit-live.js';
import { cockpitScreen } from './cockpit.js';
import { paneOnWorker, rowTexts } from '../../evals/frame-fixture.js';
import { HUES, huesOf } from '../hue.js';
import { streamPane, type StreamPane } from './stream-pane.js';
import { GLYPHS } from './parts.js';

const TASK = '58';
const WORKER = 'w-58';
const at = 1_757_000_000_000;
const TOOL = 'toolu_01';

/** A worker part-way through a turn: one call, and the one line its answer came back as. */
const STREAM: readonly Stamped[] = [
  { type: 'task.created', taskId: TASK, brief: 'put the limiter on the retry path', compiled: null, seq: 1, at, repo: '' },
  { type: 'task.started', taskId: TASK, workerId: WORKER, adapter: 'raw-openai', cwd: '/w', rulesHash: '', cardHash: '', reason: '', light: false, seq: 2, at, repo: '' },
  { type: 'worker.tool', id: TOOL, taskId: TASK, workerId: WORKER, name: 'Bash', input: { command: 'npm run check' }, parent: null, seq: 3, at: at + 1, repo: '' },
  { type: 'worker.result', taskId: TASK, workerId: WORKER, id: TOOL, tail: '874 tests / 160 files passed', ok: true, lines: ['874 tests / 160 files passed'], seq: 4, at: at + 2, repo: '' },
];

/** The cockpit with one pane on that worker, and no vendor screen anywhere — which is every worker now, until
 *  somebody presses `^A a`. */
const frameOn = (events: readonly Stamped[] = STREAM) => paneOnWorker({ events, taskId: TASK, now: at + 5_000 });

const drawn = (events?: readonly Stamped[]): readonly string[] => rowTexts(cockpitScreen(cockpitFrom(frameOn(events))));

/** What the **pane** holds, which is the thing under test: `❯` is Briefy's own composer glyph as well as the
 *  vendor's, and it belongs on the strip — a check over the whole frame would be asserting the wrong thing.
 *  The rows, and then the living row the pane pins at its foot: together they are what the box shows. */
const paneRows = (events?: readonly Stamped[]): string =>
  cockpitFrom(frameOn(events))
    .panes.flatMap((pane) => [...pane.lines.slice(0, pane.lines.length), ...(pane.living === undefined ? [] : [pane.living])].map((line) => line.map((cell) => cell.text).join('')))
    .join('\n');

describe('a worker pane, with the worker running headless', () => {
  it('reuses the current layout and releases obsolete widths and fold combinations', () => {
    const frame = frameOn();
    const input: StreamPane = { tree: frame.live.tree, watched: frame.watched, taskId: TASK, now: at, waiting: null, still: true, to: 100, folds: { [`${TASK}:${TOOL}:command`]: true } };
    const cells = (o: Partial<StreamPane> = {}) => streamPane({ ...input, ...o }).rows.find((row) => row.some((cell) => cell.text.includes('npm run check')));
    const first = cells();
    expect(first?.map((cell) => cell.text).join('')).toContain('npm run check');
    expect(cells()).toBe(first);
    cells({ to: 101 });
    expect(cells()).toBe(first);
    for (let to = 101; to <= 140; to += 1) cells({ to, details: true, folds: { [`${TASK}:turn:${String(to)}`]: true } });
    const rebuilt = cells();
    expect(rebuilt).toEqual(first);
    expect(rebuilt).not.toBe(first);
    expect(cells()).toBe(rebuilt);
  });

  it.each([['running', STREAM], ['finished', [...STREAM, { type: 'task.failed', taskId: TASK, message: 'held', seq: 7, at: at + 4_000, repo: '' } satisfies Stamped]]] as const)('scrolls a %s worker’s pane without reading one command of its timeline again', (_state, events) => {
    const frame = frameOn(events);
    let read = 0;
    const calls = (frame.watched.calls[TASK] ?? []).map((s) => new Proxy(s, { get: (seen, key, self): unknown => { if (key === 'command') read += 1; return Reflect.get(seen, key, self); } }));
    const input: StreamPane = { tree: frame.live.tree, watched: { ...frame.watched, calls: { ...frame.watched.calls, [TASK]: calls } }, taskId: TASK, now: at + 5_000, waiting: null, still: true, to: 100, details: true };
    const first = streamPane(input);
    expect(read).toBeGreaterThan(0);
    read = 0;
    for (let back = 1; back <= 50; back += 1) expect(streamPane({ ...input, back }).rows).toEqual(first.rows);
    expect(read).toBe(0);
  });

  it('draws Briefy’s own rendering: the call, and the line its answer came back as', () => {
    // The dot says how it ended (the design, 2026-10-22): no `✓` on the row's words.
    expect(paneRows()).toContain('Ran checks ▸');
    expect(paneRows()).toContain('874 tests / 160 files passed');
  });

  // The owner, 2026-10-23 ("everything should look alive"; the reference CLI's running command shows its last five
  // lines): a running call's latest output is drawn under it until its answer replaces it.
  it('draws a running call’s last lines under it, and its answer in their place once it comes', () => {
    const running = STREAM.slice(0, 3);
    const lines = Array.from({ length: 7 }, (_, n) => `ok ${String(n + 1)} of 874`);
    const progress: Stamped = { type: 'worker.progress', taskId: TASK, workerId: WORKER, id: TOOL, lines, seq: 4, at: at + 2, repo: '' };
    const live = paneRows([...running, progress]);
    expect(live).toContain(`${GLYPHS.result}  ok 3 of 874`);
    expect(live).toContain('ok 7 of 874');
    expect(live).not.toContain('ok 2 of 874');
    const answer: Stamped = { type: 'worker.result', taskId: TASK, workerId: WORKER, id: TOOL, tail: '874 tests / 160 files passed', ok: true, lines: ['874 tests / 160 files passed'], seq: 5, at: at + 3, repo: '' };
    const done = paneRows([...running, progress, answer]);
    expect(done).toContain('874 tests / 160 files passed');
    expect(done).not.toContain('ok 7 of 874');
  });

  it('has no vendor chrome in it at all — no `❯` box, no vendor status line', () => {
    const rows = paneRows();
    // The vendor's composer glyph and the two words its own status line ends on. None of them can be here:
    // the daemon never sends a screen for a worker nobody attached to, so there is nothing to draw them from.
    // The only `❯` is the brief's, on the band that opens the pane as its first message (the design, 2026-10-22).
    expect(rows.split('\n').filter((row) => row.includes('❯')).map((row) => row.trim().split(' ').slice(0, 2).join(' '))).toEqual(['❯ put']);
    expect(rows).not.toContain('mode on');
    expect(rows).not.toContain('briefy decides');
  });

  it('leaves exactly one composer on the screen: the dock’s, under the whole pane tree', () => {
    const view = cockpitFrom(frameOn());
    // One dock, one composer — and the pane is not the vendor's, so it keeps Briefy's own column of air. The
    // flag that says "this is a terminal, draw it edge to edge" is off, which is the same fact as "no chrome".
    expect(view.dock?.strip.composer.placeholder).toBeDefined();
    expect(drawn().filter((row) => row.includes(' ❯ ')).length).toBeLessThanOrEqual(1);
    expect(view.panes.find((pane) => pane.lines.length > 0)?.vendor).toBeUndefined();
  });

  it('says what the worker is doing now, with one living glyph and never a bare one (E60)', () => {
    const live = paneRows().split('\n').find((row) => /(?:Thinking|Running|Reading|Writing|Searching|Changing|Editing)[^…]*… \(/u.test(row)) ?? '';
    expect(live).not.toBe('');
    // The elapsed and the spend ride with it: a spinner on its own says nothing about how long or how much.
    expect(live).toMatch(/\d+m\d\ds/u);
  });

  // Design #286 slice 10: a call still running reads its clock off the frame's own now, ticked by the pane over the
  // laid-out rows — and one that has run long in the foreground is still a plain call, never `⇣`.
  it('ticks a running call’s clock frame by frame, with no background mark for a long one', () => {
    const running = STREAM.slice(0, 3);
    const callRow = (now: number): string =>
      cockpitFrom(paneOnWorker({ events: running, taskId: TASK, now }))
        .panes.flatMap((pane) => pane.lines.slice(0, pane.lines.length).map((line) => line.map((cell) => cell.text).join('')))
        .find((line) => line.includes('Running checks ▸')) ?? '';
    expect(callRow(at + 3_001)).toMatch(/Running checks ▸ +3s/u);
    expect(callRow(at + 15_001)).toMatch(/Running checks ▸ +15s/u);
    expect(callRow(at + 15_001)).not.toContain('⇣');
  });

  // The live line said `Running python3…` right under the row that said `Running python3 ▸`. A call in view is said by its
  // row, and the line keeps the clock and the cost; the crew's row, with no row above it, keeps the words.
  describe('says a call that is out once', () => {
    const [created, start] = STREAM;
    if (created === undefined || start === undefined) throw new Error('no task');
    const out = (id: string, name: string, input: unknown, seq: number): Stamped => ({ type: 'worker.tool', id, taskId: TASK, workerId: WORKER, name, input, parent: null, seq, at: at + seq, repo: '' });
    const spent: Stamped = { type: 'worker.usage', taskId: TASK, workerId: WORKER, usage: { input: 1_000, output: 200, cacheRead: 0, cacheWrite: 0 }, contextTokens: 114_000, costUsd: 0, model: null, window: 200_000, seq: 4, at: at + 4, repo: '' };
    const python = [created, start, spent, out('p1', 'Bash', { command: 'python3 build.py' }, 5)];
    const words = (cells: readonly { readonly text: string }[]): string => cells.map((cell) => cell.text).join('');
    const pane = (events: readonly Stamped[], over: Partial<StreamPane> = {}): { readonly rows: string; readonly living: string } => {
      const f = frameOn(events);
      const p = streamPane({ tree: f.live.tree, watched: f.watched, taskId: TASK, now: at + 5_000, waiting: null, still: true, to: 100, ...over });
      return { rows: p.rows.map(words).join('\n'), living: words(p.living) };
    };

    it.each([120, 60, 30])('on its row, and the clock and the cost on the line under it, at width %i', (to) => {
      const p = pane(python, { to });
      expect(p.rows).toContain('Running python3');
      expect(p.living).toMatch(/^\S 0m05s in all · 114k ctx(?: +context .*)?$/u);
    });

    it('for an edit and for a run of looking, whose rows are drawn their own way', () => {
      const edit = pane([created, start, out('e1', 'Edit', { file_path: 'src/a.ts', old_string: 'a', new_string: 'b' }, 5)]);
      expect(edit.rows).toContain('Editing a.ts');
      expect(edit.living).toMatch(/^\S 0m05s in all(?: +context .*)?$/u);
      const looks = [created, start, out('r1', 'Read', { file_path: 'src/a.ts' }, 5), out('g1', 'Grep', { pattern: 'owing' }, 6)];
      expect(pane(looks).rows).toContain('Reading a.ts, searching for "owing"');
      expect(pane(looks).living).toMatch(/^\S 0m05s in all(?: +context .*)?$/u);
      // Opened, the run draws each look on a row of its own, and the one still out is there.
      const opened = pane(looks, { details: true });
      expect(opened.rows).toContain('Searching for owing');
      expect(opened.living).toMatch(/^\S 0m05s in all(?: +context .*)?$/u);
    });

    it('and keeps the words of every step no row says', () => {
      const answer: Stamped = { type: 'worker.result', taskId: TASK, workerId: WORKER, id: 'p1', tail: 'ok', ok: true, lines: ['ok'], seq: 6, at: at + 6, repo: '' };
      expect(pane([...python, answer]).living).toMatch(/^\S Reading the result… \(0m05s · 114k ctx\)/u);
      const thinking: Stamped = { type: 'worker.thinking', taskId: TASK, workerId: WORKER, subject: '', ended: false, tokens: 0, seq: 6, at: at + 6, repo: '' };
      expect(pane([...python, thinking]).living).toMatch(/^\S Thinking… \(0m05s/u);
      const verifying: Stamped = { type: 'task.verifying', taskId: TASK, checks: ['test'], seq: 6, at: at + 6, repo: '' };
      expect(pane([...python, verifying]).living).toMatch(/^\S Verify · test… \(0m05s/u);
    });

    it('on the line again once its row is scrolled out of view', () => {
      const lines = Array.from({ length: 5 }, (_, n) => `built ${String(n + 1)}`);
      const printing: readonly Stamped[] = [...python, { type: 'worker.progress', taskId: TASK, workerId: WORKER, id: 'p1', lines, seq: 6, at: at + 6, repo: '' }];
      // With no next step under the line the pane shows one row more than `room`: the call may be the topmost of them.
      expect(pane(printing, { room: 5 }).living).toMatch(/^\S 0m05s in all/u);
      expect(pane(printing, { room: 4 }).living).toMatch(/^\S Running python3 build\.py… \(0m05s/u);
      expect(pane(python, { room: 1, back: 1 }).living).toMatch(/^\S Running python3 build\.py… \(0m05s/u);
      expect(pane(python, { room: 20, back: 9 }).living).toMatch(/^\S 0m05s/u);
    });

    it('on the whole screen: the crew’s row keeps it, and the pane read back from its end says it on its line', () => {
      const earlier = Array.from({ length: 40 }, (_, n) => [out(`b${String(n)}`, 'Bash', { command: 'npm run build' }, 10 + n * 2), { type: 'worker.result', taskId: TASK, workerId: WORKER, id: `b${String(n)}`, tail: 'ok', ok: true, lines: ['ok'], seq: 11 + n * 2, at: at + 11 + n * 2, repo: '' } satisfies Stamped]).flat();
      const events = [created, start, ...earlier, out('p1', 'Bash', { command: 'python3 build.py' }, 100)];
      const screen = (back: number): readonly string[] => {
        const view = cockpitFrom(paneOnWorker({ events, taskId: TASK, now: at + 5_000, back, diffOff: true }));
        expect(view.sidebar.workers[0]?.label).toBe('Running python3 build.py…');
        return [...view.panes.flatMap((p) => (p.living === undefined ? [] : [words(p.living)])), rowTexts(cockpitScreen(view)).join('\n')];
      };
      const [line, drawn] = screen(0);
      expect(line).toMatch(/^\S 0m05s/u);
      expect(drawn).toMatch(/Running python3 build\.py ▸/u);
      const [readBack, above] = screen(20);
      expect(readBack).toMatch(/^\S Running python3 build\.py… \(0m05s/u);
      expect(above).not.toMatch(/Running python3 build\.py ▸/u);
    });
  });

  it('a worker that has stopped keeps what it did, and says it has stopped', () => {
    const ended: readonly Stamped[] = [...STREAM, { type: 'task.done', taskId: TASK, summary: 'done', confidence: 1, workerId: WORKER, kept: { facts: 0, decisions: 0 }, branch: 'b', firstDone: false, reviewOf: null, seq: 5, at: at + 3, repo: '' }];
    // The owner, 2026-10-22: a finished task reads as its answer, its work folded to one line under it.
    const rows = paneRows(ended);
    expect(rows).toMatch(/✔ Done in \d+m\d\ds/u);
    expect(rows).toContain('▸ 1 call');
    expect(rows).not.toContain('Ran checks ▸');
    expect(rows).toContain('done');
    expect(rows).not.toContain('its terminal is not up');
  });

  // The owner, 2026-10-21: a worker's words showed only once a whole sentence, or a whole Codex message, had ended.
  it('draws the words being written, once, until a sentence says them or the task ends', () => {
    const writing: Stamped = { type: 'worker.delta', taskId: TASK, workerId: WORKER, text: 'Checking the limit', seq: 5, at: at + 3, repo: '' };
    expect(paneRows([...STREAM, writing])).toContain('Checking the limit');
    const said: Stamped = { type: 'worker.text', taskId: TASK, workerId: WORKER, text: 'Checking the limit now. ', seq: 6, at: at + 4, repo: '' };
    expect(paneRows([...STREAM, writing, said]).split('Checking the limit')).toHaveLength(2);
    const more: Stamped = { type: 'worker.delta', taskId: TASK, workerId: WORKER, text: 'Then the retry', seq: 7, at: at + 4, repo: '' };
    const runOn = paneRows([...STREAM, writing, said, more]).split('\n');
    // Changed on purpose (2026-11-27): its prose runs on in the note it continues, on the row the sentence said ended
    // on — where it will stand once it lands. It stood a row lower, and went back up when its own sentence landed.
    expect(runOn.filter((row) => row.includes('Checking the limit now. Then the retry'))).toHaveLength(1);
    const landed: Stamped = { type: 'worker.text', taskId: TASK, workerId: WORKER, text: 'Then the retry. ', seq: 8, at: at + 5, repo: '' };
    const settled = paneRows([...STREAM, writing, said, more, landed]).split('\n');
    expect(settled.findIndex((row) => row.includes('Then the retry'))).toBe(runOn.findIndex((row) => row.includes('Then the retry')));
  });

  // Live, 2026-11-27: `⏺ Accept:` landed as a sentence, the words after it were written a row under it, and the two
  // closed up to `⏺ Accept: WHEN scripts/soak.sh runs…` when they landed. A long note keeps every row above its last.
  it('carries a note’s last row on with the words being written, and moves no row above it', () => {
    const long = `${'The limiter wraps the retry path and the budget is read once per call. '.repeat(3)}Accept:`;
    const said: Stamped = { type: 'worker.text', taskId: TASK, workerId: WORKER, text: long, seq: 5, at: at + 3, repo: '' };
    const before = paneRows([...STREAM, said]).split('\n');
    const writing: Stamped = { type: 'worker.delta', taskId: TASK, workerId: WORKER, text: 'WHEN a retry is made', seq: 6, at: at + 4, repo: '' };
    const during = paneRows([...STREAM, said, writing]).split('\n');
    const last = before.findIndex((row) => row.includes('Accept:'));
    expect(during[last]).toContain('Accept: WHEN a retry is made');
    expect(during.slice(0, last)).toEqual(before.slice(0, last));
    const ended: Stamped = { type: 'task.done', taskId: TASK, summary: 'done', confidence: 1, workerId: WORKER, kept: { facts: 0, decisions: 0 }, branch: 'b', firstDone: false, reviewOf: null, seq: 6, at: at + 4, repo: '' };
    expect(paneRows([...STREAM, writing, ended])).not.toContain('Checking the limit');
  });

  // The owner, 2026-10-22: `the bare \`.cursor/rules\` file` showed its backticks — the worker's words were wrapped plain.
  it('draws the worker’s words as the chat draws its reply: a code span styled, never its marks', () => {
    const said: Stamped = { type: 'worker.text', taskId: TASK, workerId: WORKER, text: 'The bare `.cursor/rules` file is **not** reported. ', seq: 6, at: at + 4, repo: '' };
    const rows = paneRows([...STREAM, said]);
    expect(rows).toContain('.cursor/rules');
    expect(rows).not.toMatch(/[`*]/u);
  });

  // P14: a task's own tab on a two-core box read `waiting for a slot · 0:00 · 0` and never what the slot was
  // waiting on. The pane says the row's reason, as the daemon wrote it and the open client received it.
  it('a task that has not started says what holds it, not a clock and a spend it has not got', () => {
    const created = STREAM[0];
    if (created === undefined) throw new Error('no task');
    const queued: readonly Stamped[] = [created, { type: 'task.alert', taskId: TASK, kind: 'no-start', detail: 'queued · 2nd for a slot · this machine holds 1', seq: 2, at, repo: '' }];
    expect(paneRows(queued).split('\n').at(-1)?.trim()).toBe('queued · 2nd for a slot · this machine holds 1');
  });

  // T18 row 8: the pane's title wears its worker's hue — the same worker, the same colour, on every surface.
  it('titles the pane in its worker’s own hue', () => {
    const view = cockpitFrom(frameOn());
    const pane = view.panes.find((p) => p.title === `#${TASK}`);
    expect(pane?.hue).toBe(huesOf([WORKER])[WORKER]);
    expect(HUES).toContain(pane?.hue);
    const title = rowTexts(cockpitScreen(view)).find((row) => row.includes(`#${TASK}`)) ?? '';
    expect(title).toContain(`#${TASK}`);
    // The tab strip names the tab by what it shows too (task row 105), so the title is one of the cells that say it.
    expect(cockpitScreen(view).rows.flatMap((r) => r.cells).filter((cell) => cell.text.includes(`#${TASK}`)).map((cell) => cell.ink)).toContain(pane?.hue);
    // A pane on no worker has none.
    expect(view.panes.find((p) => p.title === 'no worker')?.hue).toBeUndefined();
  });
});

// The design, 2026-10-22: the pane opens on what the worker was asked, on its band, and its plan as one row; the line
// under the live line says the plan's next step; a closing report is the done card.
describe('the head of a worker pane, and its foot', () => {
  const plan: Stamped = { type: 'worker.tool', id: 'p1', taskId: TASK, workerId: WORKER, name: 'TodoWrite', input: { todos: [{ content: 'read the fetcher', status: 'completed' }, { content: 'add the cursor', status: 'in_progress' }, { content: 'test it', status: 'pending' }] }, parent: null, seq: 5, at: at + 3, repo: '' };
  const pane = (over: Partial<StreamPane> = {}, events: readonly Stamped[] = [...STREAM, plan]): ReturnType<typeof streamPane> => {
    const f = frameOn(events);
    return streamPane({ tree: f.live.tree, watched: f.watched, taskId: TASK, now: at + 5_000, waiting: null, still: true, to: 100, ...over });
  };
  const text = (row: readonly { readonly text: string }[]): string => row.map((cell) => cell.text).join('');

  // The first-time walk (2026-11-28): `/diff g1` drew `nothing yet` in the goal's pane while two of its tasks worked.
  it('says who does a goal’s work in its pane — each task and where it stands — and `nothing yet` only where none is known', () => {
    const second: Stamped = { type: 'task.created', taskId: '59', brief: 'export the links as csv', compiled: null, seq: 20, at, repo: '' };
    const planned: Stamped = { type: 'goal.approved', goalId: 'g1', taskIds: [TASK, '59'], seq: 21, at, repo: '' };
    const said = (events: readonly Stamped[]): readonly string[] => pane({ taskId: 'g1' }, events).rows.map(text);
    expect(said([...STREAM, second, planned])).toEqual(['g1 runs no worker of its own: its tasks do the work', `#${TASK} running · put the limiter on the retry path`, '#59 queued · export the links as csv']);
    expect(said(STREAM)).toEqual(['nothing yet']);
  });

  it('opens on the brief, on the raised band across the pane, with `▸ brief` that a press opens', () => {
    const p = pane();
    expect(text(p.rows[0] ?? [])).toMatch(/^ ❯ put the limiter on the retry path +▸ brief +$/u);
    expect((p.rows[0] ?? []).every((cell) => cell.surface === 'raise')).toBe(true);
    expect(p.hits[0]).toEqual({ kind: 'call', id: 'brief', open: false, next: true });
    expect(text(pane({ folds: { [`${TASK}:brief`]: true } }).rows[0] ?? [])).toContain('▾ brief');
  });

  it('says the plan as one row of steps, and its next step under the live line', () => {
    const p = pane();
    expect(p.rows.map(text)).toContain('✔ read the fetcher   ◼ add the cursor   ◻ test it');
    expect(text(p.next ?? [])).toBe('  ⎿  Next: test it');
    // A plan with no step left to go on to says no next.
    const all: Stamped = { ...plan, seq: 6, input: { todos: [{ content: 'one', status: 'in_progress' }] } };
    expect(pane({}, [...STREAM, plan, all]).next).toBeUndefined();
  });

  it('draws the closing report as the done card: done, how long, the files, its words, its decisions behind a fold', () => {
    const report: Stamped = { type: 'worker.tool', id: 'r1', taskId: TASK, workerId: WORKER, name: 'StructuredOutput', input: { kind: 'report', summary: 'The limiter now guards retries.', changes: [{ path: 'src/a.ts', kind: 'modified', note: 'the guard', added: 4, removed: 1 }], decisions: ['kept the old name'] }, parent: null, seq: 6, at: at + 4, repo: '' };
    const done: Stamped = { type: 'task.done', taskId: TASK, summary: 'done', confidence: 1, workerId: WORKER, kept: { facts: 0, decisions: 0 }, branch: 'b', firstDone: false, reviewOf: null, seq: 7, at: at + 4_000, repo: '' };
    const rows = pane({}, [...STREAM, report, done]).rows.map(text);
    const head = rows.findIndex((r) => r.startsWith('✔ Done in'));
    // The files are git's count of the change, never the report's own (the first-run walk, 2026-11-28: a worker that
    // renamed six files reported sixteen, and the card said so beside a pane that counted nine): none until the row has it.
    expect(rows.slice(head, head + 3)).toEqual(['✔ Done in 0m04s', '  The limiter now guards retries.', '  ▸ decisions (1)']);
    const { tree } = frameOn([...STREAM, report, done]).live, held = tree.tasks[TASK];
    if (held === undefined) throw new Error('no task');
    expect(pane({ tree: { ...tree, tasks: { ...tree.tasks, [TASK]: { ...held, change: { files: 2, added: 9, removed: 3 } } } } }, [...STREAM, report, done]).rows.map(text)).toContain('✔ Done in 0m04s · 2 files +9 −3');
    // 2026-11-27: the work row under it said the time and the files a second time. They are the card's, said once.
    expect(rows.filter((r) => /^[▸▾] \d+ calls?/u.test(r))).toEqual(['▸ 1 call']);
    expect(pane({ folds: { [`${TASK}:report:${WORKER}:decisions`]: true } }, [...STREAM, report, done]).rows.map(text)).toContain('    · kept the old name');
  });

  // The owner, 2026-10-22 (Agent Manager's reader: an exchange is the ask, the work, the answer): a finished task leads
  // with its answer, and its work is one line under it that a press or ctrl+o opens.
  it('reads a finished task as the ask, its answer and its work folded under it', () => {
    const said: Stamped = { type: 'worker.text', taskId: TASK, workerId: WORKER, text: 'All checks pass.', seq: 6, at: at + 3, repo: '' };
    const failed: Stamped = { type: 'task.failed', taskId: TASK, message: 'held: a test did not settle', seq: 7, at: at + 4_000, repo: '' };
    const rows = pane({}, [...STREAM, said, failed]).rows.map(text);
    expect(rows[0]).toMatch(/^ ❯ put the limiter/u);
    expect(rows.filter((r) => r.trim() !== '').slice(1)).toEqual(['✕ Ended in 0m04s', '  ⎿  held: a test did not settle', '  All checks pass.', '▸ 1 call']);
    const open = pane({ folds: { [`${TASK}:work`]: true } }, [...STREAM, said, failed]);
    expect(open.rows.map(text)).toContain('▾ 1 call');
    expect(open.rows.map(text).some((r) => r.includes('Ran checks'))).toBe(true);
    expect(open.hits.find((hit) => hit?.kind === 'call' && hit.id === 'work')).toEqual({ kind: 'call', id: 'work', open: true, next: false });
    expect(pane({ details: true }, [...STREAM, said, failed]).rows.map(text).some((r) => r.includes('Ran checks'))).toBe(true);
  });
});
