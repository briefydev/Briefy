// Task row 112: a switch or a reconnect refreshes through the effects' own reads — one request per read, the
// project's kept answers on screen until the fresh ones land, a late answer in the cache of the project it was asked
// for, the newest of two answers kept, and the diff's hunks asked only while its pane is drawn.
import { describe, expect, it } from 'vitest';
import { createSwitch, landed } from './switch.js';
import { fetchAttachment } from './attach.js';
import { createEffects } from './effects.js';
import { createSession, type ClientProps } from './session.js';
import { cwdOf } from './loop-fixture.js';
import { notify } from '../ui/notify.js';
import { TEST_CAPS } from '../evals/frame-fixture.js';
import { boardRow } from '../evals/board-fixture.js';
import { SETTINGS_DEMO } from '../ui/screens/settings-dialog.js';
import { repoLines } from '../ui/repo-wire.js';
import { boardLocalTo, gotoTab, newTab, selectBoardTab } from '../ui/cockpit-tree.js';
import type { Ui } from '../ui/keymap.js';
import type { Keyed } from '../ui/state.js';
import { foldKey } from '../ui/screens/diff.js';
import { asStamped } from '../core/events.js';
import { err, ok, type Result } from '../core/result.js';
import type { Client } from '../ui/client.js';

/** The reads a refresh asks, held until the test answers them: what the daemon would be slow to say. */
const HELD: ReadonlySet<string> = new Set(['prs.list', 'settings.get', 'repo.files', 'repo.state', 'task.hunks']);
const REFRESHED = ['prs.list', 'settings.get', 'repo.files', 'repo.state'] as const;
type Ask = { readonly method: string; readonly folder: string; readonly answer: (r: Result<unknown, string>) => void };

const settled = (): Promise<void> => new Promise((done) => setTimeout(done, 0));

/** What each held read answers for a folder, in its `n`th generation: every answer names where and when it was asked. */
const valueOf = (method: string, tag: string): unknown => {
  if (method === 'prs.list') return [{ workId: tag, number: 2, url: 'u', base: 'main', branch: 'b', state: 'open', fixing: '' }];
  if (method === 'settings.get') return { ...SETTINGS_DEMO.view, effort: tag };
  if (method === 'repo.files') return [`${tag}.ts`];
  if (method === 'repo.state') return { branch: tag, dirty: [], moreDirty: 0, commits: [], ahead: null };
  return { hunks: [], files: [] };
};

/** A daemon with a room per folder, a running task on each board, whose refreshed reads wait for `reply`. */
const daemon = () => {
  const calls: { readonly method: string; readonly folder: string }[] = [];
  const asks: Ask[] = [];
  let on = '/a';
  const read = (method: string): unknown => {
    if (method === 'status') return { candidate: `fake:${on}`, prefixHash: '', busy: false, pending: [], adapters: [] };
    if (method === 'board.list') return [boardRow(1, 'running')];
    if (method === 'repos.list') return ['/a', '/b'].map((repo) => ({ repo, name: repo.slice(1), attached: repo === on, tasks: 1, counts: {} }));
    return method === 'transcript.tail' ? [] : method === 'profile.get' ? 'plan' : method === 'front.list' ? null : true;
  };
  const client: Client = {
    call: (method, params) => {
      calls.push({ method, folder: on });
      if (HELD.has(method)) return new Promise((answer) => { asks.push({ method, folder: on, answer }); });
      if (method === 'repo.attach') on = cwdOf(params);
      return Promise.resolve(ok(method === 'repo.attach' ? { repo: on, candidate: `fake:${on}`, adapters: [] } : read(method)));
    },
    // A restore stamps the connection before any read: what is asked from then on is about that folder.
    attach: (repo) => {
      on = repo;
    },
    onEvent: () => () => undefined,
    close: () => undefined,
  };
  /** The `nth` oldest open ask of `method` (for `folder`, where given), answered with `r`. */
  const reply = async (method: string, r: (folder: string) => Result<unknown, string>, folder?: string, nth = 0): Promise<void> => {
    const open = asks.filter((a) => a.method === method && (folder === undefined || a.folder === folder));
    const i = open[nth] === undefined ? -1 : asks.indexOf(open[nth]);
    const [a] = i < 0 ? [] : asks.splice(i, 1);
    if (a === undefined) throw new Error(`no ${method} asked${folder === undefined ? '' : ` for ${folder}`}`);
    a.answer(r(a.folder));
    await settled();
  };
  /** Every open ask (for `folder`, where given) answered, each tagged with its folder and `gen`. */
  const replyAll = async (gen: string, folder?: string): Promise<void> => {
    for (const a of asks.filter((x) => folder === undefined || x.folder === folder)) await reply(a.method, (f) => ok(valueOf(a.method, `${f}${gen}`)), a.folder);
  };
  /** How many of each refreshed read went out since `from`. */
  const counted = (from: number, methods: readonly string[] = REFRESHED): Record<string, number> =>
    Object.fromEntries(methods.map((m) => [m, calls.slice(from).filter((c) => c.method === m).length]));
  return { client, calls, asks, reply, replyAll, counted };
};

const props = (client: Client): ClientProps => ({ client, caps: TEST_CAPS, windowTokens: 1, repo: '/a', candidate: 'fake:/a', adapters: [], pending: [], fronts: null, board: [boardRow(1, 'running')], profile: 'auto-edits', tail: [] });

/** A session on `/a` with its effects run as a keystroke runs them, and the switch that runs them after a move. */
const rig = () => {
  const d = daemon();
  const s = createSession(props(d.client), { cols: 100, rows: 30 });
  const fx = createEffects(s, { bell: notify(() => undefined), changed: () => undefined, setMouse: () => undefined, copy: () => undefined, say: () => undefined, fronts: () => undefined });
  const switchRepo = createSwitch({ client: d.client, session: s, say: () => undefined, after: fx.run, adopted: () => undefined });
  /** What the refreshed panes draw: the PRs, the file list, the settings and the checkout. */
  const view = () => {
    const st = s.state();
    return { prs: st.extra.prs.map((p) => p.workId), files: st.extra.files, settings: st.extra.settings?.effort ?? null, repo: st.repo };
  };
  /** A reconnect's land (`reconnect.ts rebuilt`): the folder on screen read again and landed, then the effects. */
  const reconnect = async (): Promise<void> => {
    const a = await fetchAttachment(d.client, s.state().attached.folder);
    if (!a.ok) throw new Error(a.error);
    landed(s, a.value, []);
    fx.run();
  };
  return { d, s, fx, switchRepo, view, reconnect };
};

/** What a folder's panes draw once its `gen`th answers have landed. */
const drawn = (folder: string, gen: string) => {
  const tag = `${folder}${gen}`;
  return { prs: [tag], files: [`${tag}.ts`], settings: tag, repo: repoLines({ branch: tag, dirty: [], moreDirty: 0, commits: [], ahead: null }) };
};
const NOTHING = { prs: [], files: [], settings: null, repo: [] };

/** Stood in `/a` and `/b`, each answered once, and on `/b`. */
const visited = async () => {
  const r = rig();
  r.fx.run();
  await r.d.replyAll('1');
  await r.switchRepo('/b');
  await r.d.replyAll('1');
  return r;
};

/** Each refreshed read asked once since `from`, the last answers still drawn, then the `gen`th drawn over them. */
const refreshedOnce = async (r: ReturnType<typeof rig>, from: number, folder: string, gen: string): Promise<void> => {
  expect(r.view()).toEqual(drawn(folder, String(Number(gen) - 1)));
  expect(r.d.counted(from)).toEqual({ 'prs.list': 1, 'settings.get': 1, 'repo.files': 1, 'repo.state': 1 });
  await r.d.replyAll(gen);
  expect(r.view()).toEqual(drawn(folder, gen));
};

/** Stood in `/a` and `/b` with a task `id` filed on `/b` at `seq`, then PR news asking the list again. */
const filed = async (id: string, seq: number) => {
  const r = await visited();
  r.s.event(asStamped({ type: 'task.created', taskId: id, brief: 'more', compiled: null, mode: 'implement' }, { seq, repo: '/b' }));
  r.s.event(asStamped({ type: 'task.alert', taskId: id, kind: 'pr', detail: '#2 is open' }, { seq: seq + 1, repo: '/b' }));
  r.fx.run();
  return r;
};

describe('a refresh after a switch', () => {
  it('asks each read once per switch, back and forth, and draws what the project kept until the answers land', async () => {
    const r = await visited();
    expect(r.view()).toEqual(drawn('/b', '1'));
    for (const [to, gen] of [['/a', '2'], ['/b', '2'], ['/a', '3']] as const) {
      const from = r.d.calls.length;
      const moving = r.switchRepo(to);
      expect(r.view()).toEqual(drawn(to, String(Number(gen) - 1)));
      await moving;
      await refreshedOnce(r, from, to, gen);
    }
  });

  it('draws nothing of the project left on one never visited: its own empty panes until its answers land', async () => {
    const { d, view, switchRepo, fx } = rig();
    fx.run();
    await d.replyAll('1');
    const moving = switchRepo('/b');
    expect(view()).toEqual(drawn('/a', '1'));
    await moving;
    expect(view()).toEqual(NOTHING);
    await d.replyAll('1');
    expect(view()).toEqual(drawn('/b', '1'));
  });

  it('puts an answer for a project already left in that project\'s cache, and the project on screen keeps its own', async () => {
    const { d, s, view, switchRepo, fx } = rig();
    fx.run();
    await switchRepo('/b');
    await d.replyAll('1', '/b');
    expect(view()).toEqual(drawn('/b', '1'));
    await d.replyAll('1', '/a');
    expect(view()).toEqual(drawn('/b', '1'));
    const a = s.state().places['/a'];
    expect([a?.cache.prs.map((p) => p.workId), a?.cache.files, a?.cache.settings?.effort, a?.repo]).toEqual(Object.values(drawn('/a', '1')));
    const moving = switchRepo('/a');
    expect(view()).toEqual(drawn('/a', '1'));
    await moving;
  });

  it('keeps the board cursor and scroll, but refuses answers from an attachment superseded before leaving again', async () => {
    const { d, s, switchRepo, fx } = rig();
    s.patch({ boardAt: '2', cockpit: { ...s.state().ui.cockpit, boardView: { query: 'retry' }, briefy: { ...s.state().ui.cockpit.briefy, panes: { board: { subject: null, back: 4 } } } } });
    fx.run();
    await switchRepo('/b');
    await d.replyAll('1', '/b');
    await switchRepo('/a');
    expect([s.state().ui.boardAt, s.state().ui.cockpit.boardView, s.state().ui.cockpit.briefy.panes['board']?.back]).toEqual(['2', { query: 'retry' }, 4]);
    await switchRepo('/b');
    for (const method of REFRESHED) await d.reply(method, (f) => ok(valueOf(method, `${f}obsolete`)), '/a');
    const saved = s.state().places['/a'];
    expect([saved?.cache.prs, saved?.cache.files, saved?.cache.settings, saved?.repo]).toEqual([[], [], null, []]);
    await d.replyAll('fresh', '/a');
    expect(s.state().places['/a']?.cache.prs.map((p) => p.workId)).toEqual(['/afresh']);
    expect(s.state().extra.prs.map((p) => p.workId)).toEqual(['/b1']);
  });

  it('asks the checkout once when the land rebuilds a room that grew past the daemon\'s tail', async () => {
    const r = await filed('9', 10);
    await r.d.replyAll('1');
    await r.switchRepo('/a');
    await r.d.replyAll('2');
    const from = r.d.calls.length;
    const moving = r.switchRepo('/b');
    expect(r.s.state().tree.order).toContain('9');
    await moving;
    expect(r.s.state().tree.order).not.toContain('9');
    await refreshedOnce(r, from, '/b', '2');
  });
});

describe('a refresh after a reconnect', () => {
  it('asks each read once, and keeps the panes drawn until the answers land over them', async () => {
    const r = await visited();
    for (const gen of ['2', '3']) {
      const from = r.d.calls.length;
      await r.reconnect();
      await refreshedOnce(r, from, '/b', gen);
    }
  });

  it('drops an answer asked before it: the reconnect asked its own', async () => {
    const { d, view, reconnect } = await filed('9', 10);
    await reconnect();
    await d.reply('prs.list', (f) => ok(valueOf('prs.list', `${f}late`)));
    expect(view().prs).toEqual(['/b1']);
    await d.replyAll('2');
    expect(view()).toEqual(drawn('/b', '2'));
  });
});

describe('two answers to the same read', () => {
  it('keeps the newer when the older lands last', async () => {
    const { d, s, fx, view } = await filed('9', 10);
    s.event(asStamped({ type: 'task.alert', taskId: '9', kind: 'pr', detail: '#2 is waiting on approval' }, { seq: 12, repo: '/b' }));
    fx.run();
    expect(d.asks.filter((a) => a.method === 'prs.list')).toHaveLength(2);
    await d.reply('prs.list', () => ok(valueOf('prs.list', 'newer')), '/b', 1);
    expect(view().prs).toEqual(['newer']);
    await d.reply('prs.list', () => ok(valueOf('prs.list', 'older')));
    expect(view().prs).toEqual(['newer']);
  });

  it('refuses an answer it cannot read, and the panes keep what they drew', async () => {
    const { d, view, reconnect } = await visited();
    await reconnect();
    await d.reply('prs.list', () => ok([{ workId: 7 }]));
    await d.reply('repo.files', () => ok('not a list'));
    expect(view()).toEqual(drawn('/b', '1'));
  });
});

/** A task's change of one file, as `task.hunks` answers it. */
const change = (file: string) => ({ checkout: '/w', files: [{ file, added: 1, removed: 0 }], hunks: [{ index: 0, file, added: 1, removed: 0, at: 1, lines: [`+${file}`] }], findings: [], reviewer: '' });
/** Task 2's card in the conversation, finished and waiting on a merge: its peek reads the change. */
const READY: Keyed = { kind: 'pair', key: 'done:2', ink: 'accent', verb: '#2', subject: 'slug trims spaces', fact: '', result: 'verified', right: 'd diff · m merge', task: '2', seq: 1 };
/** The folder of each `task.hunks` asked since `from`. */
const hunksAsked = (d: ReturnType<typeof daemon>, from: number): readonly string[] => d.calls.slice(from).filter((c) => c.method === 'task.hunks').map((c) => c.folder);
/** Task 2 selected on a worker tab, so its diff pane is drawn, and the effects run: the hunks asked since `from`. */
const onTask2 = (s: ReturnType<typeof rig>['s'], fx: ReturnType<typeof rig>['fx'], d: ReturnType<typeof daemon>, from: number): readonly string[] => {
  s.patch({ selected: '2' });
  fx.run();
  return hunksAsked(d, from);
};

describe('the diff pane\'s hunks', () => {
  // The pane closes two ways: the Briefy tab stands the board where it was, and `^A d` pins it shut.
  const CLOSES = [
    ['the Briefy tab', (c: Ui['cockpit']): Partial<Ui> => ({ cockpit: gotoTab(c, 0) }), (c: Ui['cockpit']): Partial<Ui> => ({ cockpit: gotoTab(c, 1) })],
    ['a pin', (): Partial<Ui> => ({ diffPin: 'off' }), (): Partial<Ui> => ({ diffPin: 'auto' })],
  ] as const;
  it.each(CLOSES)('are never asked while %s closes the pane, and asked once when it opens again after refreshes', async (_, close, open) => {
    const { d, s, fx, reconnect } = await visited();
    const hunks = (from: number): number => d.counted(from, ['task.hunks'])['task.hunks'] ?? -1;
    s.patch({ selected: '2' });
    fx.run();
    expect([s.state().ui.cockpit.front, hunks(0)]).toEqual([false, 1]);
    await d.replyAll('2');
    s.patch(close(s.state().ui.cockpit));
    fx.run();
    const from = d.calls.length;
    for (const gen of ['3', '4']) {
      await reconnect();
      await d.replyAll(gen);
    }
    expect(hunks(from)).toBe(0);
    s.patch(open(s.state().ui.cockpit));
    fx.run();
    fx.run();
    expect([s.state().ui.selected, hunks(from)]).toEqual(['2', 1]);
    await d.replyAll('5');
    await reconnect();
    expect(hunks(from)).toBe(2);
  });

  it('are one call when the pane and a card\'s peek read the same task, and each draws the answer', async () => {
    const { d, s, fx } = await visited();
    const from = d.calls.length;
    s.set({ screen: { ...s.state().screen, lines: [READY] } });
    expect(onTask2(s, fx, d, from)).toEqual(['/b']);
    await d.reply('task.hunks', () => ok(change('slug.sh')));
    expect([s.state().extra.peeks['2']?.file, s.state().extra.diff?.hunks.map((h) => h.file)]).toEqual(['slug.sh', ['slug.sh']]);
  });

  it('asked for the project left never draw on the one moved to, which asks its own', async () => {
    const { d, s, fx, switchRepo } = await visited();
    onTask2(s, fx, d, 0);
    await switchRepo('/a');
    expect(onTask2(s, fx, d, 0)).toEqual(['/b', '/a']);
    await d.reply('task.hunks', () => ok(change('b.ts')), '/b');
    expect([s.state().extra.diff, s.state().places['/b']?.cache.diff?.hunks.map((h) => h.file)]).toEqual([null, ['b.ts']]);
    await d.reply('task.hunks', () => ok(change('a.ts')), '/a');
    expect(s.state().extra.diff?.hunks.map((h) => h.file)).toEqual(['a.ts']);
  });

  it('ask an open file of the whole Changes diff only while Changes is drawn, once across held switches', async () => {
    const { d, s, fx } = await visited();
    onTask2(s, fx, d, 0);
    await d.reply('task.hunks', () => ok({ ...change('a.ts'), files: [...change('a.ts').files, ...change('b.ts').files] }));
    s.patch({ cockpit: boardLocalTo(s.state().ui.cockpit, { whole: true }), diffFolds: { ...s.state().ui.diffFolds, [foldKey('2', 'b.ts')]: true }, diffPin: 'off' });
    const from = d.calls.length;
    fx.run();
    expect(hunksAsked(d, from)).toEqual([]);
    for (const phase of ['pending', 'held'] as const) {
      for (const tab of ['checks', 'board', 'review', 'changes'] as const) {
        s.patch({ diffPin: 'auto', cockpit: selectBoardTab(s.state().ui.cockpit, tab) });
        fx.run();
        expect(hunksAsked(d, from), `${phase} ${tab}`).toEqual(phase === 'held' || tab === 'changes' ? ['/b'] : []);
      }
      if (phase === 'pending') {
        fx.run();
        expect(hunksAsked(d, from)).toEqual(['/b']);
        await d.reply('task.hunks', () => ok({ hunks: change('b.ts').hunks }));
        expect(s.state().extra.diff?.loaded).toEqual(['a.ts', 'b.ts']);
      }
    }
  });

  it('say where they failed, on the pane', async () => {
    const { d, s, fx } = await visited();
    s.patch({ cockpit: newTab(s.state().ui.cockpit), selected: '2' });
    fx.run();
    await d.reply('task.hunks', () => err('git is not answering'));
    expect(s.state().extra.diff?.unread).toBe('git is not answering');
  });
});
