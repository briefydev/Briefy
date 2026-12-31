// The holder and the reconnect (T36), on clients that die on cue. What is asserted is the session: the bar's
// word while the daemon is gone, the draft and the queue kept across the outage, and the screen rebuilt from
// what the daemon that came back answered — never from the ghost's.
import { afterEach, describe, expect, it, vi } from 'vitest';
import { OLDER, reloadState, restoreClient, takeUpdate, type ReloadState } from './reload.js';
import { BACK, createReconnect, holderOf } from './reconnect.js';
import { everyFrame, mount, settle } from './drive-fixture.js';
import { transcriptSinceParams, type BoardRow } from '../core/rpc.js';
import { boardRow } from '../evals/board-fixture.js';
import { buildStamp } from '../harness/install.js';
import { CLIENT } from '../core/budgets.js';
import { clientLogFrom, sessionOn } from './loop-fixture.js';
import { keptDeckRows, liveInputOf, statusLineOf } from './readings.js';
import { BUSY, GONE } from '../ui/status.js';
import type { Client } from '../ui/client.js';
import type { Stamped } from '../core/events.js';
import type { Tree } from '../ui/tree.js';
import { emptyEditor, expandPastes, reduceEditor, type Editor } from '../ui/editor.js';
import { draftOf, type NewPick } from '../ui/new-form.js';
import { parsed } from '../core/json.js';
import { err, ok, type Result } from '../core/result.js';
import { sleep } from '../core/time.js';
import { FRAME_MS } from '../ui/coalesce.js';
import { fakeClient, type FakeClient } from '../evals/frame-fixture.js';
import * as deck from '../ui/deck.js';
import type { Wake } from '../revive.js';
import { STOPPED_ON_PURPOSE } from '../core/stop-mark.js';
import { answeredHere } from './local-card.js';
import { giveBack, keepLost, lostAtBack, saysLostLine } from './lost-line.js';
import { tellsSent } from './file-task.js';

const LOST = 'Briefy lost the connection before your last line was confirmed.';
import { DISCONNECTED } from '../ui/client.js';

const CARD = { questionId: 'q9', text: 'push?', options: ['allow', 'deny'], kind: 'permission' as const };
const CREATED: Stamped = { type: 'task.created', taskId: '7', brief: 'the daemon\'s own task', compiled: null, seq: 1, at: 1 };
const DONE: Stamped = { type: 'turn.done', turnId: 't', usage: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 }, ttftMs: null, totalMs: 1, seq: 2, at: 2 };
const TAIL: readonly Stamped[] = [CREATED];

/** A client whose socket can be killed (`die`), answering what an attach and a rebuild ask for.
 *  `refuse`: the methods its daemon answers with an error, read at each call; `hold`: what every call waits on. */
const mortal = (o: { readonly pending?: readonly (typeof CARD | { readonly questionId: string; readonly text: string; readonly options: readonly string[]; readonly secret: true })[]; readonly tail?: readonly Stamped[]; readonly refuse?: ReadonlySet<string>; readonly hold?: Promise<void>; readonly board?: () => readonly BoardRow[]; readonly build?: string } = {}): FakeClient => {
  const answers: Readonly<Record<string, unknown>> = {
    'repo.attach': { repo: '/a', candidate: 'fake:a', adapters: [] },
    status: { candidate: 'fake:a', prefixHash: '', busy: false, pending: o.pending ?? [], adapters: [], ...(o.build === undefined ? {} : { build: o.build }) },
    'front.list': null,
    'board.list': [],
    'transcript.tail': o.tail ?? [],
    'profile.get': 'auto-edits',
  };
  const fake = fakeClient((method) => (method === 'board.list' && o.board !== undefined ? o.board() : method in answers ? answers[method] : true),(method) => (o.refuse?.has(method) === true ? `${method} did not answer` : null));
  const { hold } = o;
  if (hold === undefined) return fake;
  // The call is recorded at once and answered only once `hold` lets go.
  return { ...fake, client: { ...fake.client, call: async (method, params) => { const answer = fake.client.call(method, params); await hold; return answer; } } };
};

const session = (client: Client): ReturnType<typeof sessionOn> => sessionOn(client, { repo: '/a', candidate: 'fake:a', adapters: [] });
/** The status bar's word for a session: what the person reads while the daemon is gone, busy or stopped. */
const bar = (s: ReturnType<typeof session>): string => statusLineOf(s.state(), liveInputOf(s.state(), { alive: false }, 0)).subject.head;

/** Polled until true, or thrown at after half a second: the reconnect tries every 5 ms here. */
const POLL = { timeout: 500, interval: 5 };
const until = (cond: () => boolean): Promise<void> => vi.waitFor(() => { expect(cond()).toBe(true); }, POLL);

describe('holderOf', () => {
  // The live walk, 2026-12-15: a window opened as its daemon restarted onto newer code stood at "Disconnected" for good.
  it('tells a listener of a death that came before it listened, and not once the next socket is in', async () => {
    const first = mortal(), holder = holderOf(first.client), heard: string[] = [];
    first.die();
    holder.onDead(() => heard.push('early'));
    expect(heard).toEqual([]);
    await Promise.resolve();
    holder.swap(mortal().client);
    holder.onDead(() => heard.push('late'));
    await Promise.resolve();
    expect(heard).toEqual(['early']);
  });

  it('fans events and deaths from whatever socket is underneath, and keeps the repo stamp across a swap', () => {
    const first = mortal();
    const holder = holderOf(first.client);
    const heard: string[] = [];
    let deaths = 0;
    holder.onEvent((e) => heard.push(e.type));
    holder.onDead(() => { deaths += 1; });
    holder.attach('/a');
    first.emit(CREATED);
    first.die();
    const second = mortal();
    holder.swap(second.client);
    second.emit(DONE);
    // The old socket is let go: nothing it says or does reaches the holder any more.
    first.emit(CREATED);
    first.die();
    expect(heard).toEqual(['task.created', 'turn.done']);
    expect(deaths).toBe(1);
  });

  // Scale step 6c: a command the socket died under goes again on the next socket, under the id it went with, so the
  // daemon runs it once whether the first send reached it or not; a read is not sent again.
  it('sends a command the socket died under again on the next socket, under one id', async () => {
    const first = mortal();
    const holder = holderOf(first.client);
    first.die();
    const merged = holder.call('task.merge', { taskId: '7' });
    const [read, line, named] = [holder.call('board.list'), holder.call('turn.run', { input: 'add a test' }), holder.call('turn.run', { input: 'add a test', ref: 'r1' })];
    await sleep(0);
    const second = mortal();
    holder.swap(second.client);
    expect([await merged, (await read).ok]).toEqual([ok(true), false]);
    const [was, again] = [first.asked.find((a) => a.method === 'task.merge'), second.asked.find((a) => a.method === 'task.merge')];
    expect(was?.cid).toMatch(/^[0-9a-f-]{36}$/u);
    expect(again?.cid).toBe(was?.cid);
    expect(second.calls).not.toContain('board.list');
    // A line to the chat goes again the same way; one sent under a name of its own is asked for by it, not sent twice.
    expect([(await line).ok, (await named).ok, second.asked.filter((a) => a.method === 'turn.run').map((a) => a.cid)]).toEqual([true, false, [first.asked.find((a) => a.method === 'turn.run')?.cid]]);
  });

  // Past the resend window a line is let go, a quit never waits on it, and one sent again goes to the folder it was sent in.
  it('lets go of a line after the resend window, holds no quit, and sends it again to the folder it was sent in', async () => {
    vi.useFakeTimers();
    try {
      const first = mortal(), holder = holderOf(first.client);
      holder.attach('/a');
      first.die();
      const late = holder.call('turn.run', { input: 'add a test' });
      await vi.advanceTimersByTimeAsync(CLIENT.resendMs + 1);
      const moved = holder.call('turn.run', { input: 'add a test' });
      holder.attach('/b');
      await vi.advanceTimersByTimeAsync(0);
      const second = mortal();
      holder.swap(second.client);
      expect([await late, (await moved).ok, second.asked.filter((a) => a.method === 'turn.run').map((a) => a.params)]).toEqual([err(DISCONNECTED), true, [{ repo: '/a', input: 'add a test' }]]);
      second.die();
      const quitting = holder.call('turn.run', { input: 'one more' });
      holder.close();
      expect(await quitting).toEqual(err(DISCONNECTED));
    } finally { vi.useRealTimers(); }
  });

  it('a close of its own is not a death', () => {
    const first = mortal();
    const holder = holderOf(first.client);
    let deaths = 0;
    holder.onDead(() => { deaths += 1; });
    holder.close();
    first.die();
    expect(deaths).toBe(0);
  });
});

describe('a form carried through client reload', () => {
  const pick: NewPick = { on: 'codex', offers: [{ id: 'codex', name: 'Codex', warm: true, models: [{ model: 'gpt-6-astra', efforts: ['high'] }] }], model: 1, effort: 1, agents: true, row: 'model' };
  const handoff = (newPick: NewPick, editor: Editor = emptyEditor()): ReloadState => {
    const captured: ReloadState[] = [];
    const s = sessionOn(fakeClient(() => null).client, { reload: (kept) => { captured.push(kept); } });
    s.patch({ newTask: editor.text, newDraft: editor, newPick });
    expect(takeUpdate(s, () => undefined)).toBe(true);
    const kept = captured[0];
    if (kept === undefined) throw new Error('no reload handoff');
    return reloadState.parse(parsed(JSON.stringify(kept)));
  };

  it('restores the selected agent, cursor and full paste, and sends nothing until Enter', async () => {
    const pasted = `first line\n  ${'context '.repeat(140)}\nlast line`;
    const inserted = reduceEditor(reduceEditor(emptyEditor(), { type: 'insert', text: 'review ' }), { type: 'insert', text: pasted });
    const editor = { ...inserted, cursor: 7 };
    const kept = handoff(pick, editor);
    expect(kept.newDraft?.cursor).toBe(7);
    const m = mount({ resume: kept, answer: (method) => method === 'task.room' ? { taskId: '90', signIn: '', mark: '⬢' } : null });
    try {
      expect(m.frame().join('\n')).toContain('agents');
      expect(m.frame().join('\n')).toContain('gpt-6-astra');
      expect(m.fake.calls).not.toContain('task.room');
      m.term.feed('carefully ');
      m.term.feed('\r');
      await until(() => m.fake.calls.includes('task.room'));
      expect(m.fake.asked.find((a) => a.method === 'task.room')?.params).toEqual({ cli: 'codex', model: 'gpt-6-astra', effort: 'high', prompt: `review carefully ${pasted}`, hands: true });
      expect(m.fake.calls).not.toContain('turn.run');
    } finally { m.app.quit(); }
  });

  it('keeps line and switch targets, panel focus, selection and the return-to-confirmation action', () => {
    const editor = { ...emptyEditor(), text: 'selected text', cursor: 8, anchor: 0 };
    const forms: NewPick[] = [
      { ...pick, line: { kind: 'rename', taskId: '7' } },
      { ...pick, line: { kind: 'tell', taskId: '8' } },
      { ...pick, line: { kind: 'folder', host: 'my-host' } },
      { ...pick, line: { kind: 'into', taskId: '9', then: { kind: 'call', method: 'task.merge', taskId: '9', asks: { kind: 'merge', taskId: '9' } } } },
      { ...pick, switching: { taskId: '10', from: 'previous-agent', room: true } },
      { ...pick, panel: { filter: 'cod', at: 1, more: true }, inRows: true },
    ];
    for (const newPick of forms) {
      const s = sessionOn(fakeClient(() => null).client);
      restoreClient(s, handoff(newPick, editor));
      expect(s.state().ui.newPick).toEqual(newPick);
      expect(draftOf(s.state().ui)).toMatchObject({ text: editor.text, cursor: 8, anchor: 0 });
    }
  });

  it('drops typed keys and pending-request flags, with a clear recovery message', () => {
    const secret = 'test-key-not-for-disk';
    const kept = handoff({ ...pick, key: secret });
    expect(JSON.stringify(kept)).not.toContain(secret);
    expect(kept.newPick?.key).toBeUndefined();
    expect(kept.newPick?.refused).toBe('Reloaded — paste the key again to continue.');
    const waiting = handoff({ ...pick, opening: true, stepped: { asked: 1, line: 'opening', at: 0 } });
    expect(waiting.newPick?.opening).toBeUndefined();
    expect(waiting.newPick?.stepped).toBeUndefined();
    expect(waiting.newPick?.refused).toBe('Reloaded while waiting for a reply. Check its result before trying again.');
  });

  it('brings back with ↑ the line typed before a new window or a reload, and keeps the draft carried over', () => {
    const tail: readonly Stamped[] = [{ type: 'turn.started', turnId: 't1', kind: 'chat', input: 'fix the login', typed: 'here', seq: 1, at: 1, repo: '/r/triage' }];
    const captured: ReloadState[] = [];
    const before = sessionOn(fakeClient(() => null).client, { reload: (kept) => { captured.push(kept); } });
    before.updateEditor((e) => reduceEditor(e, { type: 'insert', text: 'half typed' }));
    takeUpdate(before, () => undefined);
    const [resume] = captured;
    if (resume === undefined) throw new Error('no reload handoff');
    for (const m of [mount({ tail }), mount({ tail, resume })]) {
      const draft = m.app.state().editor.text;
      m.term.feed('\u001b[A');
      const up = m.app.state().editor.text;
      m.term.feed('\u001b[B');
      expect([up, m.app.state().editor.text]).toEqual(['fix the login', draft]);
      m.app.quit();
    }
  });

  it('accepts the older handoff format without inventing paste contents', () => {
    const kept = handoff(pick, { ...emptyEditor(), text: 'older draft', cursor: 3 });
    const legacy = reloadState.parse(parsed(JSON.stringify({ ...kept, newDraft: undefined, newPick: undefined })));
    const s = sessionOn(fakeClient(() => null).client);
    restoreClient(s, legacy);
    expect(expandPastes(draftOf(s.state().ui))).toBe('older draft');
    expect(draftOf(s.state().ui).cursor).toBe('older draft'.length);
  });
});

describe('createReconnect', () => {
  const rig = (next: () => Result<Client, string>, o: { readonly tells?: true; readonly tail?: readonly Stamped[] } = {}) => {
    const first = mortal();
    const holder = holderOf(first.client);
    const s = session(holder);
    const said: string[] = [];
    let settled = 0;
    const r = createReconnect(holder, { session: s, again: () => Promise.resolve(next()), say: (t) => { said.push(t); }, settle: () => { settled += 1; }, everyMs: 5, ...o });
    return { first, holder, s, said, settled: () => settled, stop: r.stop };
  };

  // The walk, 2026-12-08: Briefy's own dropped check was offered in the deck as `queued · #2`. A removed row is not
  // fetched again, so the state it left with is stale; the board hides it, and the deck now follows the board.
  it('offers no removed task in the deck, as the board shows none, and keeps a merged one', () => {
    const s = sessionOn(mortal().client, { board: [boardRow(5, 'running'), boardRow(6, 'running'), { ...boardRow(7, 'done'), state: 'merged' }] });
    const rows = keptDeckRows();
    const offered = (): readonly string[] => rows(s.state().tree, s.state().screen.questions, s.state().screen.names).map((r) => `${r.taskId} ${r.state}`);
    expect(offered()).toEqual(['6 running', '7 running', '8 merged']);
    s.event({ type: 'task.dismissed', taskId: '7', seq: 3, at: 3 });
    s.event({ type: 'task.dismissed', taskId: '8', seq: 4, at: 4 });
    expect(offered()).toEqual(['6 running', '8 merged']);
  });

  it('keeps deck projections until row or title context changes, including related and retained names', () => {
    const s = sessionOn(mortal().client, { board: [
      { ...boardRow(6, 'running'), name: 'Improve search', goalId: 'g12' },
      { ...boardRow(7, 'running'), reviewOf: '7', brief: 'Review the change', goalId: 'g12', mode: 'review' },
      { ...boardRow(8, 'running'), brief: 'Read the code and plan goal g12', goalId: 'g12', mode: 'investigate', origin: { kind: 'answer', ref: 'g12' } },
    ] });
    const rows = keptDeckRows();
    const read = () => rows(s.state().tree, s.state().screen.questions, s.state().screen.names);
    const first = read();
    expect(first.map((r) => [r.title, r.goalTitle])).toEqual([
      ['Improve search', 'Improve search'],
      ['Review · Improve search', 'Improve search'],
      ['Plan · Improve search', 'Improve search'],
    ]);
    expect(read()).toBe(first);
    s.event({ type: 'task.renamed', taskId: '7', name: 'Faster search', seq: 3, at: 3 });
    const renamed = read();
    expect(renamed).not.toBe(first);
    expect(renamed.map((r) => r.title)).toEqual(['Faster search', 'Review · Faster search', 'Plan · Faster search']);
    s.event({ type: 'goal.planning', goalId: 'g12', line: 'Search experience', step: '', seq: 4, at: 4 });
    const retained = read();
    expect(retained.map((r) => r.goalTitle)).toEqual(['Search experience', 'Search experience', 'Search experience']);
    expect(retained[2]?.title).toBe('Plan · Search experience');
    expect(read()).toBe(retained);
    const projected = vi.spyOn(deck, 'deckItems');
    try {
      s.patch({ deck: true });
      s.plan();
      expect(projected.mock.lastCall?.[1].rows[2]?.title).toBe('Plan · Search experience');
    } finally { projected.mockRestore(); }
    s.event({ type: 'worker.text', taskId: '7', workerId: 'w6', text: 'still working', seq: 5, at: 5 });
    expect(read()).toBe(retained);
    s.event({ ...CREATED, taskId: '8', brief: 'Review the change', reviewOf: '9', seq: 6, at: 6 });
    expect(read()[1]?.title).toBe('Review · Search experience');
    s.dispatch({ type: 'local.restore', questions: [{ ...CARD, taskId: '7' }] });
    expect(read()[0]?.waiting).toBe(true);
    // The older two-argument caller still gets canonical titles from tasks alone.
    expect(rows(s.state().tree, [])[2]?.goalTitle).toBe('Faster search');
    expect(rows({ ...s.state().tree, tasks: {}, order: ['missing'] }, [])[0]?.title).toBe('planned work');
    expect(rows({ ...s.state().tree, tasks: {}, order: [] }, [])).toEqual([]);
  });

  it('names a hidden card from task and retained context, including missing and front-owned work', () => {
    const s = sessionOn(mortal().client, { board: [
      { ...boardRow(6, 'running'), brief: 'Read the code and plan goal g12', goalId: 'g12', mode: 'investigate', origin: { kind: 'answer', ref: 'g12' } },
    ] });
    s.patch({ cockpit: { ...s.state().ui.cockpit, front: false } });
    const hint = (): string => statusLineOf(s.state(), liveInputOf(s.state(), { alive: false }, 0)).hint.text;
    s.dispatch({ type: 'local.restore', questions: [{ ...CARD, taskId: '7' }] });
    expect(hint()).toBe('Plan asks');
    s.event({ type: 'goal.planning', goalId: 'g12', line: 'Search experience', step: '', seq: 3, at: 3 });
    expect(hint()).toBe('Plan · Search experience asks');
    s.event({ type: 'task.renamed', taskId: '7', name: 'Plan search', seq: 4, at: 4 });
    expect(hint()).toBe('Plan search asks');
    s.dispatch({ type: 'local.restore', questions: [{ ...CARD, taskId: 'missing' }] });
    expect(hint()).toBe('planned work asks');
    s.dispatch({ type: 'local.restore', questions: [CARD] });
    expect(hint()).not.toContain('asks');
  });

  it('the socket dies: the bar says so, the draft stays, a line typed queues; the daemon back: rebuilt, queue kept', async () => {
    // Of two lines of the same words, the answer took the second while the socket was down.
    const second = mortal({ pending: [CARD], tail: [...TAIL, { type: 'turn.steered', turnId: 't', input: 'typed while away', ref: 'r2', seq: 2, at: 2 }] });
    let up = false;
    const { first, s, said, stop } = rig(() => (up ? ok(second.client) : err('ECONNREFUSED')));
    s.updateEditor((e) => reduceEditor(e, { type: 'set', text: 'open linkedin.com' }));
    // The ghost: a card the old daemon had up, and a queued line, both on the screen when the socket goes.
    s.dispatch({ type: 'local.restore', questions: [{ questionId: 'ghost', text: 'old?', options: ['y', 'n'] }] });
    first.die();
    expect(s.state().extra.gone).toBe(true);
    expect(bar(s)).toBe(GONE);
    s.setExtra((x) => ({ ...x, queue: [...x.queue, ...['r1', 'r2'].map((ref) => ({ ref, text: 'typed while away' }))] }));
    await sleep(20);
    // Not back yet: still gone, nothing said, the draft and the queue untouched.
    expect(s.state().extra.gone).toBe(true);
    expect(said).toEqual([]);
    up = true;
    await until(() => !s.state().extra.gone);
    expect(said).toEqual([BACK]);
    expect(bar(s)).not.toBe(GONE);
    // The daemon's state, never the ghost's: its card, its task, and the queue and draft this side kept.
    expect(s.state().screen.questions.map((q) => q.questionId)).toEqual(['q9']);
    expect(s.state().tree.order).toEqual(['7']);
    expect(s.state().extra.queue).toEqual([{ ref: 'r1', text: 'typed while away' }]);
    // Its card is up, so the draft waits under it; put away, the draft is in the line.
    expect(s.state().aside?.draft.text).toBe('open linkedin.com');
    s.patch({ cardHidden: 'q9' });
    expect(s.state().editor.text).toBe('open linkedin.com');
    expect(second.calls).toContain('repo.attach');
    stop();
  });

  // The line the socket took down comes back where it was typed once the daemon is back, never over a draft or into a card's line.
  const KEY = { ...CARD, questionId: 'k1', text: 'Paste the key', options: [], secret: true } as const;
  it('gives a lost line back into the empty draft once the daemon is back: never over a draft, never into a card\'s own line', async () => {
    for (const [draft, pending] of [['', []], ['a draft', []], ['', [KEY]]] as const) {
      let up = false;
      const second = mortal({ pending }), { s, said, stop, first } = rig(() => (up ? ok(second.client) : err('ECONNREFUSED')));
      s.updateEditor((e) => reduceEditor(e, { type: 'set', text: draft }));
      first.die();
      keepLost(s, 'add a test', '/a');
      expect(saysLostLine(s, (t) => { said.push(t); })('turn.run', DISCONNECTED)).toBe(true);
      up = true;
      await until(() => !s.state().extra.gone);
      const back = draft === '' ? 'It is back in the input box.' : 'Press ↑ to get it back.';
      expect([s.state().aside?.draft.text ?? s.state().editor.text, said.slice(-1)[0], s.state().extra.lost]).toEqual([draft === '' ? 'add a test' : draft, `${LOST} ${back}`, []]);
      // The secret's own line holds none of it.
      if (pending.length > 0) expect([s.state().aside?.row, s.state().editor.text]).toEqual([true, '']);
      stop();
    }
  });

  it('keeps a lost line for the folder it was sent in, across a move, and gives it back there', async () => {
    const s = session(mortal().client), said: string[] = [], tell = (t: string): void => { said.push(t); };
    const room = (folder: string) => ({ repo: folder, folder, candidate: 'fake:a', pending: [], fronts: null, board: [], profile: 'auto-edits' as const, adapters: [], tail: [] });
    // The move comes between the send and the socket's death coming back: both lines stay with `/a`.
    const sent = tellsSent(s, { call: () => { s.reattach(room('/b')); return Promise.resolve(err(DISCONNECTED)); } }, () => undefined);
    await sent.call('turn.run', { input: 'add a test' });
    s.reattach(room('/a'));
    await sent.call('turn.run', { input: 'and docs' });
    lostAtBack(s, tell);
    expect([s.state().editor.text, said]).toEqual(['', [`Briefy lost the connection before your last lines were confirmed. You get them back when you open a.`]]);
    s.reattach(room('/a'));
    giveBack(s, tell);
    expect([s.state().editor.text, said.at(-1), s.state().extra.lost]).toEqual(['add a test', 'Briefy lost the connection before your last lines were confirmed. It is back in the input box. The others are in ↑.', []]);
  });

  it('keeps the + box, and the words half typed into it, across a reconnect to the same folder (2026-10-01)', async () => {
    const second = mortal({ tail: TAIL });
    let up = false;
    const { first, s, stop } = rig(() => (up ? ok(second.client) : err('ECONNREFUSED')));
    s.patch({ newTask: 'half a line' });
    first.die();
    up = true;
    await until(() => !s.state().extra.gone);
    expect(s.state().ui.newTask).toBe('half a line');
    stop();
  });

  it('knocks again where the new socket dies while the room is read off it, and is back only on one that lives', async () => {
    const second = mortal({ board: () => { second.die(); return []; } });
    const sockets = [second, mortal()];
    const { first, s, said, stop } = rig(() => { const next = sockets.shift(); return next === undefined ? err('ECONNREFUSED') : ok(next.client); });
    first.die();
    await until(() => said.length > 0);
    expect([said, s.state().extra.gone, sockets.length, second.calls.includes('board.list')]).toEqual([[BACK], false, 0, true]);
    stop();
  });

  it('quit while the socket is opening: the one that opens is closed, never held', async () => {
    const late = mortal();
    let closed = false;
    const client: Client = { ...late.client, close: () => { closed = true; } };
    const first = mortal();
    const holder = holderOf(first.client);
    const s = session(holder);
    const r = createReconnect(holder, { session: s, again: () => sleep(15).then(() => ok(client)), say: () => undefined, settle: () => undefined, everyMs: 5 });
    first.die();
    await sleep(10);
    r.stop();
    await sleep(30);
    expect(closed).toBe(true);
    expect(s.state().extra.gone).toBe(true);
    expect(late.calls).toEqual([]);
  });

  // `briefy --host`: an ssh link's reasons are sentences worth reading, said once each; a local socket's are errnos,
  // and the first test above holds that they stay unsaid.
  it('says why an ssh link did not come back, once per reason, and the daemon back when it does', async () => {
    const reasons = ['the link to box is down: Connection refused — reconnecting', 'the link to box is down: Connection refused — reconnecting', 'the link to box is down: Permission denied (publickey). — reconnecting'];
    const second = mortal();
    const { first, s, said, stop } = rig(() => (reasons.length > 0 ? err(reasons.shift() ?? '') : ok(second.client)), { tells: true });
    first.die();
    await until(() => !s.state().extra.gone);
    expect(said).toEqual(['the link to box is down: Connection refused — reconnecting', 'the link to box is down: Permission denied (publickey). — reconnecting', BACK]);
    stop();
  });

  // S17: the room went blank the moment the daemon came back, until five reads had answered, and a read that
  // failed on the way landed its empty stand-in over the room — a board you had a moment ago, gone.
  /** Task 7 on screen, then the socket dies, and the daemon that answers next has task 8 instead. */
  const outage = (o: { readonly refuse?: ReadonlySet<string>; readonly hold?: Promise<void> }) => {
    const second = mortal({ tail: [{ ...CREATED, taskId: '8' }], ...o });
    const r = rig(() => ok(second.client));
    r.s.event(CREATED);
    r.first.die();
    return { ...r, second };
  };

  it('keeps the room drawn while the reads are out, then lands the daemon\'s fresh state over it', async () => {
    let release = (): void => undefined;
    const { second, s, stop } = outage({ hold: new Promise<void>((done) => { release = done; }) });
    // The first read out is the hello now (step 6b), and the room stays drawn behind it as behind any.
    await until(() => second.calls.includes('hello'));
    expect(s.state().tree.order).toEqual(['7']);
    release();
    await until(() => !s.state().extra.gone);
    expect(s.state().tree.order).toEqual(['8']);
    stop();
  });

  it('a refresh that misses a read keeps the room it had, and the next one recovers', async () => {
    const refuse = new Set(['board.list']);
    const { s, said, stop } = outage({ refuse });
    await until(() => !s.state().extra.gone);
    expect([s.state().tree.order, said]).toEqual([['7'], [BACK]]);
    refuse.clear();
    await until(() => s.state().tree.order.includes('8'));
    // The reread lands on the socket it has: the daemon was back already, and is not said back twice.
    expect([s.state().tree.order, said]).toEqual([['8'], [BACK]]);
    stop();
  });

  it('the daemon running but silent: the bar says Briefy is busy, never gone; it speaks and the bar is its own; it dies and it is gone', () => {
    const first = mortal();
    const told = new Set<(since: number | null) => void>();
    const holder = holderOf({ ...first.client, onBusy: (l) => { told.add(l); return () => { told.delete(l); }; } });
    const s = session(holder);
    const r = createReconnect(holder, { session: s, again: () => Promise.resolve(err('ECONNREFUSED')), say: () => undefined, settle: () => undefined, everyMs: 5 });
    const busy = (since: number | null): void => {
      for (const l of told) l(since);
    };
    busy(Date.now());
    expect([s.state().extra.daemonBusy, s.state().extra.gone, bar(s)]).toEqual([true, false, BUSY]);
    busy(null);
    expect(bar(s)).not.toBe(BUSY);
    busy(Date.now());
    first.die();
    expect([s.state().extra.daemonBusy, s.state().extra.gone, bar(s)]).toEqual([false, true, GONE]);
    r.stop();
  });

  // A client connected all along can still draw a task working after the daemon has merged it. So the board is read
  // every `checkMs` and on focus, and a crew that differs is logged and drawn again.
  describe('the crew checked against the daemon’s board (S208)', () => {
    afterEach(() => {
      vi.useRealTimers();
    });
    const row = (id: string, state: string): BoardRow => ({ ...boardRow(0, 'done'), id, state });
    /** Task 7 queued on screen; the daemon's board is `board()`, its build `build`. */
    const checking = (o: { readonly board: () => readonly BoardRow[]; readonly build?: string; readonly checkMs?: number; readonly reload?: (build: string) => void; readonly quietFor?: () => number }) => {
      const first = mortal({ board: o.board, ...(o.build === undefined ? {} : { build: o.build }) });
      const holder = holderOf(first.client);
      const s = session(holder);
      s.event(CREATED);
      const said: string[] = [];
      const r = createReconnect(holder, { session: s, again: () => Promise.resolve(err('ECONNREFUSED')), say: (t) => { said.push(t); }, settle: () => undefined, everyMs: 5, checkMs: o.checkMs ?? 60_000, ...(o.reload === undefined ? {} : { reload: o.reload }), ...(o.quietFor === undefined ? {} : { quietFor: o.quietFor }) });
      return { first, s, said, r, written: clientLogFrom() };
    };

    // A window on older code than its daemon drops the kinds of live line it does not know. It takes the update by
    // itself, as R would, once nothing has been typed for a while — never under a person typing, and once.
    it('takes the update by itself once nothing has been typed for a while, never while typing, and once', async () => {
      const build = String(Number(buildStamp()) + 1_000);
      let quiet = 0;
      const taken: string[] = [];
      const { s, r } = checking({ board: () => [row('7', 'queued')], build, reload: (b) => { taken.push(b); }, quietFor: () => quiet });
      await r.check();
      expect(s.state().screen.questions.map((q) => q.text)).toEqual([OLDER]);
      await sleep(40);
      expect(taken).toEqual([]);
      quiet = CLIENT.reloadQuietMs;
      await until(() => taken.length > 0);
      await sleep(40);
      await r.check();
      expect(taken).toEqual([build]);
      r.stop();
    });

    it('a board that agrees is read and nothing else: no refresh, no line', async () => {
      const { first, r, written } = checking({ board: () => [row('7', 'queued')] });
      await r.check();
      expect([first.calls.filter((m) => m !== 'hello'), written()]).toEqual([['status', 'board.list'], []]);
      r.stop();
    });

    it('a board that differs: one line saying what, and the crew drawn again through the reconnect’s refresh', async () => {
      const { first, s, said, r, written } = checking({ board: () => [row('7', 'merged'), row('8', 'done')] });
      await r.check();
      expect(written()).toHaveLength(1);
      expect(written()[0]).toMatch(/^\S+Z drift board\.list · task 7: queued here, merged on the daemon · task 8: missing here \(done on the daemon\)$/u);
      expect(first.calls).toEqual(expect.arrayContaining(['board.list', 'status', 'repo.attach']));
      expect([s.state().tree.tasks['7']?.state, s.state().tree.order]).toEqual(['merged', ['7', '8']]);
      expect(said).toEqual([]);
      r.stop();
    });

    it('detects newer code even when the board agrees, leaves one persistent card, and stops reading the board', async () => {
      const { first, s, said, r, written } = checking({ board: () => [row('7', 'queued')], build: String(Number(buildStamp()) + 1_000) });
      s.updateEditor((e) => reduceEditor(e, { type: 'set', text: 'unsent draft' }));
      await r.check();
      await r.check();
      await r.check();
      expect(s.state().screen.questions.map((q) => [q.text, q.options])).toEqual([[OLDER, ['R']]]);
      expect(first.calls.filter((m) => m !== 'draft.begun' && m !== 'hello')).toEqual(['status']);
      // The card is up, so the draft waits under it; put away, the draft is in the line.
      expect(s.state().aside?.draft.text).toBe('unsent draft');
      s.patch({ cardHidden: s.state().screen.questions[0]?.questionId ?? null });
      expect(s.state().editor.text).toBe('unsent draft');
      expect(said).toEqual([]);
      expect(written()).toHaveLength(1);
      r.stop();
    });

    it('R and Enter reload only the focused update card, keeps the stashed draft and restores it without a chat turn', async () => {
      const board = [row('7', 'running')];
      let kept: ReloadState | undefined;
      let reloads = 0;
      const m = mount({ board, again: () => Promise.resolve(err('offline')), reload: (state) => { kept = state; reloads += 1; }, answer: (method) => method === 'status' ? { candidate: 'fake:a', prefixHash: '', busy: false, pending: [], adapters: [], build: String(Number(buildStamp()) + 1_000) } : null });
      m.term.feed('unsent draft');
      m.term.feed('\u001b[I');
      await until(() => m.frame().join('\n').includes(OLDER));
      m.term.feed('R');
      expect(reloads).toBe(0); // The composer owns letters while it has a draft.
      m.term.feed('\u0013'); // The existing stash gesture leaves the update card focused.
      expect(m.frame().join('\n')).toContain(OLDER);
      m.term.feed('R');
      expect(reloads).toBe(0);
      m.term.feed('\r');
      m.term.feed('\r');
      if (reloads === 0) m.app.quit();
      expect(reloads).toBe(1);
      await m.app.done;
      expect(reloads).toBe(1);
      expect(kept?.draft.stashed).toBe('unsent draftR');
      expect(kept?.folder).toBe('/r/triage');
      expect(m.fake.calls).not.toContain('chat');
      const restored = mount({ board, ...(kept === undefined ? {} : { resume: kept }) });
      restored.term.feed('\u0013');
      expect(restored.frame().join('\n')).toContain('unsent draftR');
      restored.app.quit();
    });

    it('asks every checkMs while connected, and never while the daemon is gone', async () => {
      const { first, r } = checking({ board: () => [row('7', 'queued')], checkMs: 5 });
      const asked = (): number => first.calls.filter((m) => m === 'board.list').length;
      await until(() => asked() >= 2);
      first.die();
      const atDeath = asked();
      await sleep(30);
      expect(asked()).toBe(atDeath);
      r.stop();
    });

    it('asks when the window gains focus', async () => {
      const board = [row('7', 'running')];
      const m = mount({ board, answer: (method) => (method === 'board.list' ? board : null), again: () => Promise.resolve(err('ECONNREFUSED')) });
      await sleep(20);
      const before = m.fake.calls.filter((c) => c === 'board.list').length;
      board[0] = row('7', 'merged');
      m.term.feed('\u001b[I');
      await until(() => m.fake.calls.filter((c) => c === 'board.list').length > before);
      m.app.quit();
    });
  });

  it('a second death after the return is noticed again, and stop ends the retries', async () => {
    const second = mortal();
    const third = mortal();
    const sockets = [second, third];
    let opened = 0;
    const { first, s, stop } = rig(() => { opened += 1; return ok((sockets.shift() ?? third).client); });
    first.die();
    await until(() => !s.state().extra.gone);
    second.die();
    expect(s.state().extra.gone).toBe(true);
    await until(() => !s.state().extra.gone);
    expect(opened).toBe(2);
    third.die();
    stop();
    await sleep(30);
    expect(opened).toBe(2);
  });

  // Scale step 6b (design §4.6 "a restart resumes clients without a full refetch"): a socket that comes back to a daemon
  // that resumes reads what it missed — the conversation after the newest kept event it heard, the rows written since —
  // and never the whole room; a gap the daemon cannot cover is the whole room, as before.
  describe('a reconnect that resumes', () => {
    const HELLO = { wire: 1, build: buildStamp(), capabilities: ['rows', 'topics', 'resume'] };
    /** `kept`: what the daemon kept while this client was away, read since a seq as its store reads it. `live`: what it
     *  keeps once the new socket is there, said on that socket as it keeps it, while it answers `during` — and the read
     *  since answered frames after, as a socket's own read comes, so the loop has drawn what it heard live by then.
     *  `board`: what its rows answer. `packed`: what that read answers instead, where the store joined an answer's words by then. */
    const resuming = (o: { readonly more: boolean; readonly build?: string; readonly board?: { readonly rows: readonly BoardRow[]; readonly ids: readonly string[] }; readonly kept?: readonly Stamped[]; readonly packed?: readonly Stamped[]; readonly live?: { readonly during: string; readonly events: readonly Stamped[] } }): FakeClient => {
      const answers: Readonly<Record<string, unknown>> = {
      hello: { ...HELLO, ...(o.build === undefined ? {} : { build: o.build }) },
      'repo.attach': { repo: '/a', candidate: 'fake:a', adapters: [] },
      'board.since': o.board ?? { rows: [{ ...boardRow(6, 'done'), summary: 'landed' }], ids: ['7'] },
      status: { candidate: 'fake:a', prefixHash: '', busy: false, pending: [CARD], adapters: [] },
      'board.list': [],
      'transcript.tail': [],
      };
      const kept = [...(o.kept ?? [DONE])];
      const daemon = fakeClient((method, params) => {
        if (method === o.live?.during) {
          for (const e of o.live.events) {
            kept.push(e);
            daemon.emit(e);
          }
        }
        if (method !== 'transcript.since') return answers[method] ?? true;
        const { seq } = transcriptSinceParams.parse(params);
        const since = { events: o.more ? [] : (o.packed ?? kept).filter((e) => e.seq > seq), more: o.more };
        return o.live === undefined ? since : sleep(2 * FRAME_MS).then(() => since);
      });
      return daemon;
    };
    /** The daemon goes, the client finds the next one, and stops. */
    const backAgain = async ({ first, s, stop }: Pick<ReturnType<typeof rig>, 'first' | 's' | 'stop'>): Promise<void> => {
      first.die();
      await until(() => !s.state().extra.gone);
      stop();
    };
    const away = async (next: FakeClient, heard: readonly Stamped[] = []): Promise<{ readonly busy: boolean; readonly next: FakeClient; readonly tree: Tree; readonly cards: readonly string[]; readonly said: readonly string[] }> => {
      const { first, s, stop } = rig(() => ok(next.client), { tail: [CREATED] });
      // A card the daemon that went had up, drawn here: gone with it, never kept as the new daemon's.
      s.dispatch({ type: 'local.restore', questions: [{ ...CARD, questionId: 'went-with-it' }] });
      for (const e of [CREATED, ...heard]) first.emit(e);
      await backAgain({ first, s, stop });
      return { busy: s.state().screen.busy, next, tree: s.state().tree, cards: s.state().screen.questions.map((q) => q.questionId), said: s.state().screen.questions.map((q) => q.text) };
    };
    it('keeps no line the answer took while the socket was down, and keeps the one of the same words it did not', async () => {
      const next = resuming({ more: false, kept: [{ type: 'turn.steered', turnId: 't', input: 'and the docs', ref: 'r2', seq: 5, at: 5 }] });
      const { first, s, stop } = rig(() => ok(next.client), { tail: [CREATED] });
      first.emit(CREATED);
      s.setExtra((x) => ({ ...x, queue: ['r1', 'r2'].map((ref) => ({ ref, text: 'and the docs' })) }));
      await backAgain({ first, s, stop });
      expect(s.state().extra.queue).toEqual([{ ref: 'r1', text: 'and the docs' }]);
    });
    // Every line is read with the hello before it: the first word on a socket is always the hello.
    it('says hello before anything else on every socket, a call sent again when the first one died included', async () => {
      const next = resuming({ more: false });
      const { first, holder, s, stop } = rig(() => ok(next.client), { tail: [CREATED] });
      first.die();
      const again = holder.call('task.tell', { taskId: '6', text: 'use pnpm' });
      await until(() => !s.state().extra.gone);
      await again;
      stop();
      expect([first.calls[0], next.calls[0], next.calls.includes('task.tell')]).toEqual(['hello', 'hello', true]);
    });

    // Nothing is written on a row as Briefy lets go of it, so no row read since would say so.
    it('no longer holds a finished task Briefy let go of while this client was away', async () => {
      const next = resuming({ more: false, board: { rows: [], ids: ['6', '7'] } });
      const { first, s, stop } = rig(() => ok(next.client), { tail: [CREATED] });
      s.event({ type: 'task.row', taskId: '6', row: { ...boardRow(5, 'done'), inHand: true }, seq: 1.5, at: 1 });
      const held = (): unknown => s.state().tree.tasks['6']?.inHand;
      expect(held()).toBe(true);
      await backAgain({ first, s, stop });
      expect([next.calls.includes('board.since'), s.state().tree.tasks['6']?.state, held()]).toEqual([true, 'done', false]);
    });

    it('keeps what the socket said of a row over the older one read meanwhile', async () => {
      const row = { ...boardRow(5, 'done'), inHand: true };
      const let_go: Stamped = { type: 'task.row', taskId: '6', row: { ...row, inHand: false }, seq: 1.5, at: 2 };
      const next = resuming({ more: false, board: { rows: [row], ids: ['6', '7'] }, live: { during: 'board.since', events: [let_go] } });
      const { first, holder, s, stop } = rig(() => ok(next.client), { tail: [CREATED] });
      const heard = vi.fn((e: Stamped) => { s.event(e); });
      holder.onEvent(heard);
      await backAgain({ first, s, stop });
      expect(heard.mock.calls).toEqual([[let_go]]);
      expect(s.state().tree.tasks['6']).toMatchObject({ state: 'done', inHand: false });
    });

    it('stays in the folder on screen: every call after a restart is about it', async () => {
      const next = resuming({ more: false });
      const stamped: string[] = [];
      await away({ ...next, client: { ...next.client, attach: (folder) => { stamped.push(folder); } } });
      expect(stamped).toEqual(['/a']);
    });

    it('ends the turn the daemon went down under: the new one says nothing is running', async () => {
      const { busy, next: back } = await away(resuming({ more: false, kept: [] }), [{ type: 'turn.started', turnId: 't9', kind: 'chat', input: 'build it', seq: 2, at: 2 }]);
      expect([busy, back.calls.includes('transcript.tail')]).toEqual([false, false]);
    });
    it('reads the conversation after the newest event it heard and the rows since — never the board or the tail', async () => {
      const { next: back, tree, cards } = await away(resuming({ more: false }));
    expect(cards).toEqual(['q9']);
      // The row read since is drawn as a live row is: task 7 done, the summary the board gave it.
      expect([tree.tasks['7']?.state, tree.tasks['7']?.summary]).toEqual(['done', 'landed']);
      expect(back.calls).toEqual(expect.arrayContaining(['hello', 'repo.attach', 'transcript.since', 'board.since']));
      expect(back.calls.filter((m) => m === 'board.list' || m === 'transcript.tail')).toEqual([]);
      expect(back.asked.find((a) => a.method === 'transcript.since')?.params).toEqual({ seq: CREATED.seq });
    });

    // 2026-10-23: a window met a daemon restarted onto newer code and said so only at the minute's look. Its hello says
    // the build: the card is up as the socket lands, on no call of its own.
    it('finds a daemon restarted onto newer code off its hello, with no call of its own', async () => {
      const { next: back, said } = await away(resuming({ more: false, build: String(Number(buildStamp()) + 1_000) }));
      expect(said).toContain(OLDER);
      expect(back.calls.filter((m) => m === 'status')).toHaveLength(1);
    });

    it('reads the whole room where the daemon cannot cover the gap', async () => {
      const { next: back } = await away(resuming({ more: true }));
      expect(back.calls).toEqual(expect.arrayContaining(['transcript.since', 'board.list', 'transcript.tail']));
    });

    // 2026-11-24: what the socket says goes on to the room while the whole read is out, and moved the mark past the gap
    // that read was to fill: a second drop under it resumed after the gap, which no read ever filled.
    it('reads the whole room on the next socket where this one dropped under that read', async () => {
      const cut = resuming({ more: true, live: { during: 'transcript.since', events: [DONE] } });
      const dropped: Client = { ...cut.client, call: (method, params, o) => {
        if (method === 'repo.attach' && cut.calls.includes('transcript.since')) cut.die();
        return cut.client.call(method, params, o);
      } };
      const next = resuming({ more: false });
      const sockets = [dropped, next.client];
      const { first, s, stop } = rig(() => ok(sockets.shift() ?? next.client), { tail: [CREATED] });
      first.die();
      await until(() => !s.state().extra.gone);
      expect(next.calls.filter((m) => m === 'transcript.since' || m === 'transcript.tail')).toEqual(['transcript.tail']);
      stop();
    });

    // No row drawn twice or out of place after the daemon comes back mid-turn. What it keeps once the new socket is
    // there comes on that socket live: drawn ahead of the read of what was missed, the answer would stand above its
    // question and be drawn again from the read; heard before that read is asked, it would move the mark past what was
    // kept while away. Each is drawn once and in order, on every frame the client writes on its own clock,
    // mid-animation ones included.
    const ASKED = 'put the limiter on the retry path';
    const SAID = 'The limiter now wraps the retry.';
    const repo = '/r/triage';
    const started: Stamped = { type: 'turn.started', turnId: 'a', kind: 'chat', input: ASKED, seq: 2, at: 2, repo };
    const words = (text: string, seq: number): Stamped => ({ type: 'turn.delta', turnId: 'a', text, seq, at: seq, repo });
    const ended: Stamped = { ...DONE, turnId: 'a', seq: 5, at: 5, repo };
    const pieces = ['The limiter ', 'now wraps the retry.'].map((text, i) => words(text, i + 3));
    // 2026-11-24: an answer that ended under the resume was read as its one packed row, and its pieces, held meanwhile,
    // were drawn again after it.
    for (const { during, live, packed } of [
      { during: 'repo.attach', live: [words(SAID, 3), ended] },
      { during: 'transcript.since', live: [words(SAID, 3), ended] },
      { during: 'repo.attach', live: [...pieces, ended], packed: [started, words(SAID, 3), ended] },
    ]) {
      it(`draws what was kept while away and what came live during ${during} once each, on every frame${packed === undefined ? '' : ', its words packed'}`, async () => {
        const back = resuming({ more: false, kept: [started], live: { during, events: live }, ...(packed === undefined ? {} : { packed }) });
        const m = mount({ repo, tail: [CREATED], again: () => Promise.resolve(ok(back.client)) });
        const frames = everyFrame(m, [ASKED, SAID]);
        m.fake.die();
        // The reconnect tries again on its own budget's clock (a second), and the live batch lands a frame after the read.
        await vi.waitFor(() => { expect(m.app.frame().join('\n')).toContain(SAID); }, { timeout: 3_000, interval: 10 });
        await settle();
        expect(frames.broken()).toEqual([]);
        // Every frame held each row at most once: the last holds each, the one lost while away too.
        const shown = m.app.frame().join('\n');
        expect([ASKED, SAID, '⏺ '].map((text) => shown.split(text).length - 1)).toEqual([1, 1, 1]);
        m.app.quit();
      });
    }
  });
});

// The first-time walk (2026-11-28): `briefy stop --force` stopped the daemon, and the window still open started a new one
// three seconds later, saying nothing. A stop you asked for is on record in the home (`core/stop-mark.ts`), and a knock
// that finds no daemon answers it — whenever the window knocks, however it missed the stop itself.
describe('a stop you asked for', () => {
  const STOPPED = 'Briefy was stopped — press 1 to start it again here, or ^C ^C to quit';
  const WAS_STOPPED = 'Briefy was stopped — it starts again only when you say so on its card';
  const starts = (asked: readonly (Wake | undefined)[]): number => asked.filter((o) => o?.start === 'now').length;
  /** A window whose daemon went and whose knocks are answered "stopped on purpose" until `isBack` says one is back. */
  const stoppedOn = (isBack: (o: Wake | undefined) => boolean) => {
    const asked: (Wake | undefined)[] = [];
    const back = mortal();
    const m = mount({ again: (o) => { asked.push(o); return Promise.resolve(isBack(o) ? ok(back.client) : err(STOPPED_ON_PURPOSE)); } });
    m.fake.die();
    return { asked, m };
  };
  type Window = ReturnType<typeof stoppedOn>['m'];
  const shows = (m: Window, text: string): Promise<void> => vi.waitFor(() => { expect(m.frame().join('\n')).toContain(text); }, { timeout: 4_000, interval: 10 });

  it('starts no daemon by itself, says Briefy was stopped and never that it is reconnecting, and starts one on S and Enter', async () => {
    // Back from the knock after the one that started it.
    let started = false;
    const { asked, m } = stoppedOn((o) => { const was = started; started ||= o?.start === 'now'; return was; });
    await shows(m, STOPPED);
    expect([m.frame().join('\n').includes(GONE), starts(asked)]).toEqual([false, 0]);
    m.term.feed('S');
    m.term.feed('\r');
    await shows(m, BACK);
    const screen = m.frame().join('\n');
    expect([starts(asked), screen.includes(STOPPED)]).toEqual([1, false]);
    m.app.quit();
  });

  it('is found again with no key when a daemon comes back some other way', async () => {
    let up = false;
    const { asked, m } = stoppedOn(() => up);
    await shows(m, STOPPED);
    // `briefy` run in another terminal: a knock that starts nothing still finds it.
    up = true;
    await shows(m, BACK);
    expect([starts(asked), m.frame().join('\n').includes(STOPPED)]).toEqual([0, false]);
    m.app.quit();
  });

  const STOPPED_CARD = '@briefy/daemon-stopped';
  /** The same under the reconnect alone, every knock answered `why`: a start asked with S is given two knocks. */
  const knocking = (why: string) => {
    const first = mortal(), holder = holderOf(first.client), s = session(holder);
    const asked: (Wake | undefined)[] = [], said: string[] = [];
    let frames = 0;
    // A card the daemon that went had left up.
    s.dispatch({ type: 'local.restore', questions: [CARD] });
    const r = createReconnect(holder, { session: s, again: (o) => { asked.push(o); return Promise.resolve(err(why)); }, say: (t) => { said.push(t); }, settle: () => { frames += 1; }, everyMs: 5, startsWithin: 2, tells: true });
    first.die();
    const cards = (): readonly string[] => s.state().screen.questions.map((q) => q.questionId);
    return { s, asked, said, cards, frames: () => frames, stop: r.stop };
  };

  it('puts its card in front of one the stopped daemon left, and never says the stop as a failed link', async () => {
    const w = knocking(STOPPED_ON_PURPOSE);
    await until(() => w.cards().length === 2);
    expect([w.cards(), bar(w.s), w.said]).toEqual([[STOPPED_CARD, CARD.questionId], WAS_STOPPED, []]);
    // Drawn when it goes up: one frame for the socket's death, one for the card — the repeat walk (2026-11-28) had
    // the card up and the screen still saying "reconnecting" until a key was pressed. Later knocks draw nothing.
    const drawn = w.frames();
    await until(() => w.asked.length >= 4);
    expect([drawn, w.frames()]).toEqual([2, 2]);
    w.stop();
  });

  it('brings the card back when the start you asked for never answers, so S can be pressed again', async () => {
    const w = knocking(STOPPED_ON_PURPOSE);
    await until(() => w.cards().includes(STOPPED_CARD));
    expect(answeredHere(w.s, { questionId: STOPPED_CARD, answer: 'S' })).toBe(true);
    expect([w.cards(), bar(w.s)]).toEqual([[CARD.questionId], GONE]);
    await until(() => w.cards().includes(STOPPED_CARD));
    // One knock carried the start; the card came back only after the two knocks its start was given.
    const at = w.asked.findIndex((o) => o?.start === 'now');
    expect([starts(w.asked), w.asked.length - at > 2]).toEqual([1, true]);
    answeredHere(w.s, { questionId: STOPPED_CARD, answer: 'S' });
    await until(() => starts(w.asked) === 2);
    w.stop();
  });

  it('says nothing of a stop for a daemon that only died', async () => {
    const w = knocking('ECONNREFUSED');
    await until(() => w.asked.length >= 3);
    expect([w.cards(), bar(w.s), starts(w.asked), w.frames()]).toEqual([[CARD.questionId], GONE, 0, 1]);
    w.stop();
  });
});
