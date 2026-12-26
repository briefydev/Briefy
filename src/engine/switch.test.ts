// The switch verb and the card's answer, on a client that answers what a daemon would (M17 17.1, R29: the live
// path proved by a test, not only by hand). The client stub records every call with its params, so the order
// `{ repo, ...params }` — an explicit repo winning over the attached stamp — is what the card's answer asserts.
import { describe, expect, it, vi } from 'vitest';
import { dropTab, newTab, selectedIn, tabOf } from '../ui/cockpit-tree.js';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { basename, join } from 'node:path';
import { answerCardIn, cannotOpen, createSwitch } from './switch.js';
import { createSession, type ClientProps } from './session.js';
import { frontList, TEST_CAPS } from '../evals/frame-fixture.js';
import { cockpitFrom } from '../ui/screens/cockpit-live.js';
import { cockpitScreen } from '../ui/screens/cockpit.js';
import type { Client, There } from '../ui/client.js';
import { reduceEditor } from '../ui/editor.js';
import { ok, err, type Result } from '../core/result.js';
import { screenResult, type BoardRow } from '../core/rpc.js';
import type { Stamped } from '../core/events.js';
import { boardRow } from '../evals/board-fixture.js';
import { THERE, cwdOf } from './loop-fixture.js';
import { attachmentReads, leftPlace } from './attach.js';
import { boardEffect } from './board-fetch.js';

type Call = { readonly method: string; readonly params: unknown };

/** What `task.screen` answers with nothing drawn yet: enough to stand in a pane the switch must clear. */
const EMPTY_SCREEN = screenResult.parse({ rows: [], size: { cols: 0, rows: 0 }, cursor: { row: 0, col: 0, visible: false }, last: '', retired: 0 });

const REPOS = [{ repo: '/a', name: 'a', attached: true, tasks: 0, counts: {} }, { repo: '/b', name: 'b', attached: false, tasks: 0, counts: {} }, { repo: '/x/api', name: 'api', attached: false, tasks: 0, counts: {} }, { repo: '/y/api', name: 'api', attached: false, tasks: 0, counts: {} }];
const ATTACHED: Readonly<Record<string, unknown>> = { '/a': { repo: '/a', candidate: 'fake:a', adapters: [] }, '/b': { repo: '/b', candidate: 'fake:b', adapters: ['codex'] } };
/** Where B stands with full-auto: in shadow, with enough agreement that the switch may be taken. */
const SHADOW = { state: 'shadow', line: 'shadow: agreed 19 of 20 — full-auto may be switched on', mayConfirm: true } as const;
/** What the daemon answers for everything but the attach: `status` lists every repo's pending cards, one each here, and B's shadow run. */
const ANSWERS: Readonly<Record<string, unknown>> = {
  'repos.list': REPOS,
  status: { candidate: 'fake:b', prefixHash: '', busy: false, pending: [{ questionId: 'qb', text: 'store?', options: ['a', 'b'], repo: '/b' }, { questionId: 'qa', text: 'cache?', options: ['a', 'b'], repo: '/a' }], adapters: ['codex'], shadow: SHADOW },
  'front.list': null,
  'board.list': [],
  'transcript.tail': [],
  'profile.get': 'plan',
};

/** A client whose daemon knows two repos: `/a` (attached) and `/b`; a folder elsewhere is not a repo. */
const daemon = (): { readonly client: Client; readonly calls: Call[]; readonly attached: string[] } => {
  const calls: Call[] = [];
  const attached: string[] = [];
  const answer = (method: string, params: unknown): Result<unknown, string> => {
    if (method !== 'repo.attach') return ok(method in ANSWERS ? ANSWERS[method] : true);
    const booted = ATTACHED[cwdOf(params)];
    return booted === undefined ? err(`not a git repo: ${cwdOf(params)}`) : ok(booted);
  };
  const client: Client = {
    call: (method, params) => {
      calls.push({ method, params });
      return Promise.resolve(answer(method, params));
    },
    attach: (repo) => {
      attached.push(repo);
    },
    onEvent: () => () => undefined,
    close: () => undefined,
  };
  return { client, calls, attached };
};

const session = (client: Client, there?: There) => {
  const props: ClientProps = { client, caps: TEST_CAPS, repo: '/a', candidate: 'fake:a', adapters: [], pending: [], fronts: null, board: [], profile: 'auto-edits', tail: [], ...(there === undefined ? {} : { there }) };
  return createSession(props, { cols: 100, rows: 30 });
};

/** A daemon stub, a session attached to `/a`, what was said, and the verb under test. */
const rig = (there?: There) => {
  const d = daemon();
  const s = session(d.client, there);
  const said: string[] = [];
  const adopted: string[] = [];
  const switchRepo = createSwitch({ client: d.client, session: s, say: (t) => { said.push(t); }, after: () => undefined, adopted: () => { adopted.push(s.state().attached.folder); } });
  return { d, s, said, adopted, switchRepo };
};

/** Nothing moved: the session is still on `/a` and the client never re-stamped. */
const stayed = (d: ReturnType<typeof daemon>, s: ReturnType<typeof session>): void => {
  expect([s.state().attached.repo, d.attached]).toEqual(['/a', []]);
};

describe('createSwitch', () => {
  it('moves the session to a known repo by name, restores its cards stamped with it, and keeps the draft', async () => {
    const { d, s, said, switchRepo } = rig();
    s.updateEditor((e) => reduceEditor(e, { type: 'insert', text: 'draft for a' }));
    await switchRepo('b');
    expect(said).toEqual(['repo: b']);
    expect(s.state().screen.questions.map((q) => [q.questionId, q.repo])).toEqual([['qb', '/b']]);
    expect([s.state().attached.repo, d.attached, s.state().editor.text]).toEqual(['/b', ['/b'], '']);
  });
  // The dry run's way home (`tour.ts leave`) is no news: its `repo:` line stayed in the project's chat (the sixth walk).
  it('lands a quiet move as far as an ordinary one, and says nothing of it', async () => {
    const { d, s, said, switchRepo } = rig();
    await switchRepo('b', { quiet: true });
    expect([s.state().attached.repo, d.attached, said]).toEqual(['/b', ['/b'], []]);
  });
  // What a switch must do, and must not do, in one list (plan.md 31.11). The panes are cleared because no pane
  // may outlive its project, not even for one frame; the layout is kept because it describes your terminal.
  // R20 pass 6, filed: the dialog read shadow off `shadow.changed` alone, so a client attaching to a repo in shadow
  // drew no rate and could not confirm until some card was answered.
  it('brings where the repo stands with full-auto: the dial dialog can confirm before any event arrives', async () => {
    const { s, switchRepo } = rig();
    expect(s.state().ui.shadow.state).toBe('off');
    await switchRepo('b');
    expect(s.state().ui.shadow).toEqual(SHADOW);
  });
  it('clears both panes, the tabs and the selection, and keeps the layout and the draft', async () => {
    const { s, switchRepo } = rig();
    s.patch({ selected: '3', attached: '3', focus: 'pty', tabs: ['3', '4'], pane: 'owned', panes: { live: 6, owned: 2, rail: 4, repos: 0 }, repoAt: '/a', adding: true, cockpitAt: { width: 44, repos: 0, workers: 0, dock: 0, diff: null } });
    s.setExtra((x) => ({ ...x, screens: { '3': EMPTY_SCREEN }, diff: { taskId: '3', hunks: [] }, files: ['a.ts'], repos: [] }));
    await switchRepo('b');
    const { ui, extra } = s.state();
    expect([ui.selected, ui.attached, ui.repoAt, ui.adding, ui.tabs, ui.pane, ui.panes]).toEqual([null, null, null, false, [], 'live', { live: 0, owned: 0, rail: 0, repos: 0 }]);
    expect([extra.screens, extra.diff, extra.files]).toEqual([{}, null, []]);
    // The one thing a switch leaves alone: the sidebar's width is yours, not the project's (31.1a) — unless the
    // folder kept its own (T20, `sizedAt`), and this one kept none.
    expect(ui.cockpitAt).toEqual({ width: 44, repos: 0, workers: 0, dock: 0, diff: null });
  });
  it('opens a project you come back to as you left it: its tabs, what was selected, its draft (2026-10-01)', async () => {
    // Rooms stay with their project (the owner): the room's tab was lost on every switch.
    const { s, switchRepo } = rig();
    const room = selectedIn(newTab(s.state().ui.cockpit), '3');
    s.updateEditor((e) => reduceEditor(e, { type: 'set', text: 'ask the room about the limiter' }));
    s.patch({ selected: '3', cockpit: newTab(room, { pending: true }) });
    for (const to of ['b', 'a']) await switchRepo(to);
    // A card waits in the project: it stands in the line's place, and the draft is back once it is put away.
    expect(s.state().aside?.draft.text).toBe('ask the room about the limiter');
    s.patch({ cardHidden: 'qa' });
    const back = s.state().ui;
    expect([back.selected, s.state().editor.text]).toEqual(['3', 'ask the room about the limiter']);
    // The tabs as they were — less the `#…` one still waiting on an answer, which would bind to the wrong work.
    expect(back.cockpit.tabs.map((t) => t.id)).toEqual(room.tabs.map((t) => t.id));
    expect(back.cockpit.tabs.some((t) => t.pending === true)).toBe(false);
  });

  it('refuses an unknown name with the known list, an ambiguous name with the paths, and add without a path', async () => {
    const { d, s, said, switchRepo } = rig();
    await switchRepo('nowhere');
    await switchRepo('api');
    await switchRepo('add');
    expect(said[0]).toBe('no such repo: nowhere · known: a · b · api · api · /repo add <path> adopts a folder');
    expect(said[1]).toBe('2 repos are named api: /x/api · /y/api — say the path');
    expect(said[2]).toBe('usage: /repo add <path> — the folder to adopt');
    stayed(d, s);
  });
  // The folder the client stands in is attached with `add` too, once it becomes a repo (`repo-events.ts`): that
  // re-attach opened a second tab on nothing every time (the owner's `f_1`, 2026-09-16).
  it('adopts a folder it was not in, and only that one: re-attaching where it stands is not an adoption', async () => {
    const { s, adopted, switchRepo } = rig();
    await switchRepo('add /a');
    expect([s.state().attached.repo, adopted]).toEqual(['/a', []]);
    await switchRepo('add /b');
    expect([s.state().attached.repo, adopted]).toEqual(['/b', ['/b']]);
  });
  it('does not move when the daemon refuses a folder that is not a repo, and says it in words', async () => {
    const { d, s, said, switchRepo } = rig();
    // A folder that **is** there: the sentence is the daemon's, stripped of the machine's own words and never
    // prefixed with the absolute path you just clicked on.
    const here = mkdtempSync(join(tmpdir(), 'briefy-switch-'));
    await switchRepo(`add ${here}`);
    expect(said).toEqual([`${basename(here)} did not open — not a git repo: ${here}`]);
    stayed(d, s);
  });
  // `briefy --host`: the daemon is on another machine, so `~` and a relative path are that machine's, read from its
  // home as ssh and scp read them — and its refusal is its own sentence, with nothing asked of this disk.
  it('reads ~ and a relative path on the daemon\'s other machine, and says where a folder did not open', async () => {
    const { d, s, said, switchRepo } = rig(THERE);
    await switchRepo('add ~/proj');
    await switchRepo('add proj');
    await switchRepo('add /Users/nobody/gone');
    expect(d.calls.filter((c) => c.method === 'repo.attach').map((c) => cwdOf(c.params))).toEqual(['/home/far/proj', '/home/far/proj', '/Users/nobody/gone']);
    expect(said).toEqual(['proj did not open on box — not a git repo: /home/far/proj', 'proj did not open on box — not a git repo: /home/far/proj', 'gone did not open on box — not a git repo: /Users/nobody/gone']);
    stayed(d, s);
  });
});

/** What one folder's daemon answers: its board, its dial and its conversation (the crew is in the conversation). */
type Kept = { readonly board: readonly BoardRow[]; readonly profile: string; readonly tail: readonly Stamped[] };
/** One folder's room: a task on its board, a dial, a line said and answered, and a worker heard from. */
const keptOf = (folder: string, ids: readonly number[], profile: string): Kept => ({
  board: ids.map((i) => boardRow(i, 'running')),
  profile,
  tail: [
    { type: 'turn.started', turnId: `t${folder}`, kind: 'chat', input: `hi ${folder}`, seq: 1, at: 1 },
    { type: 'turn.delta', turnId: `t${folder}`, text: `answer ${folder}`, seq: 2, at: 2 },
    { type: 'turn.done', turnId: `t${folder}`, usage: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 }, ttftMs: null, totalMs: 1, seq: 3, at: 3 },
    { type: 'worker.text', taskId: String((ids[0] ?? 0) + 1), workerId: `w${folder}`, text: `working in ${folder}`, seq: 4, at: 4 },
  ],
});
/** The reads a room is built from: what a slow daemon holds back, and a failing one refuses. */
const READS: ReadonlySet<string> = new Set(['status', 'front.list', 'board.list', 'transcript.tail', 'profile.get']);

/** A daemon with a room per folder (S17) whose reads can be held back (`hold`) or refused (`refused`), per folder:
 *  each read answers for the folder the connection was attached to when it was asked. */
const rooms = (by: Record<string, Kept>) => {
  const listeners = new Set<(e: Stamped) => void>();
  const held = new Map<string, Promise<void>>();
  const refused = new Set<string>();
  const stamps: string[] = [];
  let on = '/a';
  const answer = (folder: string, method: string): unknown => {
    const r = by[folder];
    if (method === 'status') return { candidate: `fake:${folder}`, prefixHash: '', busy: false, pending: [], adapters: [] };
    return method === 'board.list' ? r?.board : method === 'transcript.tail' ? r?.tail : method === 'profile.get' ? r?.profile : null;
  };
  const read = async (folder: string, method: string): Promise<Result<unknown, string>> => {
    await held.get(folder);
    return refused.has(`${folder} ${method}`) ? err(`${method} did not answer`) : ok(answer(folder, method));
  };
  const client: Client = {
    call: (method, params) => {
      if (method === 'repos.list') return Promise.resolve(ok(Object.keys(by).map((repo) => ({ repo, name: basename(repo), attached: false, tasks: 0, counts: {} }))));
      if (method !== 'repo.attach') return READS.has(method) ? read(on, method) : Promise.resolve(ok(true));
      if (!(cwdOf(params) in by)) return Promise.resolve(err(`not a git repo: ${cwdOf(params)}`));
      on = cwdOf(params);
      return Promise.resolve(ok({ repo: on, candidate: `fake:${on}`, adapters: [] }));
    },
    attach: (repo) => {
      stamps.push(repo);
    },
    onEvent: (l) => (listeners.add(l), () => listeners.delete(l)),
    close: () => undefined,
  };
  /** The folder's reads wait until the returned release is called. */
  const hold = (folder: string): (() => void) => {
    let release = (): void => undefined;
    held.set(folder, new Promise((done) => { release = done; }));
    return () => {
      held.delete(folder);
      release();
    };
  };
  /** An event from the daemon, heard by the connection and drawn by the loop, as a running client hears one. */
  const emit = (s: ReturnType<typeof session>, e: Stamped): void => {
    for (const l of listeners) l(e);
    s.event(e);
  };
  return { client, hold, refused, stamps, emit };
};

/** What a room shows of its project: its board, its chat, its dial, its crew. */
const shown = (s: ReturnType<typeof session>) => {
  const st = s.state();
  return { folder: st.attached.folder, board: st.tree.order, chat: st.screen.lines.flatMap((l) => (l.kind === 'you' || l.kind === 'reply' ? [l.text] : [])), mode: st.ui.profile, crew: Object.keys(st.watched.calls) };
};
const A = { folder: '/a', board: ['1'], chat: ['hi /a', 'answer /a'], mode: 'plan', crew: ['1'] };
const B = { folder: '/b', board: ['2', '3'], chat: ['hi /b', 'answer /b'], mode: 'full-auto', crew: ['2'] };

/** A session that has stood in `/a` and `/b`, each landed from its daemon once, and is in `/b`. */
const visited = async (by: Record<string, Kept> = { '/a': keptOf('/a', [0], 'plan'), '/b': keptOf('/b', [1, 2], 'full-auto') }) => {
  const d = rooms(by);
  const s = session(d.client);
  const said: string[] = [];
  const switchRepo = createSwitch({ client: d.client, session: s, say: (t) => { said.push(t); }, after: () => undefined, adopted: () => undefined });
  await switchRepo('/a');
  await switchRepo('/b');
  return { d, s, by, said, switchRepo };
};

/** Visited both, and on the way back to `/a` with its reads held until `release`. */
const backToA = async () => {
  const v = await visited();
  const release = v.d.hold('/a');
  return { ...v, release, moving: v.switchRepo('/a') };
};

describe('the model picker in a folder you move to', () => {
  /** `/a` runs on a model; `/b` has none, until `choose`. */
  const between = (cols: number) => {
    const { client, attached } = daemon();
    const chosen = new Set(['/a']);
    const listed: Client = { ...client, call: (method, params) => (method === 'front.list' ? Promise.resolve(ok(frontList({ worker: 'v:small', by: 'follows the model you chose', chosen: chosen.has(attached.at(-1) ?? '/a') }))) : client.call(method, params)) };
    const s = createSession({ client: listed, caps: TEST_CAPS, repo: '/a', candidate: 'fake:a', adapters: [], pending: [], fronts: frontList(), board: [], profile: 'auto-edits', tail: [] }, { cols, rows: 30 });
    const switchRepo = createSwitch({ client: listed, session: s, say: () => undefined, after: () => undefined, adopted: () => undefined });
    const drawn = (): boolean => { s.dispatch({ type: 'local.restore', questions: [] }); return cockpitScreen(cockpitFrom(s.frame())).rows.some((r) => r.cells.map((c) => c.text).join('').includes('welcome to briefy')); };
    return { s, switchRepo, drawn, choose: (folder: string) => { chosen.add(folder); } };
  };

  it.each([60, 80, 140])('opens in one with no chat model, as at a launch, and in no other (%i columns)', async (cols) => {
    const { s, switchRepo, drawn, choose } = between(cols);
    expect(drawn()).toBe(false);
    await switchRepo('/b');
    expect(drawn()).toBe(true);
    // Left unanswered, it neither follows you to a folder that has a model nor is lost on the way back.
    await switchRepo('/a');
    expect([drawn(), s.state().ui.picking]).toEqual([false, false]);
    await switchRepo('/b');
    expect(drawn()).toBe(true);
    await switchRepo('/a');
    choose('/b');
    await switchRepo('/b');
    expect([drawn(), s.state().ui.picking]).toEqual([false, false]);
  });
});

// S17: coming back to a project drew nothing of it until the daemon had answered five reads; a failed read wiped
// it with empty stand-ins, an event heard during the reads was lost, and a late answer landed over a newer move.
describe('a project you come back to', () => {
  it('is drawn as you left it the moment you move, before any read answers, and refreshed after', async () => {
    const { d, s, by, release, moving } = await backToA();
    expect(shown(s)).toEqual(A);
    expect(d.stamps.at(-1)).toBe('/a');
    by['/a'] = { ...keptOf('/a', [0, 4], 'manual') };
    release();
    await moving;
    expect(shown(s)).toEqual({ ...A, board: ['1', '5'], mode: 'manual' });
  });

  it.each(['shared', 'copied', 'unindexed'] as const)('restores open-tab diffs immediately and refuses %s closed-tab payloads in late project-cache writes', async (stored) => {
    const { d, s, switchRepo } = await visited();
    const open = { taskId: '2', hunks: [] };
    const closed = { taskId: '3', hunks: [] };
    const cockpit = selectedIn(newTab(s.state().ui.cockpit), '2');
    const openId = tabOf(cockpit).id;
    const withClosed = selectedIn(newTab(cockpit), '3');
    const closedId = tabOf(withClosed).id;
    s.patch({ cockpit: withClosed, selected: '3' });
    s.setExtra((x) => ({ ...x, diff: stored === 'shared' ? closed : { ...closed }, boardReads: { [openId]: open, ...(stored === 'unindexed' ? {} : { [closedId]: closed }) } }));
    const late = attachmentReads(s, () => undefined).asked();
    s.patch({ cockpit: dropTab(withClosed, withClosed.at), selected: '2' });
    await switchRepo('/a');
    const expectCache = (): void => {
      const cache = s.state().places['/b']?.cache;
      expect([cache?.diff, cache?.boardReads]).toEqual([null, { [openId]: open }]);
    };
    expectCache();
    late.put((x) => ({ ...x, diff: stored === 'shared' ? closed : { ...closed }, boardReads: { ...x.boardReads, ...(stored === 'unindexed' ? {} : { [closedId]: closed }) } }));
    expectCache();
    const release = d.hold('/b');
    const moving = switchRepo('/b');
    expect(shown(s)).toEqual(B);
    expect(s.state().extra.boardReads).toEqual({ [openId]: open });
    expect(s.state().extra.boardReads?.[openId]).toBe(open);
    expect(s.state().ui.cockpit.tabs.map((tab) => tab.id)).toEqual([openId]);
    release();
    await moving;
    expect(s.state().extra.boardReads).toEqual({ [openId]: open });
    late.put((x) => ({ ...x, boardReads: { [closedId]: closed } }));
    expect(s.state().extra.boardReads).toEqual({ [openId]: open });
  });

  it.each(['picked', 'filtered', 'pr'] as const)('prunes the previous Briefy subject after a %s board change, including project-cache writes', async (change) => {
    const { d, s, switchRepo } = await visited();
    const calls = vi.spyOn(d.client, 'call');
    const held = { taskId: '3', hunks: [] };
    const obsolete = { taskId: '2', hunks: [] };
    const worker = selectedIn(newTab(s.state().ui.cockpit), '3');
    const workerId = tabOf(worker).id;
    const cockpit = { ...worker, front: true };
    const id = cockpit.briefy.id;
    const pr = { workId: '2', number: 12, url: 'https://example.test/pull/12', base: 'main', branch: 'retry', state: 'open' as const, fixing: '' };
    s.patch({ cockpit, selected: null, boardAt: change === 'pr' ? '#12' : '2' });
    s.setExtra((x) => ({ ...x, prs: change === 'pr' ? [pr] : [], diff: { ...obsolete }, boardReads: { [id]: obsolete, [workerId]: held } }));
    const late = attachmentReads(s, () => undefined).asked();
    s.set({ places: { ...s.state().places, '/b': leftPlace(s.state(), s.frame()) } });
    expect(s.state().places['/b']?.cache.boardReads?.[id]).toBe(obsolete);
    if (change === 'pr') s.setExtra((x) => ({ ...x, prs: [{ ...pr, workId: '3' }] }));
    else s.patch({ boardAt: change === 'picked' ? '3' : null, cockpit: change === 'filtered' ? { ...cockpit, boardView: { query: 'task 3:' } } : cockpit });
    const expected = [null, { [workerId]: held }];
    const cached = () => {
      const cache = s.state().places['/b']?.cache;
      return [cache?.diff, cache?.boardReads];
    };
    const saved = leftPlace(s.state(), s.frame()).cache;
    expect([saved.diff, saved.boardReads]).toEqual(expected);
    const run = boardEffect(s, { client: d.client, changed: () => undefined });
    run();
    const current = s.state();
    expect([current.extra.diff, current.extra.boardReads]).toEqual(expected);
    expect(cached()).toEqual(expected);
    expect(calls).toHaveBeenCalledTimes(0);
    await switchRepo('/a');
    late.put((x) => ({ ...x, diff: obsolete, boardReads: { ...x.boardReads, [id]: obsolete } }));
    expect(cached()).toEqual(expected);
    const before = calls.mock.calls.length;
    s.restore('/b');
    expect(s.state().extra.boardReads).toEqual({ [workerId]: held });
    expect(s.state().extra.boardReads?.[workerId]).toBe(held);
    expect(calls).toHaveBeenCalledTimes(before);
  });

  it('a late answer for a project you have already left moves nothing', async () => {
    const { d, s, switchRepo, release, moving } = await backToA();
    await switchRepo('/b');
    release();
    await moving;
    expect(shown(s)).toEqual(B);
    expect(d.stamps.at(-1)).toBe('/b');
  });

  it('switched back and forth, each project shows its own state and never the other\'s', async () => {
    const { d, s, switchRepo } = await visited();
    for (const [to, room] of [['/a', A], ['/b', B], ['/a', A], ['/b', B], ['/a', A]] as const) {
      const release = d.hold(to);
      const moving = switchRepo(to);
      expect(shown(s)).toEqual(room);
      release();
      await moving;
      expect(shown(s)).toEqual(room);
    }
  });

  it('a project never visited opens on its own fresh state, with nothing of the room it left', async () => {
    const { d, s, switchRepo } = await visited({ '/a': keptOf('/a', [0], 'plan'), '/b': keptOf('/b', [1, 2], 'full-auto'), '/c': { board: [], profile: 'manual', tail: [] } });
    const release = d.hold('/c');
    const moving = switchRepo('/c');
    // Nothing kept to draw: the room stays the one you are in until the new one lands, never a mix of the two.
    expect(shown(s)).toEqual(B);
    release();
    await moving;
    expect(shown(s)).toEqual({ folder: '/c', board: [], chat: [], mode: 'manual', crew: [] });
  });

  it('a refresh whose read fails keeps the room it restored, and a later one recovers', async () => {
    const { d, s, by, switchRepo } = await visited();
    d.refused.add('/a board.list');
    await switchRepo('/a');
    expect(shown(s)).toEqual(A);
    d.refused.clear();
    by['/a'] = keptOf('/a', [0, 4], 'plan');
    await switchRepo('/b');
    await switchRepo('/a');
    expect(shown(s)).toEqual({ ...A, board: ['1', '5'] });
  });

  it('an event heard while the reads are out, newer than the tail they bring, survives the answer landing', async () => {
    const { d, s, release, moving } = await backToA();
    // The daemon moves the stream when `repo.attach` answers: what it says from then on is `/a`'s.
    await new Promise((done) => setTimeout(done, 0));
    d.emit(s, { type: 'task.created', taskId: '9', brief: 'filed while the reads were out', compiled: null, seq: 100, at: 100, repo: '/a' });
    expect(shown(s).board).toEqual(['1', '9']);
    release();
    await moving;
    expect(shown(s).board).toEqual(['1', '9']);
  });

  it('an event heard at the seq after a tail left on an open turn survives the ending the client invents there', async () => {
    const open = keptOf('/a', [0], 'plan');
    const v = await visited({ '/a': { ...open, tail: [...open.tail, { type: 'turn.started', turnId: 'cut', kind: 'chat', input: 'cut short', seq: 5, at: 5 }] }, '/b': keptOf('/b', [1, 2], 'full-auto') });
    const release = v.d.hold('/a');
    const moving = v.switchRepo('/a');
    await new Promise((done) => setTimeout(done, 0));
    // Nothing is running, so the open turn is closed with an ending at seq 6 — the daemon's own next seq.
    v.d.emit(v.s, { type: 'task.created', taskId: '9', brief: 'filed while the reads were out', compiled: null, seq: 6, at: 6, repo: '/a' });
    release();
    await moving;
    expect(shown(v.s).board).toEqual(['1', '9']);
  });

  it('a project that refuses the move gives the room back to the one you were in', async () => {
    const { d, s, by, said, switchRepo } = await visited();
    const kept = by['/a'];
    delete by['/a'];
    await switchRepo('/a');
    expect(shown(s)).toEqual(B);
    expect([d.stamps.at(-1), said.at(-1)]).toEqual(['/b', cannotOpen('/a', 'not a git repo: /a')]);
    if (kept !== undefined) by['/a'] = kept;
  });
});

// §P4: the owner clicked a `missing` row and read `cannot open /Users/me/Desktop/f2: ~/Desktop/f2 could not
// be read — ENOENT: no such file or directory, scandir '/Users/me/Desktop/f2'` — the path three times, twice
// in the operating system's words, and nothing at all about what to do next.
describe('a switch that fails says a sentence, never an errno', () => {
  it('names the folder, where it was, and the one thing that clears the row', () => {
    expect(cannotOpen('/Users/dev/Desktop/f2', "~/Desktop/f2 could not be read — ENOENT: no such file or directory, scandir '/Users/dev/Desktop/f2'", '/Users/dev')).toBe('f2 is gone from ~/Desktop — /repo archive f2 removes the row');
  });
  it('carries no errno and no scandir path for any other reason either', () => {
    const here = mkdtempSync(join(tmpdir(), 'briefy-said-'));
    const said = cannotOpen(here, `EACCES: permission denied, scandir '${here}'`, '/Users/dev');
    expect(said).toBe(`${basename(here)} did not open — permission denied`);
    expect(said).not.toContain('scandir');
  });
});

describe('answerCardIn', () => {
  it("names the card's repo on the answer, after the attached stamp so it wins", () => {
    const d = daemon();
    const s = session(d.client);
    s.dispatch({ type: 'local.restore', questions: [{ questionId: 'qb', text: 'store?', options: ['a', 'b'], repo: '/b' }, { questionId: 'qa', text: 'here?', options: [] }] });
    const sent: Call[] = [];
    const answer = answerCardIn(s, (method, params) => sent.push({ method, params }));
    answer('qb', 'a');
    answer('qa', 'yes');
    expect(sent).toEqual([{ method: 'question.answer', params: { questionId: 'qb', answer: 'a', repo: '/b' } }, { method: 'question.answer', params: { questionId: 'qa', answer: 'yes' } }]);
  });

  it('sends words typed at a card that takes several with what is ticked on it', () => {
    const s = session(daemon().client), sent: Call[] = [];
    s.dispatch({ type: 'local.restore', questions: [{ questionId: 'qc', text: 'which checks?', options: ['lint', 'types'], several: true }] });
    s.patch({ ticks: { qc: ['types'] } });
    answerCardIn(s, (method, params) => sent.push({ method, params }))('qc', 'and e2e');
    expect(sent).toEqual([{ method: 'question.answer', params: { questionId: 'qc', answer: 'types, and e2e', picked: ['types', 'and e2e'] } }]);
  });
});
