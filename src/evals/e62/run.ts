// E62 — screen-reader mode (M13.7, plan §0f, §4a "a mode, not a tier"): the real client mounted with the mode
// on. The mode is announced then the frame holds still · no box drawing, no meters, no colour · a kill says what
// it removed · tables are `header: value` · menus are numbered with a range · a card takes a typed answer ·
// OSC 133 at every turn boundary · the bell on a reply, a card and a slow tool · every glyph has an ASCII twin
// under a non-UTF-8 locale. All of it, or "every terminal is first-class" is not a claim we make.
import { fakeClient, frameInput, settle } from '../frame-fixture.js';
import { DEFAULT_THEME } from '../../core/theme.js';
import { planFrame } from '../../ui/screens/frame.js';
import { restoreTree } from '../../ui/tree.js';
import { keyContext } from '../kit.js';
import type { Stamped } from '../../core/events.js';
import { runClient, type Client } from '../../engine/loop.js';
import { fakeTerm, type FakeTerm } from '../../engine/fake.js';
import type { BoardRow } from '../../core/rpc.js';
import { sleep } from '../../core/time.js';
import { capsOf, type Caps } from '../../ui/caps.js';
import { createLive } from '../../ui/live.js';
import { notify, type Notifier } from '../../ui/notify.js';
import { isAscii } from '../../ui/paint/twins.js';
import { paintRow } from '../../ui/paint/paint.js';
import { screenIds, screenOf } from '../../ui/screens/index.js';
import { allPass, OK_COLUMN, ratio, runEval, sampleOf, sequential, write, type EvalCase, type Sample } from '../kit.js';

type Said = { readonly detail: string };

const QUIET_MS = 3200;
const SLOW_MS = 6000;
const WINDOW = 200_000;
const ANSI_COLOUR = /\u001b\[[0-9;]*m/u;
const BOXES = /[╭╮╰╯┌┐└┘│─━┊▰▱⣀⣄⣤⣦⣶⣷⣿▁▂▃▄▅▆▇█]/u;
const READER: Caps = { depth: '16', mouse: false, links: false, notify: true, reader: true, ascii: false, images: 'none', pointer: false, theme: 'clay' };
const CTRL_W = '\u0017';

const row: BoardRow = { id: '11', at: 0, updatedAt: 0, brief: 'extract the rate limiter', mode: 'implement', state: 'running', workerId: 'w11', adapter: 'raw-openai', model: null, contextTokens: 0, costUsd: 0, checks: '', lastAction: '', checkpoint: null, rulesHash: 'a', cardHash: 'b', summary: '', worktree: '/w', branch: 'briefy/task-11', report: null, goalId: null, dependsOn: null, base: null, reviewOf: null, dismissedAt: 0, room: '', name: '' };

const COLS = 100;
const ROWS = 40;

type Mounted = { readonly app: Client; readonly term: FakeTerm; readonly emit: (e: Stamped) => void; readonly calls: string[]; readonly lastFrame: () => string };

const mount = (board: readonly BoardRow[] = []): Mounted => {
  const { client, emit, calls } = fakeClient(() => null);
  const term = fakeTerm({ cols: COLS, rows: ROWS });
  const app = runClient({ client, candidate: 'fake:model', repo: 'demo', pending: [], fronts: null, board, profile: 'auto-edits', adapters: ['raw-openai'], tail: [], windowTokens: WINDOW, caps: READER }, term);
  return { app, term, emit, calls, lastFrame: () => app.frame().join('\n') };
};

type Verdict = { readonly ok: boolean; readonly detail: string };

/** The frame after the mount, the keys typed one chunk at a time, and the events delivered live. */
const frameAfter = async (o: { readonly board?: readonly BoardRow[]; readonly keys?: readonly string[]; readonly live?: readonly Stamped[] }): Promise<{ readonly frame: string; readonly calls: string[] }> => {
  const m = mount(o.board ?? []);
  await settle();
  for (const e of o.live ?? []) m.emit(e);
  m.app.flush();
  for (const key of o.keys ?? []) {
    m.term.feed(key);
    await settle();
    m.app.flush();
  }
  const frame = m.lastFrame();
  m.app.quit();
  return { frame, calls: m.calls };
};

const announced = async (): Promise<Verdict> => ({ ok: (await frameAfter({})).frame.includes('screen reader mode on'), detail: 'the first frame says the mode is on' });

/** After the announcement the frame holds still: no clock, no spinner, nothing redrawn for three seconds. */
const quiet = async (): Promise<Verdict> => {
  const m = mount([row]);
  await settle();
  m.app.flush();
  const before = m.term.written.length;
  await sleep(QUIET_MS);
  const after = m.term.written.length;
  m.app.quit();
  return { ok: after === before, detail: `${String(after - before)} writes in ${String(QUIET_MS)} ms of silence` };
};

/** The frame, and the plan behind it: Ink's test stdout never carries ANSI, so the colour promise is asserted on the
 *  spans the planner produced — no `color`, `bg` or `dim` on any of them in this mode (R20 review). */
const noBoxes = async (): Promise<Verdict> => {
  const { frame } = await frameAfter({ board: [row] });
  const planned = planFrame(frameInput({ live: { ...frameInput().live, tree: restoreTree([row]) }, ui: { ...keyContext().ui, focus: 'agents' }, glyphs: { ascii: false, reader: true } }));
  const inked = planned.flatMap((r) => r.line).filter((s) => s.color !== undefined || s.bg !== undefined || s.dim !== undefined).length;
  return { ok: !BOXES.test(frame) && !ANSI_COLOUR.test(frame) && inked === 0, detail: `no box drawing or meters on the frame; ${String(inked)} coloured spans in the plan` };
};

const kills = async (): Promise<Verdict> => ({ ok: (await frameAfter({ keys: ['one two', CTRL_W] })).frame.includes('removed: two'), detail: '^W says "removed: two"' });

const tables = async (): Promise<Verdict> => ({ ok: (await frameAfter({ board: [row] })).frame.includes('#11: extract the rate limiter; state: working'), detail: 'a task row reads as header: value' });

const menus = async (): Promise<Verdict> => {
  const { frame } = await frameAfter({ keys: ['/di'] });
  const ok = /menu: \d+ items, 1-\d+/u.test(frame) && frame.includes('1. /diff') && frame.includes('(selected)');
  return { ok, detail: 'the command menu is a numbered list with its range and the selected item named' };
};

const CARD: Stamped = { type: 'permission.request', requestId: 'q1', taskId: '11', workerId: 'w11', tool: 'Bash', what: 'run: npm install', blastRadius: 'writes package.json', reversible: true, input: {}, seq: 1, at: 0 };

const cards = async (): Promise<Verdict> => {
  const said = (await frameAfter({ board: [row], live: [CARD] })).frame.includes('#11 asks');
  const answered = (await frameAfter({ board: [row], live: [CARD], keys: ['y'] })).calls.includes('question.answer');
  return { ok: said && answered, detail: 'the card says how to answer and a typed y answers it' };
};

/** The live reducer wired to a bell and nothing else, in screen-reader mode. */
const liveWith = (bell: Notifier): ((e: Stamped) => void) => createLive({ reduce: { screen: () => undefined, tree: () => undefined, watched: () => undefined }, setExtra: () => undefined, focused: { current: true }, away: () => undefined, bell, reader: true });

/** OSC 133 marks: A before the prompt, C when an answer starts, D when it ends — through the live reducer. */
const osc133 = (): Verdict => {
  const written: string[] = [];
  const bell = notify((s) => {
    written.push(s);
  }, { reader: true });
  const live = liveWith(bell);
  live({ type: 'turn.started', turnId: 't1', kind: 'chat', input: 'hi', seq: 1, at: 0 });
  live({ type: 'turn.done', turnId: 't1', usage: { input: 1, output: 1, cacheRead: 0, cacheWrite: 0 }, ttftMs: 1, totalMs: 2, seq: 2, at: 0 });
  const marks = written.filter((s) => s.includes('133;')).map((s) => s.replace(/\u001b\]133;|\u0007/gu, ''));
  return { ok: JSON.stringify(marks) === JSON.stringify(['C', 'D;0', 'A']), detail: `marks ${marks.join(' ')}` };
};

const bellRings = (): Verdict => {
  let rang = 0;
  const bell: Notifier = { ...notify(() => undefined), bell: () => { rang += 1; } };
  const live = liveWith(bell);
  live({ type: 'turn.done', turnId: 't1', usage: { input: 1, output: 1, cacheRead: 0, cacheWrite: 0 }, ttftMs: 1, totalMs: 2, seq: 1, at: 0 });
  live({ type: 'question.asked', questionId: 'q', text: 'ok?', options: [], seq: 2, at: 0 });
  live({ type: 'tool.result', turnId: 't1', callId: 'c', name: 'search', output: '', ms: SLOW_MS, seq: 3, at: 0 });
  live({ type: 'tool.result', turnId: 't1', callId: 'c2', name: 'search', output: '', ms: 1, seq: 4, at: 0 });
  const expected = 3;
  return { ok: rang === expected, detail: `the bell rang ${String(rang)} times for a reply, a card and a slow tool (not a fast one)` };
};

/** Under `LANG=C` every screen is drawn in ASCII: not one code point above 0x7e on any row. */
const ascii = (): Verdict => {
  const caps = capsOf({ TERM: 'xterm', LANG: 'C' }, { tty: true });
  const rows = screenIds().flatMap((id) => screenOf(id)?.rows ?? []);
  const drawn = rows.map((r) => paintRow(r, { depth: '16', theme: DEFAULT_THEME }, { ascii: true }).map((s) => s.text).join(''));
  const bad = drawn.filter((t) => !isAscii(t));
  return { ok: caps.ascii && bad.length === 0 && drawn.length > 0, detail: `LANG=C → ascii ${String(caps.ascii)}; ${String(drawn.length - bad.length)}/${String(drawn.length)} rows pure ASCII` };
};

const CASES: Readonly<Record<string, () => Verdict | Promise<Verdict>>> = { announce: announced, quiet, 'no-boxes': noBoxes, kills, tables, menus, cards, osc133, bell: bellRings, ascii };

const judge = async ({ id, input }: EvalCase): Promise<Sample<Said>> => {
  const v = await (CASES[input] ?? (() => ({ ok: false, detail: 'no such case' })))();
  write(`  ${v.ok ? 'ok ' : 'BAD'} ${input}: ${v.detail}`);
  return sampleOf({ evalId: 'e62', candidate: 'reader', caseId: id, ok: v.ok, metrics: { detail: v.detail } });
};

await runEval<Said>({
  id: 'e62',
  casesPath: 'src/evals/sets/e62.jsonl',
  defaultLimit: 10,
  columns: [OK_COLUMN, { key: 'mode', label: 'what the mode promises, kept', align: 'right' }],
  footer: 'gate: announced then quiet · no boxes, meters or colour · kills announce · tables as header: value · numbered menus · typed answers · OSC 133 · the bell · ASCII twins',
  run: async (cases) => {
    const samples = await sequential(cases, judge);
    return [allPass('reader', samples, { mode: ratio(samples.filter((s) => s.ok).length, samples.length) })];
  },
});
