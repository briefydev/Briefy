// The docked supervisor, driven (P6): every line goes to Briefy, `tell #60 …` reaches the worker and Briefy
// says `told #60`, the fold gives way to a reply, the drag reaches the worker's terminal a frame at a time, and
// the sidebar's two kinds of row do two different things.
import { describe, expect, it } from 'vitest';
import { boardRow } from '../evals/board-fixture.js';
import { createEffects } from './effects.js';
import { createPainter } from './paint.js';
import { createPointing } from './pointing.js';
import { createSession, type ClientProps, type Session } from './session.js';
import { cockpitFrom } from '../ui/screens/cockpit-live.js';
import { DOCK_COLLAPSED, DOCK_MIN } from '../ui/screens/cockpit-dock.js';
import { DOCK_PANE, emptyCockpit, panesIn, showIn, tabOf } from '../ui/cockpit-tree.js';
import { fakeClient } from '../evals/frame-fixture.js';
import { fakeTerm } from './fake.js';
import { headerRowsAt } from '../ui/screens/cockpit-sidebar.js';
import { notify } from '../ui/notify.js';
import { routeLine, type LineContext } from '../ui/derive.js';
import { runClient } from './loop.js';
import { send } from './loop-fixture.js';
import { workPaneSize } from '../ui/screens/cockpit.js';
import { FRAME_MS } from '../ui/coalesce.js';
import { gripsOf } from '../ui/screens/grips.js';
import { layout } from '../ui/screens/layout.js';

const ESC = String.fromCharCode(27);
const COLS = 160;
const ROWS = 44;

/** `boardRow(i)` numbers its rows from one, so the fifty-ninth is the `#60` the brief writes its examples with. */
const TASK = 59;
const ID = String(TASK + 1);
/** The adapter `board-fixture.ts` gives a running row, named here because the client only offers `ctrl+a a` on
 *  an adapter whose workers have a terminal. */
const ADAPTER = 'raw-openai';

const REPOS = [
  { repo: '/r/here', name: 'here', attached: true, tasks: 1, counts: {}, branch: 'main' },
  { repo: '/r/there', name: 'there', attached: false, tasks: 0, counts: {}, branch: 'main' },
];

const props = (client: ClientProps['client']): ClientProps => ({ client, candidate: 'fake:model', repo: '/r/here', pending: [], fronts: null, board: [boardRow(TASK, 'running')], profile: 'auto-edits', adapters: [ADAPTER], terminals: [ADAPTER], tail: [], windowTokens: 1000, caps: { depth: '16', mouse: true, links: true, notify: false, reader: false, ascii: false, images: 'none', pointer: false, theme: 'clay' } });

/** The sidebar's own columns at the default width: what a search for the dock's title has to start past. */
const SIDEBAR_END = 26;

const settle = (ms = 60): Promise<void> => new Promise((r) => { setTimeout(r, ms); });

/** The whole client on a fake terminal: what a typed line actually reaches. */
const mount = () => {
  const fake = fakeClient((m) => (m === 'repos.list' ? REPOS : m === 'repo.files' ? [] : null));
  const term = fakeTerm({ cols: COLS, rows: ROWS });
  return { fake, term, app: runClient(props(fake.client), term) };
};

/** A session and a painter without the loop: what a test needs when it has to reach the state itself. */
const stand = (): Stand => {
  const fake = fakeClient((m) => (m === 'repos.list' ? REPOS : null));
  const term = fakeTerm({ cols: COLS, rows: ROWS });
  const s = createSession(props(fake.client), term.size());
  const painter = createPainter(s, term, notify(() => undefined));
  const attached: string[] = [];
  const onMouse = createPointing(s, painter, { say: () => undefined, call: () => undefined, copy: () => undefined, picture: () => undefined, attachRepo: (p) => attached.push(p), addFolder: () => undefined, runMenu: () => undefined, runLine: () => undefined, attach: () => undefined, leave: () => undefined, foldDiff: () => undefined, scrollModal: () => undefined, modal: () => false, composer: () => false });
  return { s, fake, attached, onMouse, frame: () => {
    painter.paintNow();
    return painter.frame();
  } };
};

type Stand = { readonly s: Session; readonly fake: ReturnType<typeof fakeClient>; readonly attached: readonly string[]; readonly onMouse: (report: string) => boolean; readonly frame: () => readonly string[] };

/** A stand, and the row its dock's top border is on: the drag picks that row up and the title sits in it. */
const atDock = (): Stand & { readonly top: number } => {
  const at = stand();
  // #60 in the pane: with no worker on the tab the dock takes the whole work area (`dockFills`), and these drag
  // a border that has a pane above it — the chat open (`^A -`), as arriving at a worker tab folds it to its strip.
  at.s.patch({ cockpit: showIn(at.s.state().ui.cockpit, ID) });
  at.s.patch({ cockpit: { ...at.s.state().ui.cockpit, dockCollapsed: false } });
  return { ...at, top: ROWS - at.s.state().ui.cockpitAt.dock };
};

/** A press and its release at one cell, as SGR. */
const click = (onMouse: Stand['onMouse'], col: number, row: number): void => {
  onMouse(`${ESC}[<0;${String(col + 1)};${String(row + 1)}M`);
  onMouse(`${ESC}[<0;${String(col + 1)};${String(row + 1)}m`);
};

const CTX: LineContext = { question: null, attached: null, answering: null, choice: 0, cardHidden: null, busy: false, fronts: null, selected: null, rows: [{ taskId: ID, state: 'running' }], cockpit: emptyCockpit, diffPin: 'auto' };

describe('every line goes to Briefy, and `tell #60` goes to the worker', () => {
  it('routes a plain line to a turn and `tell #60 …` to that worker', () => {
    expect(routeLine('add a licence', CTX).go).toBe('turn');
    // The address is *in the line*, because the dock is the only composer on the screen (P6).
    expect(routeLine(`tell #${ID} stop and write the test first`, CTX)).toEqual({ go: 'tell', id: ID });
    // A worker that is not running is **answered**, never re-filed: the daemon would refuse the tell, and the
    // router reads `tell #<id>` as an instruction, so falling through made a whole new task with a worktree and
    // a worker of its own (found by driving it, R27).
    expect(routeLine(`tell #${ID} anything`, { ...CTX, rows: [{ taskId: ID, state: 'done' }] })).toEqual({ go: 'told', id: ID });
    // A number this repo has no task for is prose, not an address.
    expect(routeLine('tell #99 anything', CTX).go).toBe('turn');
    // `tell me what changed` is a question about the repo, not an address: no `#`, no worker.
    expect(routeLine('tell me what changed', CTX).go).toBe('turn');
  });

  it('reaches the daemon’s tell path with the words alone, and answers `told #60`', async () => {
    const { fake, term, app } = mount();
    await settle();
    send(term, `tell #${ID} stop and write the test first`);
    app.flush();
    await settle();
    expect(fake.calls.filter((c) => c === 'task.tell')).toEqual(['task.tell']);
    // What reaches the worker is the words, never the line that named it.
    expect(fake.asked.find((a) => a.method === 'task.tell')?.params).toEqual({ taskId: ID, text: 'stop and write the test first' });
    expect(app.frame().join('\n')).toContain(`told #${ID}`);
    // …and no turn was run: the line did not go to Briefy as work.
    expect(fake.calls.filter((c) => c === 'turn.run')).toEqual([]);
    app.quit();
  });

  it('a tell to a task that has stopped is answered, and files nothing', async () => {
    const { fake, term, app } = mount();
    await settle();
    // The board's one row finishes, so the id is known and no longer running.
    fake.emit({ type: 'task.done', taskId: ID, summary: 'did it', confidence: 1, workerId: `w${String(TASK)}`, kept: { facts: 0, decisions: 0 }, branch: '', firstDone: true, reviewOf: null, seq: 1, at: 1, repo: '/r/here' });
    app.flush();
    send(term, `tell #${ID} anything`);
    app.flush();
    await settle();
    expect(fake.calls.filter((c) => c === 'turn.run' || c === 'task.tell')).toEqual([]);
    expect(app.frame().join('\n')).toContain(`#${ID} is not running`);
    app.quit();
  });

  it('a plain line still runs as a turn, from the same composer', async () => {
    const { fake, term, app } = mount();
    await settle();
    send(term, 'add a licence');
    app.flush();
    await settle();
    expect(fake.calls.filter((c) => c === 'turn.run')).toEqual(['turn.run']);
    expect(fake.calls.filter((c) => c === 'task.tell')).toEqual([]);
    app.quit();
  });
});

describe('the fold, and what gives way to it', () => {
  // A worker tab folds the chat to its strip (the owner, 2026-09-24), so it opens by itself only for what you are
  // waiting to read: the answer to a line you typed. Everything else still lands in the conversation.
  it('an answer to a line you typed unfolds a collapsed dock, and the words land in it', () => {
    const { s, frame } = stand();
    s.patch({ cockpit: { ...s.state().ui.cockpit, front: false, dockCollapsed: true } });
    s.event({ type: 'turn.started', turnId: 't1', kind: 'chat', input: 'how many are left', seq: 1, at: 1 });
    expect(s.state().ui.cockpit.dockCollapsed).toBe(true);
    s.event({ type: 'turn.delta', turnId: 't1', text: 'two things are left', seq: 2, at: 2 });
    expect(s.state().ui.cockpit.dockCollapsed).toBe(false);
    // The first words land in the frame that brought them; the flow lays the rest out over the next (task row 81).
    expect(frame().join('\n')).toContain('⏺ two');
  });

  it('the daemon’s news and a note of the client’s own leave the fold alone, and still land in the conversation', () => {
    const { s } = stand();
    s.patch({ cockpit: { ...s.state().ui.cockpit, front: false, dockCollapsed: true } });
    s.event({ type: 'turn.started', turnId: 't2', kind: 'event', input: '#60 finished', seq: 1, at: 1 });
    s.event({ type: 'turn.delta', turnId: 't2', text: '#60 is ready to merge', seq: 2, at: 2 });
    s.dispatch({ type: 'local.note', text: 'a chord that reached nothing' });
    expect(s.state().ui.cockpit.dockCollapsed).toBe(true);
    const said = s.state().screen.lines.map((l) => ('text' in l ? l.text : ''));
    expect(said).toContain('#60 is ready to merge');
    expect(said).toContain('a chord that reached nothing');
  });

  it('nothing else unfolds it: a worker event leaves the fold alone', () => {
    const { s } = stand();
    s.patch({ cockpit: { ...s.state().ui.cockpit, dockCollapsed: true } });
    s.event({ type: 'turn.started', turnId: 't1', kind: 'chat', input: 'x', seq: 1, at: 1 });
    expect(s.state().ui.cockpit.dockCollapsed).toBe(true);
  });
});

/** A session attached to #60's worker, its effects run and settled: the one `task.resize` that attaching itself
 *  causes has gone out, and what the case is about is whatever follows. Shared by the two cases that count
 *  resizes, so neither can drift into measuring a different client from the other (R7). */
const attached = async (): Promise<{ readonly s: Session; readonly fx: ReturnType<typeof createEffects>; readonly resizes: () => readonly unknown[] }> => {
  const fake = fakeClient(() => null);
  const s = createSession(props(fake.client), { cols: COLS, rows: ROWS });
  const fx = createEffects(s, { bell: notify(() => undefined), changed: () => undefined, setMouse: () => undefined, copy: () => undefined, say: () => undefined });
  s.patch({ attached: ID, selected: ID });
  // The chat open under the worker (`^A -`): a worker tab folds it to its strip, and a strip is not dragged.
  s.patch({ cockpit: { ...s.state().ui.cockpit, dockCollapsed: false } });
  fx.run();
  await settle(260);
  const resizes = (): readonly unknown[] => fake.asked.filter((a) => a.method === 'task.resize').map((a) => a.params);
  expect(resizes()).toHaveLength(1);
  return { s, fx, resizes };
};

describe('the drag, and what follows it', () => {
  it('the worker’s terminal follows the dock’s drag: its first size at once, then one a frame, the last it rests on', async () => {
    const { s, fx, resizes } = await attached();
    const was = s.state().ui.cockpitAt.dock;
    const paneAt = (dock: number): unknown => ({ taskId: ID, ...workPaneSize({ rows: ROWS, columns: COLS, sidebarWidth: s.state().ui.cockpitAt.width, diff: true, dock }) });
    // A drag is many sizes inside a moment. The first goes at once (task row 15: it waited 200 ms for the drag to
    // rest, and the pane drew the old screen for ~0.3 s); the rest of the frame's wait for its end, newest kept.
    for (const dock of [was + 2, was + 6, was + 9]) {
      s.patch({ dragging: { edge: { kind: 'dock' }, offset: 0 }, cockpitAt: { ...s.state().ui.cockpitAt, dock } });
      fx.run();
    }
    expect(resizes()).toEqual([resizes()[0], paneAt(was + 2)]);
    s.patch({ dragging: null });
    fx.run();
    await settle(FRAME_MS * 2);
    // The frame's end tells the size the drag rested on, and its rows are the pane's own — shorter by exactly what
    // the dock took, because `layout()` subtracted it before `workPaneSize` ever read the work area.
    expect(resizes()).toHaveLength(3);
    expect(resizes().at(-1)).toEqual(paneAt(was + 9));
  });

  it('a draft that grows the composer never reaches the worker’s terminal', async () => {
    // **The composer grows inside the dock, not the dock inside the work area** (1.37). A wrapped draft takes
    // its rows from the conversation above it; `dockRows` is what the owner dragged the border to and nothing
    // else, so `layout()` hands the panes the same rectangle whatever is typed. The right number of resizes for
    // a keystroke is none at all, which is a stronger answer than "one after the settle" — and this is the case
    // that holds it there, because a composer whose height moved the panes would restart every worker's `stty`
    // on the way to the second row.
    const { s, fx, resizes } = await attached();
    const sized = resizes().at(-1);
    // One row, six rows, and past the six the composer will ever draw.
    for (const text of ['a task', 'a'.repeat(400), 'a'.repeat(2000)]) {
      s.updateEditor((e) => ({ ...e, text, cursor: text.length }));
      fx.run();
    }
    await settle(260);
    expect(resizes()).toHaveLength(1);
    expect(resizes().at(-1)).toEqual(sized);
  });

  it('a click on the dock’s title folds it', () => {
    // The title is cut into the dock's own top border, a column in from its corner — and past the sidebar,
    // which carries the same repo name on a row of its own.
    const { s, onMouse, frame, top } = atDock();
    const title = frame()[top]?.indexOf('here', SIDEBAR_END) ?? -1;
    expect(title).toBeGreaterThan(SIDEBAR_END);
    click(onMouse, title, top);
    expect(s.state().ui.cockpit.dockCollapsed).toBe(true);
    // A folded dock is not dragged: the fold is what closed it, and the fold is what opens it.
    onMouse(`${ESC}[<0;60;${String(ROWS - DOCK_COLLAPSED + 1)}M`);
    expect(s.state().ui.dragging).toBeNull();
  });

  it('is folded to its bar again when you come back from the Briefy tab: an open dock is not every worker tab’s', () => {
    // The owner, 2026-10-13: "briefy composer is still visible in worker" — the fold is one flag for every tab.
    const { s, frame } = atDock();
    expect(frame().join('\n')).toContain('Ask Briefy');
    s.patch({ cockpit: { ...s.state().ui.cockpit, front: true } });
    s.patch({ cockpit: { ...s.state().ui.cockpit, front: false } });
    expect(s.state().ui.cockpit.dockCollapsed).toBe(true);
    expect(frame().join('\n')).not.toContain('Ask Briefy');
  });

  it('the dock is never dragged shut: the fold is what closes it', () => {
    const { s, onMouse, frame, top } = atDock();
    // On the border's grip (T20): the three cells at its centre, read off the frame that drew them.
    const grip = gripsOf(cockpitFrom(s.frame()), layout(COLS, ROWS, { ...cockpitFrom(s.frame()).geometry, diff: false })).find((g) => g.edge.kind === 'dock')?.cells[0];
    if (grip === undefined) throw new Error('no grip on the dock');
    expect(grip.y).toBe(top);
    onMouse(`${ESC}[<0;${String(grip.x + 1)};${String(top + 1)}M`);
    expect(s.state().ui.dragging).toMatchObject({ edge: { kind: 'dock' }, offset: 0 });
    // A press on the rule beside the grip would have picked nothing up: the handle is the only thing that drags.
    // Dragged to the floor of the screen, which would leave no dock at all.
    onMouse(`${ESC}[<32;${String(grip.x + 1)};${String(ROWS)}M`);
    onMouse(`${ESC}[<0;${String(grip.x + 1)};${String(ROWS)}m`);
    expect(s.state().ui.cockpitAt.dock).toBe(DOCK_MIN);
    expect(s.state().ui.dragging).toBeNull();
    expect(frame().join('\n')).toContain('❯ ');
  });

  it('the rest of the border is a rule: a press on it beside the grip picks nothing up', () => {
    const { s, onMouse, top } = atDock();
    onMouse(`${ESC}[<0;60;${String(top + 1)}M`);
    expect(s.state().ui.dragging).toBeNull();
    onMouse(`${ESC}[<0;60;${String(top + 1)}m`);
  });
});

describe('the sidebar’s two kinds of row', () => {
  /** The first entry of a half: under its header and the blank row beneath it. */
  const FIRST = 2;

  it('a repo row moves the session there, and the move clears the selection', () => {
    const { s, onMouse, attached, frame } = stand();
    s.setExtra((x) => ({ ...x, repos: REPOS.map((r) => ({ ...r, parent: '', git: 'repo' as const })) }));
    s.patch({ selected: ID });
    // Another project's row: the one you stand in is a click away from its board instead (task row 78).
    const there = frame().findIndex((line) => line.slice(0, SIDEBAR_END).includes('there'));
    onMouse(`${ESC}[<0;6;${String(there + 1)}M`);
    expect(attached).toEqual(['/r/there']);
    // A switch is what clears it, and what puts that repo's own conversation in the dock.
    s.reattach({ repo: '/r/there', folder: '/r/there', candidate: 'fake:model', pending: [], fronts: null, board: [], profile: 'auto-edits', adapters: ['codex'], tail: [] });
    expect(s.state().ui.selected).toBeNull();
    expect(cockpitFrom(s.frame()).dock?.title).toBe('there');
  });

  it('a worker row shows the worker in the pane above, and the dock stays where it is', () => {
    const { s, onMouse } = stand();
    // The keys open in the dock (T62 row 1), which is never given a worker — and the client opens on the Briefy tab
    // (2026-09-24), which never shows one: the worker tab you were last on takes it, in the pane above its dock — or
    // the first, opened for it, where the client opened with none (2026-10-04).
    expect(s.state().ui.cockpit.front).toBe(true);
    expect(tabOf(s.state().ui.cockpit).focused).toBe(DOCK_PANE);
    expect(s.state().ui.cockpit.tabs).toEqual([]);
    const workers = headerRowsAt(ROWS)[1] ?? 0;
    onMouse(`${ESC}[<0;6;${String(workers + FIRST + 1)}M`);
    expect(s.state().ui.selected).toBe(ID);
    expect(s.state().ui.cockpit.front).toBe(false);
    expect(s.state().ui.cockpit.tabs).toHaveLength(1);
    const tab = tabOf(s.state().ui.cockpit);
    expect(tab.panes[panesIn(tab.tree)[0] ?? '']?.subject).toBe(ID);
    // Nothing of the worker reaches the dock: it is the conversation, and it has no subject at all.
    expect(tab.panes[DOCK_PANE]?.subject ?? null).toBeNull();
    expect(cockpitFrom(s.frame()).panes[0]?.title).toBe(`#${ID}`);
  });
});
