import { groundOf } from '../theme.js';
import { describe, expect, it } from 'vitest';
import { byNeed, CREW_FILTERS, countSpans, crewCounts, crewEntries, crewHeader, crewShape, emptyRows, endedIn, filterCommands, fitLabel, foldRows, isSettled, type CrewFilter } from './sidebar-crew.js';
import { halfMaxes, sidebarRows, type State, type Worker } from './cockpit-sidebar.js';
import { DEFAULT_WIDTH, MAX_WIDTH, MIN_WIDTH } from './layout.js';
import { cliRows } from './sidebar-cli.js';
import type { CliTask } from '../../core/chat-work.js';
import { localTime } from '../../core/time.js';

const textOf = (row: { readonly cells: readonly { readonly text: string }[] }): string => row.cells.map((c) => c.text).join('');

const worker = (taskId: string, state: State): Worker => ({ host: '', repo: 'alpha', tab: taskId, label: `w${taskId}`, state, taskId });
/** One row of every state, each changed at its own time: the later the id, the newer. */
const EVERY: readonly Worker[] = (['idle', 'merged', 'paused', 'working', 'done', 'failed', 'blocked', 'starting', 'stopping', 'unknown', 'closed', 'stopped'] as const).map((s, i) => worker(String(i + 1), s));
const AT = (id: string): number => Number(id) * 1000;
const NONE = { filter: null, open: false, at: AT } as const;
const allEntries = (v: Parameters<typeof crewEntries>[0]) => {
  const entries = crewEntries(v);
  return entries.slice(0, entries.length);
};

describe('the crew sorted by need', () => {
  it('ranks blocked, failed, done, working/starting/stopping, paused, idle/unknown, then settled', () => {
    const shape = crewShape(EVERY, { ...NONE, open: true });
    expect(shape.workers.map((w) => w.state)).toEqual(['blocked', 'failed', 'done', 'stopping', 'starting', 'working', 'paused', 'unknown', 'idle', 'stopped', 'closed', 'merged']);
  });

  it('puts the newest state change first within a tier, and breaks a tie by the task id', () => {
    expect([{ state: 'working' as const, at: 1, id: '1' }, { state: 'working' as const, at: 5, id: '2' }].sort(byNeed).map((r) => r.id)).toEqual(['2', '1']);
    expect([{ state: 'done' as const, at: 5, id: '10' }, { state: 'done' as const, at: 5, id: '9' }].sort(byNeed).map((r) => r.id)).toEqual(['9', '10']);
    // A tier outranks a newer change.
    expect([{ state: 'idle' as const, at: 9, id: '1' }, { state: 'blocked' as const, at: 1, id: '2' }].sort(byNeed).map((r) => r.id)).toEqual(['2', '1']);
  });

  it('closed, stopped and merged are settled; nothing else is', () => {
    expect(EVERY.filter((w) => isSettled(w.state)).map((w) => w.state).sort()).toEqual(['closed', 'merged', 'stopped']);
  });
});

describe('the crew shaped for one client', () => {
  it('folds the settled rows into one at the end, shut or open, and counts the whole crew either way', () => {
    const shut = crewShape(EVERY, NONE);
    expect(shut.workers.some((w) => isSettled(w.state))).toBe(false);
    expect(shut.fold).toEqual({ open: false, states: ['stopped', 'closed', 'merged'] });
    expect(shut.counts).toEqual({ idle: 1, asking: 1, working: 3, done: 1, failed: 1 });
    const open = crewShape(EVERY, { ...NONE, open: true });
    expect(open.workers.slice(-3).map((w) => w.state)).toEqual(['stopped', 'closed', 'merged']);
    expect(open.fold?.open).toBe(true);
    expect(open.counts).toEqual(shut.counts);
    expect(allEntries(shut).map((e) => e.kind)).toEqual([...Array<string>(9).fill('worker'), 'fold']);
    // Open, the fold stands between the active rows and the settled ones it holds, which keep their own indexes.
    const entries = crewEntries(open);
    expect(crewEntries({ ...open })).toBe(entries);
    if (shut.fold === undefined) throw new Error('missing settled fold');
    expect(crewEntries({ ...open, fold: shut.fold })).not.toBe(entries);
    expect(entries.slice(0, entries.length).map((e) => e.kind)).toEqual([...Array<string>(9).fill('worker'), 'fold', 'worker', 'worker', 'worker']);
    expect(entries.slice(entries.length - 1, entries.length)[0]).toMatchObject({ kind: 'worker', index: 11 });
  });

  it('no fold where nothing has settled', () => {
    const shape = crewShape(EVERY.filter((w) => !isSettled(w.state)), NONE);
    expect(shape.fold).toBeUndefined();
    expect(allEntries(shape).every((e) => e.kind === 'worker')).toBe(true);
  });

  it('a filter keeps its own rows alone, never a settled one, and leaves the counts as they were', () => {
    const want: Readonly<Record<CrewFilter, readonly State[]>> = { idle: ['idle'], asking: ['blocked'], working: ['stopping', 'starting', 'working'], done: ['done'], failed: ['failed'] };
    for (const filter of CREW_FILTERS) {
      const states = want[filter];
      const shape = crewShape(EVERY, { ...NONE, filter });
      expect(shape.workers.map((w) => w.state), filter).toEqual(states);
      expect(shape.fold).toBeUndefined();
      expect(shape.filter).toBe(filter);
      expect(shape.counts).toEqual(crewShape(EVERY, NONE).counts);
    }
  });

  it('a filter with nothing in it is one entry that says so, never a blank half', () => {
    const shape = crewShape(EVERY.filter((w) => w.state !== 'failed'), { ...NONE, filter: 'failed' });
    expect(allEntries(shape)).toEqual([{ kind: 'empty', filter: 'failed' }]);
    expect(allEntries({ ...shape, filter: 'done' })).toEqual([{ kind: 'empty', filter: 'done' }]);
    const rows = sidebarRows({ repos: [], ...shape }, { x: 0, y: 0, w: DEFAULT_WIDTH, h: 24 }).map(textOf);
    expect(rows.some((r) => r.includes('none failed'))).toBe(true);
    expect(rows.some((r) => r.includes('click ▾ to see all'))).toBe(true);
    const narrow = sidebarRows({ repos: [], ...shape }, { x: 0, y: 0, w: MIN_WIDTH, h: 24 }).map(textOf);
    expect(narrow.some((r) => r.includes('▾ to see all') && !r.includes('click'))).toBe(true);
  });

  it.each([2_000, 20_000])('the wheel clamps by the entries drawn and reads only the viewport at %i workers', (count) => {
    const rows = Array.from({ length: count }, (_, i) => worker(String(i + 1), i < 6 ? 'working' : 'merged'));
    const shut = crewShape(rows, NONE);
    const open = crewShape(rows, { ...NONE, open: true });
    // Six active rows and the fold shut; every worker and the fold open, each three rows high.
    expect(crewEntries(shut)).toHaveLength(7);
    expect(crewEntries(open)).toHaveLength(count + 1);
    expect(halfMaxes({ repos: [], ...open }, 24).workers - halfMaxes({ repos: [], ...shut }, 24).workers).toBe((count - 6) * 3);
    let reads = 0;
    const workers = new Proxy(open.workers, { get: (list, key, receiver): unknown => {
      if (typeof key === 'string' && /^\d+$/u.test(key)) reads += 1;
      return Reflect.get(list, key, receiver);
    } });
    for (const collapsed of [false, true]) {
      reads = 0;
      const drawn = sidebarRows({ repos: [], ...open, workers, collapsed }, { x: 0, y: 0, w: DEFAULT_WIDTH, h: 24 });
      expect(drawn.map(textOf).join('\n')).toContain(collapsed ? '●' : 'working');
      expect(reads).toBeLessThanOrEqual(24);
    }
  });
});

describe('the workers dropdown', () => {
  const counts = crewCounts(EVERY.map((w) => w.state));
  it('shows one plain text control with the selected count', () => {
    const row = crewHeader(DEFAULT_WIDTH - 1, { workers: EVERY, counts, filter: 'working' });
    expect(textOf(row)).toContain('Working 3 ▾');
    expect(row.cells.every((cell) => cell.surface !== groundOf('selectionBg'))).toBe(true);
    expect(countSpans(DEFAULT_WIDTH - 1, counts, 'working')).toHaveLength(1);
  });
  it('keeps the control within the header when resized or empty', () => {
    for (const width of [MIN_WIDTH - 1, DEFAULT_WIDTH - 1, 40]) {
      for (const filter of [null, ...CREW_FILTERS]) {
        const spans = countSpans(width, counts, filter);
        expect(spans).toHaveLength(1);
        const span = spans[0];
        if (span === undefined) throw new Error('missing dropdown');
        expect(span.from).toBeGreaterThanOrEqual(9);
        expect(span.from + span.w).toBeLessThan(width);
        expect(textOf(crewHeader(width, { workers: [], filter }))).toHaveLength(width);
      }
    }
    expect(textOf(crewHeader(24, { workers: [], filter: 'working' }))).toContain('Working 0 ▾');
  });
  it('opens on the current selection without changing the list', () => {
    expect(filterCommands({ crewFilter: 'idle' }, { x: 9, y: 12 })).toEqual([
      { type: 'patch', patch: { rowMenu: { kind: 'crewFilter', selected: 'idle', x: 9, y: 12, at: 2 } } },
    ]);
    expect(filterCommands({})[0]).toMatchObject({ patch: { rowMenu: { selected: 'working', at: 0 } } });
  });
});

describe('the fold and an empty filter, as drawn', () => {
  const WORDS = { working: 'working', starting: 'starting', stopping: 'stopping', blocked: 'blocked', paused: 'paused', closed: 'closed', done: 'done', failed: 'failed', stopped: 'stopped', merged: 'merged', idle: 'idle', unknown: 'unknown' } as const;

  it('says what the settled rows ended on whole, or nothing where it does not fit, so it always adds up', () => {
    const states: readonly State[] = ['merged', 'merged', 'closed', 'stopped'];
    expect(endedIn(states, WORDS, 40)).toBe('2 merged · 1 closed · 1 stopped');
    expect(endedIn(states, WORDS, 21)).toBeNull();
    expect(endedIn(states, WORDS, 4)).toBeNull();
  });

  it('keeps the bar column clear and fits whole on the narrowest sidebar', () => {
    const narrowest = MIN_WIDTH - 1;
    for (const f of CREW_FILTERS) for (const row of emptyRows(f, narrowest)) expect(textOf(row).at(-1)).toBe(' ');
    for (const open of [false, true]) for (const row of foldRows({ open, states: ['stopped', 'closed', 'merged'] }, narrowest, WORDS)) expect(textOf(row).at(-1)).toBe(' ');
    expect(textOf(foldRows({ open: false, states: ['stopped', 'closed', 'merged'] }, narrowest, WORDS)[1] ?? { cells: [] }).trimEnd()).toBe('   nothing waits');
  });

  it('shut, the fold says what its rows ended on where that fits whole, and that nothing waits where it does not', () => {
    const shut = (states: readonly State[], w: number): readonly string[] => foldRows({ open: false, states }, w, WORDS).map((r) => textOf(r).trimEnd());
    expect(shut(['merged', 'merged', 'closed'], DEFAULT_WIDTH - 1)).toEqual([' ▸ 3 settled', '   2 merged · 1 closed']);
    expect(shut(['stopped', 'closed', 'merged'], DEFAULT_WIDTH - 1)).toEqual([' ▸ 3 settled', '   nothing waits on you']);
  });

  it('open, the fold never repeats what the rows under it say', () => {
    const fold = foldRows({ open: true, states: ['merged', 'merged', 'closed'] }, 40, WORDS);
    expect(fold.map((r) => textOf(r).trimEnd())).toEqual([' ▾ 3 settled', '   nothing waits on you']);
  });
});

describe('a worker row, as drawn (S166)', () => {
  it('keeps the label’s last part — its age — whole and cuts only the lead before it, with a mark', () => {
    // The rooms the default and the narrowest sidebar leave a second row: content, less the bar column and the indent.
    const wide = DEFAULT_WIDTH - 1 - 1 - 3;
    const narrow = MIN_WIDTH - 1 - 1 - 3;
    expect(fitLabel('raw-openai · quiet 298m', wide)).toBe('raw-ope… · quiet 298m');
    expect(fitLabel('writing its spec · 12m40s', wide)).toBe('writing its… · 12m40s');
    expect(fitLabel('writing its spec · 12m40s', narrow)).toBe('wri… · 12m40s');
    expect(fitLabel('raw-openai · +2 sub-agents · quiet 12m', narrow)).toBe('quiet 12m');
    expect(fitLabel('raw-openai · +2 sub-agents · quiet 12m', narrow + 3)).toBe('raw… · quiet 12m');
    expect(fitLabel('raw-openai · light', wide)).toBe('raw-openai · light');
    expect(fitLabel('raw-openai · quiet 47m', wide)).toBe('raw-open… · quiet 47m');
    // Too little of the lead left: the age alone, never a stub or a dangling gap; no part at all: cut like any text.
    expect(fitLabel('raw-openai · quiet 298m', 10)).toBe('quiet 298m');
    expect(fitLabel('nothing-recognised-in-the-pane', narrow)).toBe('nothing-recog');
  });

  // Walk 2, 2026-11-28: three rows read `✢ linkbox2 · 1  working` for #10, #11 and #12 — the first row was cut from its
  // right like any text, so the number went before the name did.
  it('keeps the task’s number whole on the first row, the name giving way first, at every width the sidebar takes', () => {
    const headOf = (id: string, s: State, w: number): string => sidebarRows({ repos: [], workers: [{ ...worker(id, s), repo: 'linkbox2' }] }, { x: 0, y: 0, w, h: 24 }).map(textOf).find((r) => r.includes(id)) ?? '';
    for (const w of [MIN_WIDTH, DEFAULT_WIDTH, MAX_WIDTH])
      for (const id of ['12', '100'])
        for (const s of ['working', 'stopping', 'idle'] as const) {
          const head = headOf(id, s, w);
          expect(head.slice(0, head.lastIndexOf(s)).trimEnd()).toMatch(new RegExp(`[ ·]${id}$`, 'u'));
        }
    // Where the name has room it stays, cut before the number is — and a cut says so (walk 3, 2026-11-28: `linkbox · 10`
    // for linkbox3 read as another project's whole name).
    expect(headOf('12', 'working', DEFAULT_WIDTH)).toContain('linkbo… · 12  working');
    expect(headOf('12', 'working', MAX_WIDTH)).toContain('linkbox2 · 12');
  });

  it('never reaches the bar column, whatever the name, the word or the age, on the default and the narrowest sidebar', () => {
    const long = (s: State, i: number): Worker => ({ ...worker(String(i + 47), s), name: `nothing-recognised-in-the-pane-${s}`, label: 'raw-openai · +2 sub-agents · quiet 298m' });
    for (const w of [DEFAULT_WIDTH, MIN_WIDTH])
      for (const s of EVERY.map((e) => e.state)) {
        const rows = sidebarRows({ repos: [], workers: [long(s, 0)] }, { x: 0, y: 0, w, h: 24 }).map(textOf);
        // The first row by its task's number: on the narrowest sidebar the name gives way to it entirely.
        const drawn = rows.filter((r) => r.includes('47') || r.includes('raw-') || r.includes('quiet'));
        expect(drawn).toHaveLength(2);
        for (const r of drawn) expect(r.at(-2)).toBe(' ');
        expect(drawn.some((r) => r.slice(0, -1).trimEnd().endsWith('quiet 298m'))).toBe(true);
      }
  });
});

describe('the chat CLI’s background work in the workers panel', () => {
  const SHELL: CliTask = { id: 'a', kind: 'local_bash', line: 'npm run build -- --watch --preserveWatchOutput', since: Date.UTC(2027, 0, 1, 9, 5) };
  const OTHER: CliTask = { id: 'b', kind: 'dream', line: 'tidy', since: SHELL.since };

  it('comes after every active worker and before the fold under All and working, and takes none working’s place', () => {
    const cli = [SHELL], kinds = (v: Parameters<typeof allEntries>[0]): readonly string[] => allEntries(v).map((e) => e.kind);
    expect(allEntries({ workers: [], cli })).toEqual([{ kind: 'cli', tasks: cli }]);
    expect(allEntries({ workers: [], cli, filter: 'working' })).toEqual([{ kind: 'cli', tasks: cli }]);
    expect(kinds({ workers: [], cli, fold: { open: false, states: ['merged'] } })).toEqual(['cli', 'fold']);
    expect(kinds({ workers: [worker('1', 'working')], cli })).toEqual(['worker', 'cli']);
    expect(kinds({ workers: [worker('1', 'working')], cli, filter: 'working' })).toEqual(['worker', 'cli']);
    const open = allEntries({ workers: [worker('1', 'working'), worker('2', 'merged')], cli, fold: { open: true, states: ['merged'] } });
    expect(open.map((e) => (e.kind === 'worker' ? e.worker.taskId : e.kind))).toEqual(['1', 'cli', 'fold', '2']);
  });

  it('stays out of every other filter, and out of sight once the list is empty', () => {
    expect(allEntries({ workers: [], cli: [SHELL], filter: 'failed' })).toEqual([{ kind: 'empty', filter: 'failed' }]);
    expect(allEntries({ workers: [worker('1', 'failed')], cli: [SHELL], filter: 'failed' }).map((e) => e.kind)).toEqual(['worker']);
    expect(allEntries({ workers: [], cli: [], filter: 'working' })).toEqual([{ kind: 'empty', filter: 'working' }]);
    expect(allEntries({ workers: [worker('1', 'working')], cli: [] }).map((e) => e.kind)).toEqual(['worker']);
  });

  it('names the first task’s kind and start, how many more, and its own words cut with the cut shown', () => {
    const rows = (tasks: readonly CliTask[], w: number): readonly string[] => cliRows(tasks, w).map((r) => textOf(r).trimEnd());
    expect(rows([SHELL, OTHER], 48)).toEqual([`   chat · shell since ${localTime(SHELL.since)} · +1 more`, '   npm run build -- --watch…']);
    expect(rows([SHELL, OTHER], 30)[0]).toBe('   chat · shell · +1 more');
    expect(rows([SHELL, OTHER], 18)[0]).toBe('   chat · shell');
    expect(rows([OTHER], 48)).toEqual([`   chat · dream since ${localTime(SHELL.since)}`, '   tidy']);
    for (const row of cliRows([SHELL, OTHER], MIN_WIDTH - 1)) expect(textOf(row).at(-1)).toBe(' ');
  });
});
