// R27 by hand, in code: the real client loop on a 160x44 terminal, real SGR mouse reports, the cockpit up —
// which it always is, because it is the only surface.
import { keysCall } from '../core/rpc.js';
import { describe, expect, it } from 'vitest';
import type { BoardRow } from '../core/rpc.js';
import { askedFor, clickOn, daemonAnswers, hand, mount as stand, sent, typeLine, type Stand } from './drive-fixture.js';
import { UI } from '../core/budgets.js';
import { ROW_MENU } from '../ui/screens/row-menu.js';
import { BOARD_PANE, tabOf } from '../ui/cockpit-tree.js';
import { frontList } from '../evals/frame-fixture.js';

/** The rows herdr's card can reach up from the bottom right: three, and four with a body. */
/** The dock's last rows: the composer's four, its border, and the rows a toast takes above them. */
const TOAST_ROWS = 8;
/** The sidebar's own columns, which the card never reaches into. */
const SIDEBAR_WIDTH = 26;

const ESC = String.fromCharCode(27);

const row = (id: string, brief: string): BoardRow => ({ id, at: 1, updatedAt: 1, brief, mode: 'implement', state: 'running', workerId: `w-${id}`, adapter: 'codex', model: 'luna', contextTokens: 0, costUsd: 0, lastAction: '', checks: '', checkpoint: null, rulesHash: '', cardHash: '', summary: '', worktree: null, branch: null, report: null, goalId: null, dependsOn: null, base: null, reviewOf: null, dismissedAt: 0, room: '', name: '' });

const REPOS = [
  { repo: '/r/delete', name: 'delete', attached: false, tasks: 1, counts: {}, branch: 'main' },
  { repo: '/r/triage', name: 'triage', attached: true, tasks: 3, counts: {}, branch: 'main' },
  { repo: '/r/gone', name: 'gone', attached: false, tasks: 1, counts: {}, branch: '' },
];

/** The shared harness, with this file's own backdrop: three repos and twenty running tasks. */
const BOARD = Array.from({ length: 20 }, (_, i) => row(String(30 + i), `task ${String(30 + i)}`));
const mount = (answer: Stand['answer'] = () => null) => stand({ answer, repos: REPOS, board: BOARD });

const settle = (): Promise<void> => new Promise((r) => { setTimeout(r, 60); });
const escape = async (m: ReturnType<typeof stand>): Promise<void> => {
  m.term.feed(ESC);
  await settle();
  m.app.flush();
};
const pressNewTask = (m: ReturnType<typeof stand>): void => { m.term.feed(`${ESC}OQ`); m.app.flush(); };
const focusBoard = (m: ReturnType<typeof stand>): void => {
  for (const bytes of ['\u0001d', '\t']) { m.term.feed(bytes); m.app.flush(); }
  expect(tabOf(m.app.state().ui.cockpit).focused).toBe(BOARD_PANE);
};
const palette = (m: ReturnType<typeof stand>, query: string): void => {
  m.term.feed('\u0015');
  m.term.feed('\u000b');
  m.app.flush();
  typeLine(m, query);
};

/** Click a sidebar row and answer with how many `repo.attach` calls it made — a switch lands a tick later, not
 *  in the same one. */
const attached = async (fake: { readonly calls: readonly string[] }, term: { readonly feed: (s: string) => void }, app: { readonly flush: () => void }, row: number): Promise<number> => {
  const before = fake.calls.length;
  click(term, 5, row);
  app.flush();
  await settle();
  return fake.calls.slice(before).filter((c) => c === 'repo.attach').length;
};
const click = (term: { feed: (s: string) => void }, col: number, at: number): void => {
  term.feed(`${ESC}[<0;${String(col + 1)};${String(at + 1)}M`);
  term.feed(`${ESC}[<0;${String(col + 1)};${String(at + 1)}m`);
};
/** The right button on a sidebar row: the row's menu. */
const rightClick = (term: { feed: (s: string) => void }, at: number): void => {
  term.feed(`${ESC}[<2;6;${String(at + 1)}M`);
  term.feed(`${ESC}[<2;6;${String(at + 1)}m`);
};

/** A booted client with `+`'s dialog open on it: what all three of the task-filing checks start from. */
const atPlus = async (answer?: (method: string) => unknown): Promise<ReturnType<typeof mount>> => {
  const stand = answer === undefined ? mount() : mount(answer);
  await settle();
  // `+` where the strip draws it, after the last chip — the Briefy tab's alone on a fresh client (2026-10-04): found
  // on screen, not counted from chip widths, so a chip coming or going cannot move the click off it.
  const strip = stand.frame()[0] ?? '';
  click(stand.term, strip.indexOf('+', strip.indexOf('briefy')), 0);
  stand.app.flush();
  return stand;
};
const wheelDown = (term: { feed: (s: string) => void }, col: number, at: number): void => {
  term.feed(`${ESC}[<65;${String(col + 1)};${String(at + 1)}M`);
};

/** A booted client with a change to answer for, and the sidebar row `· 31` found: what both of §7's cases
 *  start from — one right-clicks that row, the other clicks it. */
const onWorker31 = async (): Promise<ReturnType<typeof mount> & { readonly at: number }> => {
  const stand = mount((m) => (m === 'task.hunks' ? { checkout: '', hunks: [], findings: [] } : null));
  await settle();
  // The crew row by name: the board's row of it reads `· 31` too while its breathing mark is at that step.
  const at = stand.frame().findIndex((line) => line.includes('triage · 31'));
  expect(at).toBeGreaterThan(0);
  return { ...stand, at };
};

describe('the cockpit, driven', () => {
  it.each(['clay', 'paper'] as const)('opens palette settings, role models and repos through the real client in %s', async (theme) => {
    for (const size of [{ cols: 80, rows: 24 }, { cols: 120, rows: 40 }]) {
      const m = stand({ size, caps: { theme, depth: 'truecolor' }, fronts: frontList(), repos: REPOS });
      try {
        await settle();
        palette(m, 'Settings');
        expect(m.app.state().ui.settings).toEqual({ tab: 0, row: 0, search: null, input: null });
        expect(m.app.state().editor.text).toBe('');
        await escape(m);
        palette(m, 'Model worker');
        expect(m.app.state().ui.picking).toBe(true);
        expect(m.app.state().ui.pickFor).toBe(1);
        expect(m.frame().join('\n')).toContain('small');
        m.term.feed('\r');
        await settle();
        expect(askedFor(m, 'role.set')).toEqual([{ role: 'worker', id: 'v:small' }]);
        await escape(m);
        palette(m, 'delete');
        await settle();
        expect(askedFor(m, 'repo.attach')).toEqual([{ cwd: '/r/delete' }]);
        expect(m.frame().join('\n')).toContain('Delete is gone from /r');
        expect(askedFor(m, 'turn.run')).toEqual([]);
        palette(m, 'zzzzzzzzzz');
        expect(m.frame().join('\n')).toContain('No matches');
        expect(askedFor(m, 'turn.run')).toEqual([]);
        await escape(m);
        palette(m, 'Repositories');
        expect(m.app.state().ui.focus).toBe('repos');
        pressNewTask(m);
        expect(m.app.state().ui.newTask).toBe('');
        expect(sent(m).join('\n')).toContain('one line — what should be done');
      } finally {
        m.app.quit();
      }
    }
  });

  it('clicks a palette action and switches a repo without sending either as work', async () => {
    const m = stand({ repos: REPOS, answer: (method) => method === 'repo.attach' ? { repo: '/r/delete', folder: '/r/delete', candidate: 'fake:model', adapters: [] } : null });
    try {
      await settle();
      m.term.feed('\u000b');
      m.app.flush();
      clickOn(m, 'Settings');
      expect(m.app.state().ui.settings?.tab).toBe(0);
      await escape(m);
      palette(m, 'delete');
      await settle();
      expect(m.app.state().attached.folder).toBe('/r/delete');
      expect(askedFor(m, 'repo.attach')).toEqual([{ cwd: '/r/delete' }]);
      expect(askedFor(m, 'turn.run')).toEqual([]);
    } finally { m.app.quit(); }
  });

  it.each(['clay', 'paper'] as const)('scrolls and clicks the unfiltered palette in %s', async (theme) => {
    for (const size of [{ cols: 80, rows: 24 }, { cols: 120, rows: 40 }]) {
      const m = stand({ size, caps: { theme, depth: 'truecolor' }, repos: REPOS, board: [row('31', 'palette regression task')] });
      try {
        await settle();
        m.term.feed('\u000b');
        m.app.flush();
        const settings = m.frame().findIndex((line) => line.includes('Settings'));
        expect(settings).toBeGreaterThan(0);
        wheelDown(m.term, size.cols - 10, settings);
        m.app.flush();
        expect(m.frame().join('\n')).toContain('/r/triage');
        for (let i = 0; i < 100 && !m.frame().some((line) => line.includes('#31')); i += 1) {
          wheelDown(m.term, size.cols - 10, settings);
          m.app.flush();
        }
        expect(m.frame().join('\n')).toContain('#31');
        expect(m.app.state().editor.text).toBe('');
        clickOn(m, '#31');
        expect(askedFor(m, 'turn.run')).toEqual([{ input: '@31' }]);
        expect(m.app.state().editor.history).toContain('@31');
      } finally { m.app.quit(); }
    }
  });

  it.each(['clay', 'paper'] as const)('opens the board shortcuts and F2 through the real client in %s', async (theme) => {
    for (const size of [{ cols: 80, rows: 24 }, { cols: 120, rows: 40 }]) {
      const m = stand({ size, caps: { theme, depth: 'truecolor' }, board: [row('31', 'shortcut regression')], answer: (method) => method === 'task.offers' ? [{ id: 'codex', models: [{ model: 'luna', efforts: ['low', 'high'] }] }] : null });
      try {
        await settle();
        // At these widths the board starts folded; ^A d pins it open before Tab reaches it.
        focusBoard(m);
        m.term.feed('s');
        await settle();
        expect(m.app.state().ui.newPick?.switching?.taskId).toBe('31');
        expect(m.frame().join('\n')).toContain('luna');
        await escape(m);
        m.term.feed('n');
        m.app.flush();
        expect(m.app.state().ui.newTask).toBe('');
        expect(m.app.state().ui.newPick?.switching).toBeUndefined();
        await escape(m);
        for (const draft of ['', 'keep this task']) {
          m.term.feed(draft);
          pressNewTask(m);
          expect(m.app.state().ui.newTask).toBe(draft);
        }
        await escape(m);
        for (const [focus, bytes] of [['help', '\u0001?'], ['files', `${ESC}e`]] as const) {
          m.term.feed(bytes);
          m.app.flush();
          expect(m.app.state().ui.focus).toBe(focus);
          pressNewTask(m);
          expect(sent(m).join('\n')).toContain('one line — what should be done');
          await escape(m);
        }
        expect(m.app.state().ui.motion).toBe(true);
      } finally {
        m.app.quit();
      }
    }
  });

  it.each([
    ['room.clis', 'model service offline', true],
    ['room.clis', 'unexpected response', false],
    ['task.offers', 'model service offline', true],
    ['task.offers', 'unexpected response', false],
  ] as const)('shows %s failure in its existing form: %s', async (method, why, refused) => {
    const m = stand({ size: { cols: 120, rows: 40 }, board: [row('31', 'failed offers')], refuse: (asked) => asked === method && refused ? why : null });
    try {
      await settle();
      if (method === 'room.clis') pressNewTask(m);
      else { focusBoard(m); m.term.feed('s'); m.app.flush(); }
      await settle();
      expect(askedFor(m, method)).toHaveLength(1);
      expect(m.app.state().ui.newPick?.refused).toContain(why);
      expect(m.frame().join('\n')).toContain(why);
    } finally { m.app.quit(); }
  });

  it('draws the cockpit: both sidebar halves, every repo with its branch, and the composer at the foot', async () => {
    const { app, frame } = mount();
    await settle();
    const rows = frame();
    const f = rows.join('\n');
    expect(f).toContain('repos');
    expect(f).toContain('workers');
    expect(f).toContain('delete');
    expect(f).toContain('main');
    // the sidebar's own rule runs down its last column, and the composer is near the foot of the work pane —
    // above its second rule and the status line (the reference CLI's composer, 2026-09-16)
    expect(rows.some((line) => line.includes('│'))).toBe(true);
    expect(rows.slice(-5).some((line) => line.includes('❯'))).toBe(true);
    app.quit();
  });

  it('answers a click on a sidebar row and ignores one on the pane at the same row', async () => {
    const { fake, term, app, frame } = mount();
    await settle();
    const at = frame().findIndex((line) => line.includes('delete'));
    expect(at).toBeGreaterThan(0);
    // Column 80 is deep inside the work pane, on the same screen row as the `delete` repo: not the sidebar's.
    const centre = fake.calls.length;
    click(term, 80, at);
    app.flush();
    await settle();
    expect(fake.calls.slice(centre).filter((c) => c === 'repo.attach')).toEqual([]);
    // The same row inside the sidebar does move the session, so the report itself is reaching the pointer.
    expect(await attached(fake, term, app, at)).toBeGreaterThan(0);
    app.quit();
  });

  // §A2: `briefy` in a folder the daemon has never seen still opens *on that folder*, in three beats: the row is
  // seeded before the daemon has answered, the daemon's own list then draws it — every attached folder is in that
  // list (`repo-rows.ts`) — and a click on it lands on that row. The client no longer puts the row back when the
  // daemon leaves it out: the one folder a daemon omits on purpose is a repo you removed (2026-09-15).
  it('keeps the folder it was started in as the focused repo: seeded first, then as the daemon lists it', async () => {
    // No crew: with nothing selected the dock wears the repo's own name, which is what §A2 is about.
    const fresh = { repo: '/r/fresh', name: 'fresh', attached: true, tasks: 0, counts: {}, branch: 'main' };
    const { app, fake, term } = stand({ repos: [fresh, ...REPOS], repo: '/r/fresh', board: [], size: { cols: 120, rows: 40 } });
    // Before the list lands: the seeded row, with **nothing** on its second line — an empty branch used to draw
    // `no git`, of every repo briefy was started in, for the moment before `repos.list` landed (§4b step 7).
    const first = app.frame();
    const seeded = first.findIndex((line) => line.slice(0, 26).includes('fresh'));
    expect(seeded).toBeGreaterThan(0);
    expect((first[seeded + 1] ?? '').slice(0, 26).trim()).toBe('│');
    await settle();
    app.flush();
    const rows = app.frame();
    const at = rows.findIndex((line) => line.slice(0, 26).includes('fresh'));
    expect(at).toBeGreaterThan(0);
    // The daemon's answer draws its branch under it, and the other repos beside it.
    expect((rows[at + 1] ?? '').slice(0, 26)).toContain('main');
    expect(rows.join('\n')).toContain('┌ fresh ');
    expect(rows.join('\n')).toContain('delete');
    // A click answers with **that** row: the hit indexes the list the frame drew. This one is the folder you stand in,
    // so it goes to its board and attaches nothing again (task row 78); the row under it, another folder, attaches.
    expect(await attached(fake, term, app, at)).toBe(0);
    expect(app.frame().join('\n')).toContain('┌ fresh ');
    const below = app.frame().findIndex((line) => line.slice(0, SIDEBAR_WIDTH).includes('delete'));
    expect(await attached(fake, term, app, below)).toBeGreaterThan(0);
    app.quit();
  });

  // E7, made to hold: a project removed from briefy leaves the sidebar on every client — this one included,
  // however long its pane stands in that folder — and the corner says what happened and the way back.
  it('drops the row of a repo that left briefy even while standing in it, and keeps the pane where it is', async () => {
    let listed = REPOS;
    const { app, fake } = stand({ repos: () => listed, repo: '/r/triage', board: [], size: { cols: 120, rows: 40 } });
    await settle();
    expect(app.frame().some((line) => line.slice(0, 26).includes('triage'))).toBe(true);
    listed = REPOS.filter((r) => r.repo !== '/r/triage');
    fake.emit({ type: 'repo.left', path: '/r/triage', name: 'triage', removed: false, worktrees: 0, bytes: 0, tasks: 3, seq: 1, at: 1 });
    await settle();
    app.flush();
    const rows = app.frame();
    expect(rows.some((line) => line.slice(0, 26).includes('triage'))).toBe(false);
    expect(rows.join('\n')).toContain('┌ triage ');
    expect(rows.join('\n')).toContain('triage is out of the sidebar');
    app.quit();
  });

  // §B10: `+` on the strip opens herdr's small input dialog, and ⏎ opens the tab it names.
  // §5: `+` files a **task**, not a tab. It used to open the reference's name-a-tab prompt prefilled with the
  // ordinal, call `newTab`, and say `tab … opened` — no work was filed anywhere.
  // The capsule (2026-10-13): one bar — who does it on its chip, the line, ↵ — and how the work comes back under it.
  it('+ opens an empty task line that says who does it and how the work comes back', async () => {
    const { term, app, frame } = await atPlus();
    const open = frame().join('\n');
    expect(open).toContain('◆ Briefy ⌄  ');
    expect(open).toContain('one line — what should be done');
    expect(open).toContain('▸ you merge');
    // Nothing typed is nothing to file: the box stays, and says what it wants.
    term.feed('\r');
    app.flush();
    expect(frame().join('\n')).toContain('◆ Briefy ⌄  ');
    expect(frame().join('\n')).toContain('type what the task is');
    app.quit();
  });

  it('Enter files the line as a task, opens its tab at once, and binds it when the id arrives', async () => {
    const { fake, term, app, frame } = await atPlus((method) => (method === 'turn.run' ? { text: '→ implement #57 · add a README', filed: ['57'] } : null));
    term.feed('add a README');
    term.feed('\r');
    app.flush();
    // The turn goes as a **task**, never as a line the router may read as a question.
    expect(fake.asked.find((a) => a.method === 'turn.run')?.params).toMatchObject({ input: 'add a README', kind: 'task' });
    // The tab is on the strip before the daemon has answered, wearing `#…`.
    expect(frame()[0] ?? '').toContain('#…');
    await settle();
    app.flush();
    const strip = frame()[0] ?? '';
    expect(strip).toContain('#57');
    expect(strip).not.toContain('#…');
    // The pane it opened is on that worker, and the toast says the task is queued.
    expect(frame().join('\n')).toContain('#57 queued');
    app.quit();
  });

  // Row 41: a line waits its turn in the daemon now, so the line ahead of this one can file first — and its
  // `task.created` reaches this client while the tab stands pending. The tab is the task its own line filed.
  const AHEAD = { type: 'task.created', taskId: '57', brief: 'the line ahead', compiled: null, seq: 1, at: 1 } as const;
  /** `+` filed on a daemon whose turn answers `answer`, with `heard` arriving while the line waits: the strip and the
   *  whole frame once the answer is in. */
  const filedOn = async (answer: Record<string, unknown>, heard?: typeof AHEAD): Promise<{ readonly strip: string; readonly all: string; readonly calls: readonly string[]; readonly quit: () => void }> => {
    const { fake, term, app, frame } = await atPlus((method) => (method === 'turn.run' ? answer : null));
    term.feed('add a README');
    term.feed('\r');
    if (heard !== undefined) fake.emit(heard);
    await settle();
    app.flush();
    return { strip: frame()[0] ?? '', all: frame().join('\n'), calls: fake.calls, quit: () => { app.quit(); } };
  };

  it('binds the tab to the task its own turn filed, never one the line ahead filed', async () => {
    const f = await filedOn({ text: '→ implement #58 · add a README', filed: ['58'] }, AHEAD);
    expect(f.strip).toContain('#58');
    expect(f.strip).not.toContain('#57');
    f.quit();
  });

  it('an ack that names no task its line filed — a goal, planned behind its card — closes the tab and is said', async () => {
    const f = await filedOn({ text: '→ goal g1: planning "add a README" — the plan card follows', filed: [] });
    expect(f.strip).not.toContain('#…');
    expect(f.all).toContain('the plan card follows');
    f.quit();
  });

  it('from a daemon that names no task, binds the one heard while its line ran', async () => {
    const f = await filedOn({ text: '→ implement #57 · add a README' }, AHEAD);
    expect(f.strip).toContain('#57');
    // The fixture's background history read returns null; its error belongs in Checks, not over this ack.
    expect(f.calls).toContain('task.events');
    expect(f.all).toContain('#57 queued');
    expect(f.all).not.toContain('checks could not be read');
    f.quit();
  });

  // What the owner saw at 16:31 on 2026-09-08: `/model` typed into this box was filed as task #60, a worker read
  // "/model" as the work, added `"model"` to `checks` in `.briefy.json` and committed it. The box refuses it
  // where it stands now: nothing leaves the client, no tab opens, and the line is still there to retype.
  it('refuses a command in place: nothing is sent, no tab opens, and the line stays in the box', async () => {
    const { fake, term, app, frame } = await atPlus();
    term.feed('/model');
    term.feed('\r');
    await settle();
    app.flush();
    const f = frame().join('\n');
    expect(fake.calls.filter((c) => c === 'turn.run')).toEqual([]);
    expect(frame()[0] ?? '').not.toContain('#…');
    expect(f).toContain('that is a command; type it in the composer');
    // In place: the box is still up, with what was typed still in it.
    expect(f).toContain('◆ Briefy ⌄  /model');
    app.quit();
  });

  it('a refusal closes the tab it opened and says why — a tab standing for no work is worse than none', async () => {
    const { term, app, frame } = await atPlus((method) => (method === 'turn.run' ? { text: 'could not file the task: the board is full', finish: 'done', usage: {}, ttftMs: 0, totalMs: 0 } : null));
    term.feed('add a README');
    term.feed('\r');
    await settle();
    app.flush();
    expect(frame()[0] ?? '').not.toContain('#…');
    expect(frame().join('\n')).toContain('could not file the task');
    app.quit();
  });

  // §B7: the card goes on its own, and nothing else is coming to take it away. The clock stops entirely while
  // nothing is running, so a repaint alone drew the same frame from the same stale `now` — and the toast stayed
  // up for the rest of the session (found by driving it, R27).
  it('a toast expires on its own clock, with no key pressed and nothing running', async () => {
    const m = mount();
    const { app, frame } = m;
    await settle();
    // `/pause 3` is answered in the corner alone (pass 4 §2), so the toast is the only place it is said. It was
    // `^A d`'s word, which `say` also puts in the conversation — just above the composer on this tab, where the
    // dock draws no toast repeating it now (task row 62). What expires is the row the dock draws above the
    // composer (row 10, 2026-09-16), so what is read is its own dot, past the sidebar's columns, in the last rows.
    typeLine(m, '/pause 3');
    daemonAnswers(m, { kind: 'command', input: '/pause 3', text: 'paused #3' });
    app.flush();
    const above = (): string => frame().slice(-TOAST_ROWS).map((line) => line.slice(SIDEBAR_WIDTH)).join('\n');
    // Its words, not its dot: the bar under it counts the crew in the same `●` (the design, 2026-10-22).
    expect(above()).toContain('paused #3');
    await new Promise((r) => { setTimeout(r, UI.toastMs + 120); });
    app.flush();
    expect(above()).not.toContain('paused #3');
    app.quit();
  }, UI.toastMs + 2000);

  // §C11: Esc reaches the browser's own reducer rather than closing the dialog over its head. `escapeKey` runs
  // before `dialogKey`, so without a route through `cockpitEscape` a filtered list could only be closed, never
  // unfiltered (found by driving it, R27).
  it('Esc in the folder browser gives the filter up before it gives the dialog up', async () => {
    process.env['BRIEFY_TUI_PICKER'] = '1';
    const { term, app, frame } = mount();
    await settle();
    // `+ new` at the right end of the repos header, found in the frame rather than counted.
    const newRow = frame().findIndex((line) => line.slice(0, 26).includes('+ new'));
    expect(newRow).toBeGreaterThanOrEqual(0);
    click(term, (frame()[newRow] ?? '').indexOf('+ new') + 1, newRow);
    app.flush();
    expect(frame().join('\n')).toContain('add repo');
    term.feed('/');
    term.feed('z');
    app.flush();
    expect(frame().join('\n')).toContain('/z');
    const escaped = async (): Promise<string> => {
      term.feed(ESC);
      await settle();
      app.flush();
      return frame().join('\n');
    };
    // The filter is given up first, and the dialog is still there; the next Esc closes it.
    const once = await escaped();
    expect(once).toContain('add repo');
    expect(once).not.toContain('/z');
    expect(await escaped()).not.toContain('add repo');
    app.quit();
    delete process.env['BRIEFY_TUI_PICKER'];
  });

  // §7: the owner right-clicked a worker, took `diff`, and was thrown off it — the selection dropped, the
  // contextual diff pane closed and the focused pane flipped to a transcript full of raw git output. A reply
  // does not move the selection any more, and `diff` never runs a turn at all.
  it('opens worker Changes from its menu and row, and the whole change only from /diff', async () => {
    const stand = await onWorker31();
    const { fake, term, app, frame } = stand;
    // A room keeps its keys while the row menu is over it. Taking another worker's Changes must leave it.
    fake.emit({ type: 'task.started', taskId: '30', workerId: 'w-30', adapter: 'codex', cwd: '/r/triage', rulesHash: '', cardHash: '', reason: '', light: false, room: true, seq: 90, at: 90 });
    clickOn(stand, 'triage · 30');
    await settle();
    expect(askedFor(stand, 'task.attach')).toEqual([{ taskId: '30' }]);
    term.feed('x');
    app.flush();
    const heldKeys = askedFor(stand, 'task.keys');
    expect(heldKeys).toContainEqual(keysCall('30', 'x'));
    const at = frame().findIndex((line) => line.includes('triage · 31'));
    // Right-click that worker row, then ⏎ twice: down one item to `diff`, and take it.
    rightClick(term, at);
    app.flush();
    expect(askedFor(stand, 'task.detach')).toEqual([]);
    const before = fake.calls.length;
    term.feed(`${ESC}[B`);
    term.feed('\r');
    app.flush();
    await settle();
    const drawn = frame().join('\n');
    expect(fake.calls.slice(before)).not.toContain('turn.run');
    expect(drawn).toContain('#31 ·');
    expect(askedFor(stand, 'task.detach')).toEqual([{ taskId: '30' }]);
    // A command's whole document is retained on this same tab. Both ways back to the worker must select
    // Changes again, even when the task has not changed; a fresh selection alone cannot catch that leak.
    for (const fromMenu of [false, true]) {
      typeLine(stand, '/diff #31');
      await settle();
      expect(frame().join('\n')).toContain('diff · #31');
      expect(frame().join('\n')).not.toContain('#31 ·');
      if (fromMenu) {
        rightClick(term, at);
        term.feed(`${ESC}[B`);
        term.feed('\r');
      } else click(term, 6, at);
      await settle();
      const reopened = frame().join('\n');
      expect(reopened).toContain('#31 ·');
      expect(reopened).not.toContain('diff · #31');
    }
    expect(fake.calls.slice(before)).not.toContain('turn.run');
    typeLine(stand, 'where are the keys');
    await settle();
    expect(askedFor(stand, 'task.keys')).toEqual(heldKeys);
    expect(askedFor(stand, 'turn.run')).toEqual([{ input: 'where are the keys' }]);
    app.quit();
  });

  // The third walk: on a task tab opened for its diff, Esc 3 left a tab `1` reading "no worker on this pane" that no key
  // left; the next `/diff g1` filled it. Esc steps back to the Briefy tab; no pane on the strip is ever emptied.
  // Changed on purpose (fb664f69, walk 6, 2026-11-29): a change the diff command opened goes home in one Esc — it took
  // three presses before, the first only switching the right pane.
  it('goes home from a change /diff opened in one Esc, then lets the selection go — and /diff shows what it opens', async () => {
    const stand = mount((m) => (m === 'task.hunks' ? { checkout: '', hunks: [], findings: [] } : null));
    const empty = (): boolean => stand.app.state().ui.cockpit.tabs.some((t) => Object.entries(t.panes).every(([id, p]) => id === 'diff' || p.subject === null));
    await settle();
    typeLine(stand, '/diff 31');
    await settle();
    const steps: string[] = [];
    for (let i = 0; i < 4; i += 1) {
      await escape(stand);
      const ui = stand.app.state().ui;
      steps.push(`${ui.cockpit.front ? 'briefy' : tabOf(ui.cockpit).focused}:${ui.selected ?? '-'}`);
      expect(empty()).toBe(false);
    }
    expect(steps).toEqual(['briefy:31', 'briefy:-', 'briefy:-', 'briefy:-']);
    expect(stand.frame().join('\n')).not.toContain('no worker on this pane');
    typeLine(stand, '/diff g1');
    await settle();
    expect(stand.app.state().ui.cockpit.front).toBe(false);
    expect(stand.frame().join('\n')).toContain('diff · g1');
    stand.app.quit();
  });

  it('keeps you on the worker you were looking at when a turn starts', async () => {
    const { fake, term, app, frame, at } = await onWorker31();
    click(term, 6, at);
    app.flush();
    expect(frame().join('\n')).toContain('#31 ·');
    // A line typed into the composer: the front answers, and the pane you were on stays where it was.
    term.feed('what is it doing');
    term.feed('\r');
    app.flush();
    fake.emit({ type: 'turn.started', turnId: 't9', kind: 'chat', input: 'what is it doing', seq: 90, at: 90 });
    app.flush();
    await settle();
    expect(frame().join('\n')).toContain('#31 ·');
    app.quit();
  });

  // Changed on purpose (the owner, 2026-11-27): a worker that started took the pane from the one you were reading
  // — a finished task's result gave way to its review as it began. It now takes only a pane that shows nobody; the
  // crew list shows the one that started.
  it('keeps you on the worker you are looking at when another starts, and lists the new one in the crew', async () => {
    const stand = await onWorker31();
    const { fake, app, frame } = stand;
    // On a worker tab — opened by hand, since the Briefy tab stays put (2026-09-25) — a brand new one starts.
    clickOn(stand, 'triage · 30');
    await settle();
    expect(frame().join('\n')).toContain('#30 ·');
    fake.emit({ type: 'task.started', taskId: '99', workerId: 'w-99', adapter: 'codex', cwd: '/r/triage', rulesHash: '', cardHash: '', reason: '', light: false, seq: 90, at: 90 });
    app.flush();
    await settle();
    app.flush();
    expect(frame().join('\n')).toContain('#30 ·');
    expect(frame().join('\n')).not.toContain('#99 ·');
    app.quit();
  });

  // Row 20 (the owner, 2026-09-16): "it should be there until a user removes it, that's the whole point, since
  // each worker has a diff". A finished row stays in the crew; the row menu's last item is the removal, it is the
  // one call and no turn, and the daemon's `task.dismissed` — from this client or another — takes the row and the
  // selection with it, so the diff pane does not stand on a row the crew no longer draws.
  it('keeps a finished row until `remove from the crew`, and lets the selection go when the daemon says it left', async () => {
    const finished = { ...row('31', 'task 31'), state: 'failed', summary: 'killed by you' };
    const stand = mount((m) => (m === 'task.hunks' ? { checkout: '', hunks: [], findings: [] } : null));
    stand.fake.emit({ type: 'task.failed', taskId: '31', message: finished.summary, seq: 88, at: 88 });
    await settle();
    const { fake, term, app, frame } = stand;
    const crew = (): string => frame().map((line) => line.slice(0, SIDEBAR_WIDTH)).join('\n');
    // A stopped row is settled (2026-10-16): folded at the crew's end, under nineteen working rows, until its fold
    // row opens it — the settled rows' one control — and the menu and the removal answer the row drawn there.
    expect(crew()).not.toContain('· 31');
    const header = frame().findIndex((line) => line.slice(0, SIDEBAR_WIDTH).includes(' workers'));
    const toEnd = (): void => {
      for (let i = 0; i < 40; i += 1) wheelDown(term, 10, header + 3);
      app.flush();
    };
    // The crew lists the working rows first (2026-11-11): its header's dropdown and `All` bring the settled ones' fold.
    for (const word of ['▾', 'All']) {
      const y = frame().findIndex((line) => line.slice(0, SIDEBAR_WIDTH).includes(word));
      click(term, (frame()[y] ?? '').indexOf(word), y);
      app.flush();
      await settle();
    }
    toEnd();
    click(term, 3, frame().findIndex((line) => line.slice(0, SIDEBAR_WIDTH).includes('▸ 1 settled')));
    app.flush();
    await settle();
    toEnd();
    const at = frame().findIndex((line) => line.slice(0, SIDEBAR_WIDTH).includes('· 31'));
    // The killed row is still in the crew, wearing its own word — `stopped`, a kill is not a failure (T66 row 2) —
    // and a click on it opens its diff as for a live one.
    expect(frame()[at] ?? '').toContain('stopped');
    click(term, 6, at);
    await settle();
    expect(frame().join('\n')).toContain('#31 ·');
    // Right-click it: the menu's last item is the removal; ⏎ on it asks first, since a removal does not come back
    // (task row 74), and `y` is the one call, never a turn.
    rightClick(term, at);
    expect(frame().join('\n')).toContain('remove from the crew');
    const before = fake.calls.length;
    for (let i = 1; i < ROW_MENU.worker.length; i += 1) term.feed(`${ESC}[B`);
    term.feed('\r');
    app.flush();
    expect(frame().join('\n')).toContain('Remove #31');
    term.feed('y');
    app.flush();
    await settle();
    expect(fake.calls.slice(before)).toEqual(['task.remove']);
    // The daemon writes it and says it; the row leaves the crew here and on every other client, and with it the
    // selection: the pane no longer stands on #31.
    fake.emit({ type: 'task.dismissed', taskId: '31', seq: 89, at: 89 });
    app.flush();
    await settle();
    expect(crew()).not.toContain('· 31');
    expect(frame().join('\n')).not.toContain('#31 ·');
    app.quit();
  });

  it('scrolls the workers half when the wheel is over it', async () => {
    const { term, app, frame } = mount();
    await settle();
    frame();
    // Deep in the workers half: with the halves split at 0.5 the wheel scrolls the half it is over.
    for (let i = 0; i < 4; i += 1) wheelDown(term, 10, 30);
    app.flush();
    // The sidebar's own place moved, without a key being pressed, and the chrome around it did not.
    // The wheel over the sidebar is the sidebar's: the frame it draws afterwards is not the one before it.
    expect(frame().join('\n')).toContain('workers');
    app.quit();
  });
});

// UI slice 7 (design #286), drawn by the real client at the two sizes the owner reads: the board is not on screen at
// either, so the menu is a worker row's in the sidebar, and the confirm is the one its `stop` asks first.
describe.each([{ cols: 80, rows: 24 }, { cols: 120, rows: 40 }])('a worker row’s menu and its stop box at $cols × $rows', (size) => {
  it('says diff, tell, pause and stop, and the box keeps one risk line and two short answers', async () => {
    const { term, app, frame } = stand({ repos: REPOS, board: [row('31', 'task 31')], size });
    await settle();
    rightClick(term, frame().findIndex((line) => line.includes('triage · 31')));
    const menu = frame().join('\n');
    for (const item of ['│ diff ', '│ tell ', '│ pause ', '│ stop ']) expect(menu).toContain(item);
    for (let i = 0; i < ROW_MENU.worker.findIndex((item) => item.label === 'stop'); i += 1) term.feed(`${ESC}[B`);
    term.feed('\r');
    const box = frame().join('\n');
    for (const line of ['Stop #31', 'stops mid-step · files stay · /resume goes on', 'Stop it now?', '❯ 1. No, keep it', '2. Yes, stop it']) expect(box).toContain(line);
    app.quit();
  });
});

describe('the tab strip (the owner, 2026-10-04: "I havent initiated any worker yet i see tab 1")', () => {
  /** The strip's row: the tabs, `+` and `▸ agents` — Briefy's own two stand at the sidebar's foot (task row 70). */
  const strip = (frame: () => readonly string[]): string => frame()[0] ?? '';

  it('opens on the Briefy tab alone with twenty workers running, and a folder added keeps it alone', async () => {
    const m = mount((method) => (method === 'repo.attach' ? { repo: '/r/two', folder: '/r/two', candidate: 'fake:model', adapters: [] } : null));
    const { app, fake, frame } = m;
    await settle();
    expect(strip(frame)).toMatch(/briefy\s+\+/);
    typeLine(m, '/repo add /r/two');
    for (let i = 0; i < 50 && !frame().some((l) => l.includes('┌ two ')); i += 1) await settle();
    expect(fake.calls.filter((c) => c === 'repo.attach')).toHaveLength(1);
    // It opened an empty tab of its own: `1` on the strip, with nothing in it.
    expect(strip(frame)).toMatch(/briefy\s+\+/);
    app.quit();
  });
});

describe.each([{ cols: 60, rows: 24 }, { cols: 80, rows: 24 }, { cols: 140, rows: 40 }])('a line typed while a dialog with no box is up, at $cols columns', (size) => {
  const opened = async (open: (m: ReturnType<typeof stand>) => void, fronts = frontList()): Promise<ReturnType<typeof stand>> => {
    const m = stand({ size, fronts, repos: REPOS });
    await settle();
    open(m);
    return m;
  };
  const typed = (m: ReturnType<typeof stand>, line: string): void => { for (const ch of line) { m.term.feed(ch); m.app.flush(); } };
  const picker = (m: ReturnType<typeof stand>): void => { typeLine(m, '/model'); };
  /** The bar's model name clicked, which opens the usage card; the chat runs on a model the list knows. */
  const list = frontList(), known = { ...list, fronts: list.fronts.map((f, i) => (i === 0 ? { ...f, id: 'fake:model' } : f)) };
  const usage = (m: ReturnType<typeof stand>): void => {
    const at = m.frame().findIndex((l) => l.includes('triage · main')), bar = m.frame()[at] ?? '';
    click(m.term, bar.search(/\S+ │/u), at);
    m.app.flush();
    expect(m.app.state().ui.usage).toEqual({ taskId: null });
  };

  it.each([
    ['the usage card', usage],
    ['the model picker', picker],
  ] as const)('%s closes for it and it is sent whole', async (_name, open) => {
    const m = await opened(open, known);
    try {
      typed(m, 'fix the login');
      expect([m.app.state().ui.usage ?? null, m.app.state().ui.picking]).toEqual([null, false]);
      expect(m.app.state().editor.text).toBe('fix the login');
      expect(m.frame().join('\n')).toContain('fix the login');
      m.term.feed('\r');
      m.app.flush();
      expect(askedFor(m, 'turn.run')).toEqual([{ input: 'fix the login' }]);
    } finally { m.app.quit(); }
  });

  /** The keys of a line as fast as they are typed, with nothing on the clock brought to its end between them. */
  const quick = (m: ReturnType<typeof stand>, line: string): void => { for (const ch of line) m.term.feed(ch); };
  const composed = (m: ReturnType<typeof stand>): string => { m.app.flush(); return m.app.state().editor.text; };

  it.each(['do it now', 'when it fails, retry', 'make it fast', 'mad idea', 'mist', 'so what is left', 'd w'])('keeps %j whole at the usage card, whose own keys are among its letters', async (line) => {
    const m = await opened(usage, known);
    try {
      quick(m, line);
      expect(composed(m)).toBe(line);
      expect(m.app.state().ui.usage ?? null).toBeNull();
      expect(askedFor(m, 'turn.run')).toEqual([]);
    } finally { m.app.quit(); }
  });

  it('puts a word made only of the usage card’s keys in the line on Enter, and sends it on the next', async () => {
    const m = await opened(usage, known);
    try {
      quick(m, 'mad\r');
      expect(composed(m)).toBe('mad');
      expect(askedFor(m, 'turn.run')).toEqual([]);
      m.term.feed('\r');
      expect(askedFor(m, 'turn.run')).toEqual([{ input: 'mad' }]);
    } finally { m.app.quit(); }
  });

  it.each(['2 tests fail', '2fix'])('picks no model for %j, and one for the number alone', async (line) => {
    const m = await opened(picker);
    const picks = (): number => askedFor(m, 'front.select').length + askedFor(m, 'role.set').length;
    try {
      quick(m, line);
      expect(composed(m)).toBe(line);
      expect([m.app.state().ui.picking, picks()]).toEqual([false, 0]);
      m.term.feed('\u0015');
      picker(m);
      m.app.flush();
      quick(m, '2');
      expect(picks()).toBe(0);
      m.app.flush();
      expect(picks()).toBe(1);
    } finally { m.app.quit(); }
  });

  it('turns the usage card’s pages on one key, with nothing in the line', async () => {
    const m = await opened(usage, known);
    try {
      typed(m, 'd');
      expect(m.app.state().ui.usage).toEqual({ taskId: null, page: 'details' });
      typed(m, 'w');
      expect(m.app.state().ui.usage).toEqual({ taskId: null, page: 'workers' });
      expect(m.app.state().editor.text).toBe('');
    } finally { m.app.quit(); }
  });

  it('a command typed at the model picker lands in the composer on Enter, unsent, and still searches until then', async () => {
    const m = await opened(picker);
    try {
      typed(m, '/role worker');
      expect(m.app.state().ui.pickQuery).toBe('role worker');
      expect(m.frame().join('\n')).toContain('No matching models');
      m.term.feed('\r');
      await settle();
      expect([m.app.state().ui.picking, m.app.state().editor.text]).toEqual([false, '/role worker']);
      expect(m.frame().join('\n')).toContain('/role worker');
      expect(askedFor(m, 'role.set')).toEqual([]);
    } finally { m.app.quit(); }
  });

  it('the first run’s picker stays for its answer and the command waits in the composer', async () => {
    const m = await opened(() => undefined, frontList({ worker: 'v:small', by: 'follows the model you chose', chosen: false }));
    try {
      hand(m, '/role worker');
      expect([m.app.state().ui.picking, m.app.state().ui.pickQuery ?? null, m.app.state().editor.text]).toEqual([true, null, '/role worker']);
    } finally { m.app.quit(); }
  });
});
