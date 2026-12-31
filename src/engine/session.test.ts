// One session, every repo (M17 17.1): a switch rebuilds the room, the tree, the cards and the dial for the other
// repo, keeps the composer's draft per repo, and names the new repo on every frame.
import { describe, expect, it, vi } from 'vitest';
import { createSession, type ClientProps, type Session } from './session.js';
import { planFrame, type Painted } from '../ui/screens/frame.js';
import { compose } from './grid.js';
import { movedCell } from '../ui/paint/moving.js';
import { sameData } from '../core/json.js';
import { advance } from './motion.js';
import { boardRow } from '../evals/board-fixture.js';
import { liveTasks } from '../ui/screens/live.js';
import { tasksScreen } from '../ui/screens/tasks.js';
import { textOf, widthOf } from '../ui/paint/model.js';
import { UI } from '../core/budgets.js';
import { questionOf, type Attachment } from './attach.js';
import { askHere, dropHere } from './local-card.js';
import { hereRepo } from '../ui/live.js';
import { boardOf, needsYou } from '../ui/screens/board-model.js';
import { sidebarOf } from '../ui/screens/live-sidebar.js';
import { fakeClient, frontList, TEST_CAPS, workerStarted } from '../evals/frame-fixture.js';
import { reduceEditor, type Editor, type EditorAction } from '../ui/editor.js';
import { updateDraft } from './card-line.js';
import { landed, restored } from './switch.js';
import { restoreClient, takeUpdate, updateCard, type ReloadState } from './reload.js';
import { carriedFrom } from '../ui/card-queue.js';
import type { Question } from '../ui/state.js';
import { MASKED, type Stamped } from '../core/events.js';
import { NO_KEYS } from '../ui/key-flags.js';

/** A session attached to p-map on a client that answers nothing. */
// #496: what plans a frame and what walks a plan, counted where the session calls them. `sameData` recurses through
// its own binding, so its count is the walks `living.ts steady` starts over a whole plan.
vi.mock('../ui/screens/frame.js', async (orig) => {
  const m = await orig<typeof import('../ui/screens/frame.js')>();
  return { ...m, planFrame: vi.fn(m.planFrame) };
});
vi.mock('../core/json.js', async (orig) => {
  const m = await orig<typeof import('../core/json.js')>();
  return { ...m, sameData: vi.fn(m.sameData) };
});
// E171: a task row is built where its name is read, and the board where `boardOf` runs — counted, not recorded, because
// the case it guards was millions of builds.
const built = vi.hoisted(() => ({ rows: 0, boards: 0 }));
vi.mock('../ui/tree.js', async (orig) => {
  const m = await orig<typeof import('../ui/tree.js')>();
  return { ...m, namedOf: (t: Parameters<typeof m.namedOf>[0]) => { built.rows += 1; return m.namedOf(t); } };
});
vi.mock('../ui/screens/board-model.js', async (orig) => {
  const m = await orig<typeof import('../ui/screens/board-model.js')>();
  return { ...m, boardOf: (...a: Parameters<typeof m.boardOf>) => { built.boards += 1; return m.boardOf(...a); } };
});

const booted = (fake = fakeClient(() => null), over: Partial<ClientProps> = {}) => {
  const props: ClientProps = { client: fake.client, caps: TEST_CAPS, ...attachment('/home/dev/p-map', 'fake:one'), ...over };
  return createSession(props, { cols: 100, rows: 30 });
};

const attachment = (repo: string, candidate: string): Attachment => ({ repo, candidate, adapters: ['raw-openai'], pending: [], fronts: null, board: [], profile: 'auto-edits', tail: [] });

describe('session.event across repos', () => {
  it('keeps a foreign card and a foreign worker out of the room; the shared WIP count crosses', () => {
    const s = booted();
    s.event({ type: 'permission.request', requestId: 'r1', taskId: '9', workerId: 'w9', tool: 'bash', what: 'git push', blastRadius: 'outside', reversible: true, input: {}, seq: 1, at: 1, repo: '/home/dev/p-limit' });
    expect([s.state().screen.questions, s.state().screen.elsewhere.map((q) => [q.questionId, q.repo])]).toEqual([[], [['r1', '/home/dev/p-limit']]]);
    expect(Object.keys(s.state().tree.workers)).toEqual([]);
    s.event({ type: 'wip.changed', taken: 4, waiting: 1, limit: 6, seq: 2, at: 2, repo: '/home/dev/p-limit' });
    expect(s.state().tree.wip).toEqual({ taken: 4, waiting: 1, limit: 6 });
    s.event({ type: 'permission.decision', requestId: 'r1', decision: 'deny', seq: 3, at: 3, repo: '/home/dev/p-limit' });
    expect(s.state().screen.elsewhere).toEqual([]);
  });

  // Every kind of card takes one road, live or read off `status` by a window opened later.
  it.each(['permission', 'question', 'plan'] as const)('opens a %s card only in its own repo’s window, and says elsewhere who waits', (kind) => {
    const wire = { questionId: 'q1', text: 'reach unpkg.com?', options: ['once', 'no'], kind, repo: '/w/kanban' };
    const live = (repo: string): Session => { const s = booted(undefined, attachment(repo, 'fake:one')); s.event({ type: 'question.asked', ...wire, seq: 1, at: 1 }); return s; };
    const later = (repo: string): Session => { const s = booted(undefined, attachment(repo, 'fake:one')); restored(s, { pending: [questionOf(wire)], repo }); return s; };
    const seen = (s: Session): unknown => {
      const board = boardOf(s.frame(), { focused: false });
      return { card: s.derived().question?.questionId, needs: needsYou(board), goes: board.rows.flatMap((r) => (r.repo === undefined ? [] : [[r.title, ...r.chips.map((c) => c.line)]])) };
    };
    for (const open of [live, later]) {
      expect(seen(open('/w/checker'))).toEqual({ card: undefined, needs: 1, goes: [['kanban', '/repo /w/kanban']] });
      expect(seen(open('/w/kanban'))).toMatchObject({ card: 'q1', goes: [] });
    }
    const s = live('/w/checker');
    s.setExtra((x) => ({ ...x, repos: [...hereRepo('/w/checker'), ...hereRepo('/w/kanban')] }));
    expect(sidebarOf(s.frame()).repos.map((r) => [r.name, r.state, r.asks])).toEqual([['checker', 'idle', undefined], ['kanban', 'blocked', true]]);
    s.event({ type: 'question.answered', questionId: 'q1', answer: 'no', seq: 2, at: 2, repo: '/w/kanban' });
    expect(seen(s)).toEqual({ card: undefined, needs: 0, goes: [] });
  });

  /** A window on one repo, while another's card is up. */
  const besideKanban = (): Session => {
    const s = booted(undefined, attachment('/w/checker', 'fake:one'));
    s.event({ type: 'question.asked', questionId: 'q1', text: 'reach unpkg.com?', options: ['once', 'no'], seq: 1, at: 1, repo: '/w/kanban' });
    return s;
  };

  it('opens a card once you go to its repo, and leaves it open there when you come away', () => {
    const s = besideKanban();
    landed(s, attachment('/w/kanban', 'fake:one'), carriedFrom(s.state().screen));
    expect(s.derived().question?.questionId).toBe('q1');
    expect(s.restore('/w/checker')).toBe(true);
    expect([s.derived().question, s.state().screen.elsewhere.length]).toEqual([null, 1]);
    // Answered in its own window meanwhile: going back does not bring it up again.
    s.event({ type: 'question.answered', questionId: 'q1', answer: 'no', seq: 2, at: 2, repo: '/w/kanban' });
    expect(s.restore('/w/kanban')).toBe(true);
    expect(s.derived().question).toBeNull();
  });

  it('gives back the chat’s own card about a folder with no window yet, on a reconnect after its turn ended', () => {
    const card = questionOf({ questionId: 'q1', text: 'set up git?', options: ['y', 'n'], repo: '/w/new', callId: 'c1', turnId: 't1' });
    expect(card.turnId).toBe('t1');
    // A card a command of the CLI's own raised says so after a reconnect too.
    expect([card.cliOwn, questionOf({ questionId: 'q2', text: 'copy it?', options: ['y', 'n'], turnId: 't1', cliOwn: true }).cliOwn]).toEqual([undefined, true]);
    const tail = [
      { type: 'tool.called' as const, turnId: 't1', callId: 'c1', name: 'delegate', input: {}, seq: 1, at: 1, repo: '/w/checker' },
      { type: 'turn.started' as const, turnId: 't2', kind: 'chat' as const, input: 'and then?', seq: 2, at: 2, repo: '/w/checker' },
    ];
    const s = booted(undefined, attachment('/w/checker', 'fake:one'));
    landed(s, { ...attachment('/w/checker', 'fake:one'), pending: [card], tail }, []);
    expect(s.derived().question?.questionId).toBe('q1');
  });

  it('keeps what other repos wait on when a card of this window’s own goes up and down', () => {
    const s = besideKanban();
    askHere(s, { questionId: 'mine', text: 'sign in?', options: ['yes'] }, () => undefined);
    updateCard(s);
    dropHere(s, 'mine');
    expect(s.state().screen.elsewhere.map((q) => q.questionId)).toEqual(['q1']);
  });

  it('draws the review places the daemon says beside the workers’ on the board, and nothing for an idle review lane', () => {
    const s = booted();
    const rows = (width?: number): readonly string[] =>
      tasksScreen({ ...liveTasks({ tree: s.state().tree, waiting: new Set(), stopping: new Set(), now: 0, selected: null, repo: 'p-map', adapters: [] }), ...(width === undefined ? {} : { width }) }).rows.map(textOf);
    const header = (): string => rows()[0] ?? '';
    s.event({ type: 'wip.changed', taken: 4, waiting: 1, limit: 6, reviews: { taken: 0, waiting: 0, limit: 6 }, seq: 1, at: 1, repo: '/home/dev/p-limit' });
    expect(header()).toMatch(/slots \S+ 4\/6 +today/u);
    s.event({ type: 'wip.changed', taken: 4, waiting: 1, limit: 6, reviews: { taken: 2, waiting: 1, limit: 6 }, seq: 2, at: 2, repo: '/home/dev/p-limit' });
    expect(s.state().tree.reviews).toEqual({ taken: 2, waiting: 1, limit: 6 });
    expect(header()).toMatch(/slots \S+ 4\/6 +reviews \S+ 2\/6 +today/u);
    // Narrower than the gauges, the numbers stay and the facts wrap: no row is wider than the screen, none is cut.
    for (const width of [56, 40, 28]) {
      const top = rows(width).slice(0, rows(width).findIndex((line) => line.includes('today')) + 1);
      expect(top.filter((line) => widthOf(line) > width)).toEqual([]);
      expect(top.join(' ')).toMatch(/tasks +p-map +slots 4\/6 +reviews 2\/6 +today \S+/u);
    }
  });
});

// E52 S8, 2026-10-16: the plan drew at 0 and the client at the wall, so a call stamped at 0 read `497807h57m`.
describe('the clock a session reads', () => {
  it('is the injected one where there is one, and the wall’s otherwise', () => {
    const at = (now?: () => number): number => booted(undefined, now === undefined ? {} : { now }).state().now;
    expect(at(() => 0)).toBe(0);
    expect(at(() => 15_000)).toBe(15_000);
    const before = Date.now();
    expect(at()).toBeGreaterThanOrEqual(before);
  });
});

describe('a session booted on a repo in shadow', () => {
  it('opens with the rate and the switch the daemon said, not with shadow off', () => {
    const fake = fakeClient(() => null);
    const shadow = { state: 'shadow', line: 'shadow: agreed 19 of 20', mayConfirm: true } as const;
    const s = createSession({ client: fake.client, caps: TEST_CAPS, ...attachment('/home/dev/p-map', 'fake:one'), shadow }, { cols: 100, rows: 30 });
    expect(s.state().ui.shadow).toEqual(shadow);
  });
});

describe('session.reattach', () => {
  it('moves the frame to the other repo and keeps a draft per repo', () => {
    const s = booted(undefined, { now: () => 1_000 });
    s.updateEditor((e) => reduceEditor(e, { type: 'insert', text: 'half a line for p-map' }));
    expect(s.frame().cwd).toBe('p-map');
    expect(s.frame().live.repo).toBe('p-map');

    s.reattach({ ...attachment('/home/dev/p-limit', 'fake:two'), profile: 'plan' });
    const f = s.frame();
    expect(f.cwd).toBe('p-limit');
    expect(s.state().attached).toEqual({ repo: '/home/dev/p-limit', folder: '/home/dev/p-limit', candidate: 'fake:two', adapters: ['raw-openai'], terminals: [] });
    // The other repo's dial, its own room, an empty composer — the draft waits with p-map.
    expect(s.state().ui.profile).toBe('plan');
    expect(s.state().editor.text).toBe('');
    expect(s.state().screen.candidate).toBe('fake:two');
    expect(s.state().places['/home/dev/p-map']?.cockpit.boardSeen).toBe(1_000);

    s.reattach(attachment('/home/dev/p-map', 'fake:one'));
    expect(s.frame().cwd).toBe('p-map');
    expect(s.state().editor.text).toBe('half a line for p-map');
    expect(s.state().ui.profile).toBe('auto-edits');
    expect(s.state().ui.cockpit.boardSeen).toBe(1_000);
  });
});

describe('the first-run picker across a re-attach', () => {
  it('stays closed once this client closed it: whether it is open is the client’s, like the layout', () => {
    // The picker at boot, Esc, a task line on an empty folder — the folder is born a repo, the client re-attaches, and
    // the daemon still says no front was chosen. The picker must not come back under the card that has just arrived,
    // invisible, and eat every letter typed at the card.
    const fake = fakeClient(() => null);
    const firstRun = frontList({ worker: 'v:small', by: 'follows the model you chose', chosen: false });
    const s = createSession({ client: fake.client, caps: TEST_CAPS, ...attachment('/tmp/f_new', 'fake:one'), fronts: firstRun }, { cols: 120, rows: 40 });
    expect(s.state().ui.picking).toBe(true);
    s.patch({ picking: false, pick: -1, pickFor: 0 });
    s.reattach({ ...attachment('/tmp/f_new', 'fake:one'), fronts: firstRun });
    expect(s.state().ui.picking).toBe(false);
  });
});

describe('a line begun in the composer (task row 128)', () => {
  it('asks the daemon once for an agent as its first character lands, and again for the next line', () => {
    const fake = fakeClient(() => null);
    const s = booted(fake);
    const typed = (text: string): void => {
      s.updateEditor((e) => ({ ...e, text, cursor: text.length }));
    };
    const asked = (): number => fake.calls.filter((m) => m === 'draft.begun').length;
    typed('   ');
    expect(asked()).toBe(0);
    for (const text of ['a', 'ad', 'add a flag']) typed(text);
    expect(asked()).toBe(1);
    typed('');
    typed('n');
    expect(asked()).toBe(2);
  });
});

// E171, 2026-10-19: every streamed worker.text was a new state, and the client built every task's row again for it — on
// the stand a whole core per client under 5 repos × 2,000 tasks, and a click waited out the 10 s timeout. A row is
// built when what it reads moves: the tree's order and that task's own fields.
describe('the rows of a 2,000-task board while a worker streams', () => {
  const REPO = '/home/dev/p-map';
  const TASKS = 2000;
  const STREAMED = 1000;
  const streaming = () => {
    const s = booted(undefined, { board: Array.from({ length: TASKS - 1 }, (_, i) => boardRow(i, 'done')) });
    for (const e of workerStarted({ taskId: 't1', workerId: 'w1', at: 1 })) s.event({ ...e, repo: REPO });
    return s;
  };
  const said = (s: Session, i: number): void => {
    s.event({ type: 'worker.text', taskId: 't1', workerId: 'w1', text: ` step ${String(i)} done.`, seq: 3 + i, at: 2 + i, repo: REPO });
  };

  it('builds no row for 1,000 worker.text events, one for a renamed task, and a row for a new one in its place', () => {
    const s = streaming();
    expect(s.derived().rows).toHaveLength(TASKS);
    built.rows = 0;
    for (let i = 0; i < STREAMED; i += 1) {
      said(s, i);
      s.derived();
    }
    expect(built.rows).toBe(0);
    // What the stream says still reaches what draws the worker: the live panel's sub-row, off this state's frame.
    expect(s.frame().live.tree.workers['w1']?.now).toContain(`step ${String(STREAMED - 1)} done`);
    s.event({ type: 'task.renamed', taskId: '7', name: 'limiter', seq: 9000, at: 9000, repo: REPO });
    expect(s.derived().rows.find((r) => r.taskId === '7')).toMatchObject({ name: 'limiter' });
    expect(built.rows).toBe(1);
    s.event({ type: 'task.created', taskId: 't2', brief: 'a second task', compiled: null, seq: 9001, at: 9001, repo: REPO });
    expect(s.derived().rows.map((r) => r.taskId).slice(-2)).toEqual(['t1', 't2']);
    expect(built.rows).toBe(2);
  });

  // …and none for a key that does not read it (2026-10-23): a letter typed into the composer laid the board out too.
  it('builds the keymap’s board once per frame, however many keys read it, and none for a key that does not', () => {
    const s = streaming();
    expect(s.keyContext('', NO_KEYS).board).toBeDefined();
    built.boards = 0;
    for (let i = 0; i < 3; i += 1) expect(s.keyContext('j', NO_KEYS).board).toBeDefined();
    expect(built.boards).toBe(0);
    said(s, 0);
    s.keyContext('j', NO_KEYS);
    expect(built.boards).toBe(0);
    expect(s.keyContext('j', NO_KEYS).board).toBeDefined();
    expect(built.boards).toBe(1);
  });
});

// S167, 2026-10-16: an idle client with work queued ticks its living clock eight times a second, and each tick was a
// new state that rebuilt the whole frame — on the stand 60% of the client's time, and a major collection holding the
// loop 100–600 ms about once a minute. A frame is planned again only when the picture can have moved.
describe('the living clock on an idle screen', () => {
  const STEP = 125;
  const TICKS = 80;
  /** A booted session's overlay closes over its first two frames: real motion, planned every frame. */
  const SETTLING = 2;
  const queued = { ...boardRow(600, 'done'), state: 'queued', workerId: null };
  /** A session on the given board and an injected clock, ticked as `loop.ts` ticks it: how many times its plan changed,
   *  and how many times the picture it draws — every glyph and its ink — changed. */
  const ticked = (board: ClientProps['board'], during: (s: Session, now: number) => void = () => undefined) => {
    let now = 1_000_000;
    const s = booted(undefined, { board, now: () => now });
    let plan = s.plan();
    let picture = JSON.stringify(plan);
    let planned = 0;
    let drawn = 0;
    for (let i = 0; i < TICKS; i += 1) {
      now += STEP;
      s.set({ now, motion: advance(s.state().motion, s.targets(), now) });
      during(s, now);
      const next = s.plan();
      const seen = JSON.stringify(next);
      if (next !== plan && i >= SETTLING) planned += 1;
      if (seen !== picture && i >= SETTLING) drawn += 1;
      plan = next;
      picture = seen;
    }
    return { s, planned, drawn };
  };

  it('plans nothing again while nothing drawn moves: no tick rebuilds it, and a wall second hands the painted plan back', () => {
    const board = [...Array.from({ length: 600 }, (_, i) => boardRow(i, 'done')), queued];
    const { s, planned, drawn } = ticked(board);
    expect(s.living()).toBe(true);
    expect(drawn).toBe(0);
    expect(planned).toBe(0);
  });

  // Changed on purpose (the alive design, 2026-10-23): a living glyph's step is drawn on the painted cells it landed on
  // (`paint/moving.ts`, `paint.ts moved`), so a turn that thinks plans no frame for it — and the picture still moves.
  it('plans no frame for a living glyph\'s step: the glyph moves on the cells it was painted on', () => {
    const { s, planned } = ticked([], (s) => {
      if (!s.state().screen.busy) s.event({ type: 'turn.started', turnId: 't1', kind: 'chat', input: 'hello', seq: 1, at: 1 });
    });
    expect(planned).toBe(0);
    const moving = s.plan().flatMap((r) => r.line).filter((span) => span.live !== undefined);
    expect(moving.map((span) => span.live?.kind)).toEqual(expect.arrayContaining(['star', 'sweep']));
  });

  it('takes a toast down when its own clock runs out, not at the next second', () => {
    let gone = -1;
    ticked([], (s, now) => {
      if (now === 1_000_000 + STEP) s.setExtra((x) => ({ ...x, outcomes: [{ text: 'said once', at: now - UI.toastMs + STEP * 2 + 1, undo: '' }] }));
      if (gone < 0 && !s.plan().some((r) => r.line.some((span) => span.text.includes('said once')))) gone = now;
    });
    expect(gone).toBe(1_000_000 + STEP * 4);
  });

  // The first-time walk, 2026-11-28: idle after a chat answer, the loop's clock had stopped and nothing woke it, so the
  // dock's "back to your size in 20s" stood for 36 s. The session says when the picture next changes by the clock alone.
  it('says when an idle screen must draw again after an answer, and asks for nothing once it has', () => {
    let now = 1_000_000;
    const s = booted(undefined, { now: () => now });
    s.event({ type: 'turn.started', turnId: 't1', kind: 'chat', input: 'what is this', seq: 1, at: now - 1_000, repo: '/home/dev/p-map' });
    s.event({ type: 'turn.delta', turnId: 't1', text: 'A link box.', seq: 2, at: now - 100, repo: '/home/dev/p-map' });
    s.event({ type: 'turn.done', turnId: 't1', usage: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 }, ttftMs: 1, totalMs: 1_000, seq: 3, at: now, repo: '/home/dev/p-map' });
    s.set({ now });
    expect(s.derived().idle).toBe(true);
    const wake = s.wakeAt();
    expect(wake).toBeGreaterThan(now);
    expect(wake).toBeLessThanOrEqual(now + 20_000);
    now = 1_000_000 + 30_000;
    s.set({ now });
    expect(s.wakeAt()).toBe(Infinity);
  });
});

// Walk 5: the frame clock stands still on a quiet screen, and `^C ^C` was timed by it — the second press could read a gap
// a whole idle spell long and ask again instead of quitting.
describe('a key’s clock', () => {
  it('is the moment the key was pressed, never the last frame’s', () => {
    let now = 1_000_000;
    const s = booted(undefined, { now: () => now });
    now += 60_000;
    expect(s.state().now).toBe(1_000_000);
    expect(s.keyContext('c', { ...NO_KEYS, ctrl: true }).now).toBe(1_060_000);
  });
});

// #496, 2026-10-17: past S167 every idle wall second still planned the frame and walked the plan to hand back the one
// painted, 200–300 ms of CPU each ten seconds on the stand. A second that changes no word drawn plans nothing; every
// real change still does.
/** A plan as the terminal shows it at `now`: composed, its moving cells drawn at that moment, every cell's look. */
const pictured = (plan: readonly Painted[], now: number): readonly string[] =>
  compose(plan, { cols: 100, rows: 30, ground: '' }).cells.map((cell) => movedCell(cell, now)).map((cell) => `${cell.ch}|${cell.fg}|${cell.bg}|${String(cell.bold)}${String(cell.dim)}`);

describe('an idle second on the #496 stand', () => {
  const STEP = 125;
  const TICKS = 80;
  const E = 1_000_000;
  /** Every age over an hour, so the next word to change is the minute's, about 55 s away. */
  const HOUR_ON = E + 3_605_000;
  const MINUTE_ON = E + 3_660_000;
  const REPO = '/home/dev/p-map';
  const SECOND = 1000;
  /** A session on a running task, ticked as `loop.ts` ticks it; `plans` counts the frames planned and the plan
   *  walks since the last ask. */
  const stand = () => {
    let now = HOUR_ON;
    const s = booted(undefined, { now: () => now });
    // Replayed as `loop.ts` replays the tail: a worker running, quiet for an hour.
    for (const e of workerStarted({ taskId: 't1', workerId: 'w1', at: E })) s.event({ ...e, repo: REPO }, { replayed: true });
    s.plan();
    const tick = (to = now + STEP) => {
      now = to;
      s.set({ now, motion: advance(s.state().motion, s.targets(), now) });
      s.plan();
    };
    // The overlay closing on its first frames is real motion: it settles before anything is counted.
    for (let i = 0; i < TICKS; i += 1) tick();
    const plans = () => {
      const n = { planned: vi.mocked(planFrame).mock.calls.length, walked: vi.mocked(sameData).mock.calls.length };
      vi.mocked(planFrame).mockClear();
      vi.mocked(sameData).mockClear();
      return n;
    };
    plans();
    return { s, tick, plans };
  };

  it('plans no frame and walks no plan for ten idle seconds, and plans again when the minute it reads moves', () => {
    const { s, tick, plans } = stand();
    for (let i = 0; i < TICKS; i += 1) tick();
    expect(s.living()).toBe(true);
    expect(plans()).toEqual({ planned: 0, walked: 0 });
    tick(MINUTE_ON);
    expect(plans().planned).toBeGreaterThan(0);
  });

  it.each<[string, (s: Session) => void]>([
    ['an event', (s) => { s.event({ type: 'task.created', taskId: 't2', brief: 'a second task', compiled: null, seq: 3, at: E, repo: REPO }); }],
    ['a resize', (s) => { s.set({ size: { cols: 120, rows: 40 } }); }],
    ['a key typed', (s) => { s.updateEditor((e) => ({ ...e, text: 'a', cursor: 1 })); }],
    ['an RPC answer', (s) => { s.setExtra((x) => ({ ...x, files: ['src/a.ts'] })); }],
  ])('still plans the frame on %s', (_, change) => {
    const { s, tick, plans } = stand();
    tick();
    expect(plans().planned).toBe(0);
    change(s);
    s.plan();
    expect(plans().planned).toBe(1);
  });

  // The truth for a due nobody asked for: a session planned afresh every step, read beside the kept one. It comes from
  // its own module graph — the dues are module-global, so two sessions in one graph take each other's and hide a miss.
  it('draws at every wall second what a session planned afresh every step draws', async () => {
    vi.resetModules();
    const fresh = await import('./session.js');
    let now = E + 3_590_000;
    // Two workers: one quiet for seconds, one whose quiet crosses the hour while the clock runs.
    const tail = [...workerStarted({ taskId: 't1', workerId: 'w1', at: E }), ...workerStarted({ taskId: 't2', workerId: 'w2', at: now - 30_000 }).map((e) => ({ ...e, seq: e.seq + 2 }))];
    const open = (create: typeof createSession): Session => {
      const s = create({ client: fakeClient(() => null).client, caps: TEST_CAPS, ...attachment(REPO, 'fake:one'), now: () => now }, { cols: 100, rows: 30 });
      for (const e of tail) s.event({ ...e, repo: REPO }, { replayed: true });
      return s;
    };
    const kept = open(createSession);
    const truth = open(fresh.createSession);
    const TOAST_AT = 40;
    let compared = 0;
    for (let i = 0; i < TICKS * 2; i += 1) {
      now += STEP;
      for (const s of [kept, truth]) {
        s.set({ now, motion: advance(s.state().motion, s.targets(), now) });
        if (i === TOAST_AT) s.setExtra((x) => ({ ...x, outcomes: [{ text: 'said once', at: now, undo: '' }] }));
      }
      truth.set({ size: { ...truth.state().size } });
      const drawn = kept.plan();
      const due = truth.plan();
      if (now % SECOND === 0) {
        // What is drawn: the plan's moving cells as the painter draws them at this moment (`paint.ts moved`).
        expect(pictured(drawn, now), `at ${String(now - E)} ms`).toEqual(pictured(due, now));
        compared += 1;
      }
    }
    expect(compared).toBe(TICKS / 4);
  });
});

// A key half typed into its card stayed in the composer when the card went: drawn, sent as a line, kept for a reload.
describe('a key half typed into its card', () => {
  const SECRET = 'sk-test-synthetic-only';
  const DRAFT = 'fix the login';
  const HERE = '/home/dev/p-map';
  const KEY: Question = { questionId: 'key-1', text: 'Paste your key', options: [], kind: 'question', secret: true, repo: HERE };
  const typed = (s: Session, ...actions: readonly EditorAction[]): void => { for (const a of actions) s.updateEditor((e) => reduceEditor(e, a)); };
  const cards = (s: Session, ...questions: readonly Question[]): void => { s.dispatch({ type: 'local.restore', questions }); };
  /** The line is still the card's, the half-typed key in it; then every card goes, and this is the editor left. */
  const afterTheKey = (s: Session): Editor => {
    expect(s.state().editor.text).toBe(SECRET);
    cards(s);
    return s.state().editor;
  };
  /** A draft of yours — one kill and a line of it stashed too — and then the card, with a key typed into it. */
  const half = (how: readonly EditorAction[] = [], over: Partial<ClientProps> = {}) => {
    const s = booted(undefined, over);
    typed(s, { type: 'insert', text: 'kept aside' }, { type: 'stash' }, { type: 'insert', text: `${DRAFT} now` }, { type: 'killWordBack' }, { type: 'backspace' });
    const draft = s.state().editor;
    cards(s, KEY);
    typed(s, { type: 'insert', text: SECRET }, ...how);
    expect(JSON.stringify(s.state())).toContain(SECRET);
    return { s, draft };
  };
  const PUT_AWAY: readonly (readonly EditorAction[])[] = [[], [{ type: 'stash' }], [{ type: 'killToStart' }], [{ type: 'killToStart' }, { type: 'yank' }], [{ type: 'set', text: '' }], [{ type: 'insert', text: 'x\ny\nz' }]];
  const ROADS: Readonly<Record<string, (s: Session) => void>> = {
    'answered elsewhere': (s) => { s.event({ type: 'question.answered', questionId: KEY.questionId, answer: '•••', seq: 2, at: 2, repo: HERE }); },
    'gone from a reconnect': (s) => { landed(s, attachment(HERE, 'fake:one'), []); },
    'gone from a resume': (s) => { cards(s); },
    'put away': (s) => { s.patch({ cardHidden: KEY.questionId }); },
    'under a card that is another’s': (s) => { cards(s, { ...KEY, questionId: 'key-2' }); cards(s); },
    'left for another project and back': (s) => { s.reattach(attachment('/home/dev/p-limit', 'fake:two')); s.restore(HERE); cards(s); },
  };

  for (const [road, go] of Object.entries(ROADS)) {
    it(`goes with it: ${road}, however the key was put away, and your draft is as you left it`, () => {
      for (const how of PUT_AWAY) {
        const { s, draft } = half(how);
        go(s);
        expect(JSON.stringify(s.state())).not.toContain(SECRET);
        expect(s.state().editor).toEqual(draft);
      }
    });
  }

  it('is nowhere in a project you have left', () => {
    const { s, draft } = half();
    s.reattach(attachment('/home/dev/p-limit', 'fake:two'));
    expect(JSON.stringify(s.state())).not.toContain(SECRET);
    expect(s.state().places[HERE]?.editor).toEqual(draft);
  });

  it('is not what the next card’s answer starts with', () => {
    const { s } = half();
    cards(s, { ...KEY, questionId: 'key-2' });
    expect(s.state().editor.text).toBe('');
  });

  it('stays where a reconnect brings its own card back', () => {
    const { s, draft } = half();
    landed(s, { ...attachment(HERE, 'fake:one'), pending: [KEY] }, []);
    expect(afterTheKey(s)).toEqual(draft);
  });

  it('is not carried by a reload, which takes your draft — past a card that is up by then too', () => {
    const taken: ReloadState[] = [];
    const { s, draft } = half([], { reload: (kept) => { taken.push(kept); } });
    takeUpdate(s, () => undefined);
    expect(JSON.stringify(taken)).not.toContain(SECRET);
    const [kept] = taken;
    if (kept === undefined) throw new Error('no reload handoff');
    const next = booted();
    cards(next, KEY);
    restoreClient(next, kept);
    expect(next.state().editor.text).toBe('');
    cards(next);
    expect(next.state().editor).toMatchObject({ text: DRAFT, stashed: draft.stashed });
  });

  it('is apart from words put back in the composer meanwhile', () => {
    const { s } = half();
    updateDraft(s, (e) => reduceEditor(e, { type: 'set', text: 'from my editor' }));
    expect(afterTheKey(s).text).toBe('from my editor');
  });
});

describe('↑ in a folder this window had not visited', () => {
  const HERE = '/w/checker';
  type Line = Pick<Extract<Stamped, { type: 'turn.started' }>, 'kind' | 'input' | 'from' | 'typed'>;
  const said = (...lines: readonly Line[]): readonly Stamped[] => lines.map((line, i) => ({ type: 'turn.started', turnId: `t${String(i)}`, ...line, seq: i + 1, at: i + 1, repo: HERE }));

  it('offers the lines typed there before, and no other sender’s, no button’s and no answer to a secret card', () => {
    const tail: readonly Stamped[] = [
      ...said(
        { kind: 'chat', input: 'kept before rows said who typed them' },
        { kind: 'chat', input: 'fix the login', typed: 'window' },
        { kind: 'chat', input: 'from the phone', from: 'your phone' },
        { kind: 'chat', input: 'from a script', from: 'briefy say' },
        { kind: 'event', input: 'news of your own work', typed: 'here' },
        { kind: 'command', input: '/status', typed: 'here' },
        { kind: 'command', input: '!npm test', typed: 'here' },
        { kind: 'task', input: 'add a README', typed: 'window' },
      ),
      { type: 'turn.steered', turnId: 't7', input: 'joined by anyone', seq: 9, at: 9, repo: HERE },
      { type: 'question.asked', questionId: 'key', text: 'Paste your key', options: [], kind: 'question', secret: true, seq: 10, at: 10, repo: HERE },
      { type: 'question.answered', questionId: 'key', answer: MASKED, seq: 11, at: 11, repo: HERE },
      { type: 'turn.started', turnId: 't12', kind: 'chat', input: 'and the logout', typed: 'here', seq: 12, at: 12, repo: HERE },
      { type: 'turn.steered', turnId: 't12', input: 'only the button', seq: 13, at: 13, repo: HERE },
    ];
    const s = booted();
    landed(s, { ...attachment(HERE, 'fake:one'), tail }, []);
    expect(s.state().editor.history).toEqual(['fix the login', '!npm test', 'add a README', 'and the logout', 'only the button']);
  });

  it('gives them to your draft under a card, and none to the card’s own line', () => {
    const s = booted();
    const card: Question = { questionId: 'key', text: 'Paste your key', options: [], kind: 'question', secret: true, repo: HERE };
    landed(s, { ...attachment(HERE, 'fake:one'), pending: [card], tail: said({ kind: 'chat', input: 'fix the login', typed: 'here' }) }, []);
    expect(s.state().editor.history).toEqual([]);
    s.dispatch({ type: 'local.restore', questions: [] });
    expect(s.state().editor.history).toEqual(['fix the login']);
  });
});
