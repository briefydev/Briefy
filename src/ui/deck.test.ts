import { describe, expect, it } from 'vitest';
import { COMMANDS, requiredArgs } from '../core/commands.js';
import { argumentItems, deckItems, type DeckRow } from './deck.js';
import { frontList } from '../evals/frame-fixture.js';
import { keyContext } from '../evals/kit.js';
import { NO_KEYS, routeKey } from './keymap.js';
import { popupOf } from './derive.js';
import { emptyEditor } from './editor.js';

const rows: readonly DeckRow[] = [
  { taskId: '1', state: 'done', brief: 'add the rate limiter', waiting: false, goalId: null, title: 'Rate limiter' },
  { taskId: '2', state: 'running', brief: 'write the tests', waiting: false, goalId: 'g1', title: 'Retry tests', goalTitle: 'Reliable uploads' },
  { taskId: '3', state: 'failed', brief: 'flaky auth test', waiting: false, goalId: null },
];
const files = ['src/server/auth.ts', 'README.md'];
const input = { rows, files, limit: 10 };

describe('the deck', () => {
  it('lists settings, each visible role and repo paths through existing actions', () => {
    const items = deckItems('', { ...input, limit: 100, fronts: frontList(), repos: [{ name: 'same', repo: '/one/same', branch: 'main' }, { name: 'same', repo: '/two/same', branch: 'dev' }] });
    expect(items.find((i) => i.label === 'Settings')?.commands).toEqual([{ type: 'patch', patch: { settings: { tab: 0, row: 0, search: null, input: null } } }]);
    expect(items.filter((i) => i.label.startsWith('Model ·')).map((i) => [i.label, i.commands])).toEqual([
      ['Model · briefy', [{ type: 'patch', patch: { picking: true, pick: -1, pickFor: 0 } }]],
      ['Model · tester', [{ type: 'patch', patch: { picking: true, pick: -1, pickFor: 1 } }]],
      ['Model · worker', [{ type: 'patch', patch: { picking: true, pick: -1, pickFor: 2 } }]],
      ['Model · reviewer', [{ type: 'patch', patch: { picking: true, pick: -1, pickFor: 3 } }]],
    ]);
    expect(items.filter((i) => i.kind === 'repo').map((i) => i.commands)).toEqual([
      [{ type: 'line', text: '/repo /one/same' }], [{ type: 'line', text: '/repo /two/same' }],
    ]);
    expect(deckItems('Model worker', { ...input, tests: 'off', fronts: frontList() })[0]?.commands).toEqual([{ type: 'patch', patch: { picking: true, pick: -1, pickFor: 1 } }]);
    expect(deckItems('Model tester', { ...input, tests: 'off', fronts: frontList() })[0]?.commands).toEqual([{ type: 'say', text: 'no tester runs while tests first is off · /tests auto or /tests on brings it back' }]);
    expect(deckItems('Model worker', input)[0]?.commands).toEqual([{ type: 'say', text: 'the models are still being listed — ask again in a moment' }]);
  });

  it.each(['return', 'tab'] as const)('takes an action on %s, accepts multiword queries and refuses empty results', (key) => {
    const c = keyContext();
    const popup = popupOf({ focus: 'input', editor: { ...emptyEditor(), text: 'Model worker', cursor: 12 }, menuIndex: 0, files: [], folders: [], search: null, complete: { recent: {}, now: 0, touched: [], preview: { selected: null, model: '', profile: '', branch: '', running: 0, theme: '', motion: true, details: false } }, deck: { open: true, rows: [], fronts: frontList() } });
    expect(popup?.items[0]).toMatchObject({ label: 'Model · worker' });
    const context = { ...c, key: { ...NO_KEYS, [key]: true }, popup };
    const routed = routeKey(context);
    expect(routed.map((command) => command.type)).toEqual(['patch', 'edit', 'patch']);
    expect(routed[0]).toEqual({ type: 'patch', patch: { deck: false, menuIndex: 0 } });
    expect(routed[1]).toEqual({ type: 'edit', action: { type: 'clear' } });
    expect(routed[2]).toEqual({ type: 'patch', patch: { picking: true, pick: -1, pickFor: 2 } });
    expect(routeKey({ ...context, popup: { kind: 'deck', items: [], index: 0 } })).toEqual([]);
  });

  it('reaches commands, tasks and files from one query', () => {
    const kinds = new Set(deckItems('', input).map((d) => d.kind));
    expect(kinds.has('command')).toBe(true);
    // The last two segments identify it; the whole path is still what gets inserted.
    expect(deckItems('auth', input).map((d) => d.label)).toContain('…/server/auth.ts');
    expect(deckItems('auth', input).find((d) => d.kind === 'file')?.insert).toBe('@src/server/auth.ts');
    expect(deckItems('#3', input)).toEqual([{ kind: 'task', label: 'flaky auth test', hint: 'failed · #3', search: 'flaky auth test', insert: '@3' }]);
    for (const query of ['Rate limiter', 'add the rate limiter', '#1']) {
      expect(deckItems(query, input).find((d) => d.kind === 'task')).toMatchObject({ label: 'Rate limiter', insert: '@1' });
    }
    for (const query of ['Retry tests', 'write the tests', 'Reliable uploads', 'g1', '#2']) {
      expect(deckItems(query, input).find((d) => d.kind === 'goal')).toMatchObject({ label: 'Retry tests', hint: 'running · #2 · Reliable uploads', insert: '@2' });
    }
    const legacy: readonly DeckRow[] = [
      { taskId: '4', state: 'done', waiting: false, goalId: null, brief: '' },
      { taskId: '5', state: 'failed', waiting: false, goalId: 'g1', brief: 'Read the code and plan goal g1' },
    ];
    expect(deckItems('#4', { ...input, rows: legacy })).toMatchObject([{ label: 'planned work', insert: '@4' }]);
    expect(deckItems('#5', { ...input, rows: [...rows, ...legacy] })).toMatchObject([{ label: 'Plan · Retry tests', insert: '@5' }]);
    expect(argumentItems('/resume #5', { ...input, rows: [...rows, ...legacy] })).toMatchObject([{ label: 'Plan · Retry tests', insert: '/resume 5' }]);
    // F-e59 ledger: e59-01's twoWays (M13.8) keeps every command and its exact
    // empty-row/file fixture, limit 100, here; the standalone Deck loop is duplicate.
    const commands = deckItems('', { rows: [], files: [], limit: 100 }).map((d) => d.label);
    for (const command of COMMANDS) expect(commands, `e59-01: ${command.name}`).toContain(command.name);
  });

  it('keeps every category reachable without a search through the real popup', () => {
    const popup = popupOf({
      focus: 'input', editor: emptyEditor(), menuIndex: 0, files, folders: [], search: null,
      complete: { recent: {}, now: 0, touched: [], preview: { selected: null, model: '', profile: '', branch: '', running: 0, theme: '', motion: true, details: false } },
      deck: { open: true, rows, repos: [{ name: 'one', repo: '/one', branch: 'main' }, { name: 'two', repo: '/two', branch: 'dev' }] },
    });
    expect(popup?.items.filter((item) => typeof item !== 'string' && item.hint === 'repo').map((item) => typeof item === 'string' ? item : item.label)).toEqual(['one', 'two']);
    for (const label of [...COMMANDS.map((command) => command.name), 'Rate limiter', 'Retry tests', 'flaky auth test', '…/server/auth.ts', 'README.md']) {
      expect(popup?.items.map((item) => typeof item === 'string' ? item : item.label)).toContain(label);
    }
    expect(popup?.items.find((item) => typeof item !== 'string' && item.label === 'Retry tests')).toEqual({ label: 'Retry tests', hint: 'planned work', help: 'running · #2 · Reliable uploads', insert: '@2' });
  });

  it('ranks the thing you meant first', () => {
    expect(deckItems('diff', input)[0]?.label).toBe('/diff');
    expect(deckItems('merg', input)[0]?.label).toBe('/merge');
  });

  it('leaves a command that needs an argument open, and completes one that does not', () => {
    expect(deckItems('diff', input)[0]?.insert).toBe('/diff ');
    expect(deckItems('init', input)[0]?.insert).toBe('/init');
  });

  it('offers only the arguments the command will actually accept', () => {
    // The board's own table says a finished task merges and a failed one resumes; nothing else does either.
    expect(argumentItems('/merge ', input).map((d) => [d.label, d.insert])).toEqual([['Rate limiter', '/merge 1']]);
    expect(argumentItems('/resume ', input).map((d) => [d.label, d.insert])).toEqual([['flaky auth test', '/resume 3']]);
    // A running task can be killed or paused; a finished one cannot.
    expect(argumentItems('/kill #2', input).map((d) => [d.label, d.insert])).toEqual([['Retry tests', '/kill 2']]);
    expect(argumentItems('/init', input)).toEqual([]);
    expect(argumentItems('/not-a-command 1', input)).toEqual([]);
    expect(argumentItems('/merge ', { ...input, rows: [] })).toEqual([]);
  });
});

// F-e43 ledger: src/evals/e43/run.ts, case e43-01 'offered == legal' (§12 phase 3; task row 6, 41dc45fb1, 2026-09-27).
// Fixture kept: one row, taskId '1', brief 'a task', goalId null; no files and limit 10 for arguments, 'src/a.ts' for reach.
// · checks(): every task command × eight states × waiting or not → "$name" below, one row each, with the eval's
//   own name. The oracle was DROP_RULES read back (boardAllows); it is now LEGAL, written out by hand, and each row
//   asserts the exact item offered — its label, hint and `/command 1` insert — not just that something was.
// · 'the Deck reaches commands, tasks and files', limit = commands + row + file → the same name below.
// · 'a finished task is offered to /merge' → "/merge on done: offered", which asserts exactly ['/merge 1'].
const STATES = ['queued', 'running', 'blocked', 'paused', 'done', 'merged', 'failed', 'killed'] as const;
type State = (typeof STATES)[number];
/** Every command that takes a task, in registry order: a new one fails the first case until it has its rows here. */
const TASK_COMMANDS = ['/diff', '/merge', '/into', '/pr', '/report', '/drop', '/resume', '/tell', '/pause', '/kill', '/first', '/trace', '/rename', '/switch', '/remove', '/dismiss'];
/** The rows a command with a board rule may be given, idle and waiting on you — written out, not read off
 *  DROP_RULES, since an oracle that walks the production table compares the code with itself. Every other task
 *  command offers every row: being unhelpful is fine, offering an illegal argument is not. */
const LEGAL: Readonly<Record<string, { readonly idle: readonly State[]; readonly waiting: readonly State[] }>> = {
  '/merge': { idle: ['done'], waiting: [] },
  '/resume': { idle: ['queued', 'blocked', 'paused', 'failed', 'killed'], waiting: [] },
  '/pause': { idle: ['running'], waiting: STATES },
  '/kill': { idle: ['queued', 'running', 'blocked', 'paused', 'killed'], waiting: STATES },
};
const rowIn = (state: State, { waiting }: { readonly waiting: boolean }): DeckRow => ({ taskId: '1', state, brief: 'a task', waiting, goalId: null });
const MATRIX = TASK_COMMANDS.flatMap((command) =>
  STATES.flatMap((state) =>
    [false, true].map((waiting) => {
      const rule = LEGAL[command];
      const legal = rule === undefined || (waiting ? rule.waiting : rule.idle).includes(state);
      return { name: `${command} on ${state}${waiting ? ' (waiting on you)' : ''}: ${legal ? 'offered' : 'not offered'}`, command, state, waiting, legal };
    }),
  ),
);

describe('E43 offered == legal (e43-01 / §12 phase 3)', () => {
  it('covers every command that takes a task', () => {
    expect(COMMANDS.filter((c) => c.taskArg !== undefined || requiredArgs(c).some((a) => a.includes('task'))).map((c) => c.name)).toEqual(TASK_COMMANDS);
  });

  it.each(MATRIX)('$name', ({ command, state, waiting, legal }) => {
    const offered = argumentItems(`${command} `, { rows: [rowIn(state, { waiting })], files: [], limit: 10 });
    expect(offered).toEqual(legal ? [{ kind: 'task', label: 'a task', hint: `${state} · #1`, search: 'a task', insert: `${command} 1` }] : []);
  });

  it('the Deck reaches commands, tasks and files', () => {
    // Room for every command, the row and the file: fifty commands filled a limit of fifty on their own (task row 6).
    const FILE = 'src/a.ts';
    const kinds = deckItems('', { rows: [rowIn('done', { waiting: false })], files: [FILE], limit: 100 }).map((d) => d.kind);
    expect(new Set(kinds)).toEqual(new Set(['action', 'command', 'task', 'file']));
  });
});
