import { describe, expect, it } from 'vitest';
import { basename } from 'node:path';
import { frontList } from '../evals/frame-fixture.js';
import { ok } from '../core/result.js';
import type { Client } from '../ui/client.js';
import { cwdOf, stand, taskStarted } from './loop-fixture.js';
import { createSwitch } from './switch.js';
import { asStamped } from '../core/events.js';
import { textOf } from '../ui/paint/model.js';
import { reduceEditor } from '../ui/editor.js';
import { AGAIN, createTour } from './tour.js';
import { NO_KEYS, routeKey } from '../ui/keymap.js';

/** The tour over a stand session, with the daemon's two answers and the switches it asked for written down. */
const tourOn = () => {
  const { s } = stand();
  const called: string[] = [];
  const moved: string[] = [];
  const said: string[] = [];
  const notes: (string | undefined)[] = [];
  const client = {
    call: (method: string) => {
      called.push(method);
      return Promise.resolve(method === 'tour.start' ? ok({ folder: '/home/.briefy/dry-runs/1/dry-run', taskId: '7' }) : method === 'tour.offer' ? ok({ offer: true, found: ['chat on the CLI you chose'] }) : ok(true));
    },
  };
  const tour = createTour({ client, session: s, switchRepo: (target) => { moved.push(target); return Promise.resolve(); }, say: (t, _undo, o) => { said.push(t); notes.push(o?.note); } });
  return { s, tour, called, moved, said, notes };
};

/** The tour with the welcome card up, as a first run opens. */
const carded = () => {
  const t = tourOn();
  t.s.patch({ welcome: { found: ['x'] } });
  return t;
};

/** A daemon a real move can read: each folder it is asked to attach answers as a repo, and the room's reads as empty. */
const movesOn = (): Client => {
  const dry = '/home/.briefy/dry-runs/1/dry-run';
  const reads: Readonly<Record<string, unknown>> = { 'tour.start': { folder: dry, taskId: '7' }, 'repos.list': [dry, '/demo'].map((repo) => ({ repo, name: basename(repo), attached: false, tasks: 0, counts: {} })), status: { candidate: 'fake:x', prefixHash: '', busy: false, pending: [] }, 'board.list': [], 'transcript.tail': [], 'front.list': null, 'profile.get': 'plan' };
  const answer = (method: string, params: unknown): unknown => (method === 'repo.attach' ? { repo: cwdOf(params), candidate: 'fake:x', adapters: [] } : method in reads ? reads[method] : true);
  return { call: (method, params) => Promise.resolve(ok(answer(method, params))), attach: () => undefined, onEvent: () => () => undefined, close: () => undefined };
};

/** The tour on the real switch, over that daemon. */
const realMoves = () => {
  const { s } = stand();
  const said: string[] = [];
  const client = movesOn();
  const say = (t: string): void => { said.push(t); };
  return { s, said, tour: createTour({ client, session: s, switchRepo: createSwitch({ client, session: s, say, after: () => undefined, adopted: () => undefined }), say }) };
};

describe('the dry run, from the client (task row 54)', () => {
  // The sixth walk, 2026-11-29: after /tour and Esc the project's chat kept "repo: linkbox6" — the way home was an
  // ordinary move, which says where it landed. The other cases stand a stub in for the switch; this one is the real one.
  it('comes home on the real switch and leaves no line of the move in the project’s chat', async () => {
    const { s, said, tour } = realMoves();
    await tour.act('start');
    await tour.act('leave');
    expect(s.state().attached.folder).toBe('/demo');
    expect(said).toEqual(['repo: dry-run', 'now yours — one line, and it runs the same way on a real model']);
  });

  // Walk 2, 2026-11-28: the CLI chosen on the card's picker, its "ready:" line still said "chat: your first line asks
  // which installed CLI answers it". A pick reads the card's lines again, and says a frame is due; no card, no ask.
  it('reads the card’s ready lines again after a choice, and asks nothing once the card is down', async () => {
    const t = carded();
    expect(await t.tour.ready()).toBe(true);
    expect(t.s.state().ui.welcome).toEqual({ found: ['chat on the CLI you chose'] });
    t.s.patch({ welcome: null });
    expect(await t.tour.ready()).toBe(false);
    expect(t.called).toEqual(['tour.offer']);
  });

  it('moves into the dry run on ⏎ and back where it came from on Esc, ending the run', async () => {
    const t = carded();
    await t.tour.act('start');
    expect(t.s.state().ui.welcome).toBe(null);
    expect(t.s.state().ui.tour).toEqual({ back: '/demo' });
    expect(t.moved).toEqual(['/home/.briefy/dry-runs/1/dry-run']);
    await t.tour.act('leave');
    expect(t.moved.at(-1)).toBe('/demo');
    expect(t.called).toEqual(['tour.start', 'tour.end']);
    expect(t.s.state().ui.tour).toBe(null);
    // Its last caption is a hint for the moment, never a line left in the project's chat (the first-time walk, 2026-11-28).
    expect([t.said.at(-1), t.notes.at(-1)]).toEqual(['now yours — one line, and it runs the same way on a real model', 'hint']);
  });

  it('takes /tour from anywhere, and holds a plain line typed during the run with a sentence', async () => {
    const t = tourOn();
    expect(t.tour.takes(AGAIN)).toBe(true);
    await new Promise((r) => setTimeout(r, 0));
    expect(t.called).toEqual(['tour.start']);
    expect(t.tour.takes('add a test')).toBe(true);
    expect(t.said.at(-1)).toContain('this is the dry run');
    // A chip's line goes through: it is how `d` and `m` work in the run.
    expect(t.tour.takes('/merge #7')).toBe(false);
    // `/model` is held too: the run has no model to pick, and "none is signed in here" is not true of the machine.
    t.said.length = 0;
    expect([t.tour.takes('/model'), t.said.length, t.tour.takes('/model add box http://localhost:1')]).toEqual([true, 1, false]);
  });

  it('gives the lines typed during the run back in your project’s composer, under a draft that waits there', async () => {
    const { s, said, tour } = realMoves();
    s.updateEditor((e) => reduceEditor(e, { type: 'set', text: 'half a thought' }));
    await tour.act('start');
    expect([tour.takes('add a test'), tour.takes('/model'), tour.takes('then lint it')]).toEqual([true, true, true]);
    expect(said.at(-1)).toContain('your line waits in the box');
    expect(s.state().editor.text).toBe('');
    await tour.act('leave');
    expect([s.state().attached.folder, s.state().editor.text]).toEqual(['/demo', 'half a thought\nadd a test\nthen lint it']);
    expect(said.at(-1)).toBe('now yours — your line is in the box, Enter sends it');
  });

  // `/tour` typed inside the run must not take the run's own folder as the way home: the new run puts that folder away,
  // and Esc would land in it, with no model and no picker.
  it('keeps the first way home when /tour starts the run again from inside it', async () => {
    const t = tourOn();
    await t.tour.act('start');
    t.s.reattach({ repo: '/home/.briefy/dry-runs/1/dry-run', folder: '/home/.briefy/dry-runs/1/dry-run', candidate: 'none:no-model', pending: [], fronts: null, board: [], profile: 'auto-edits', adapters: ['dry-run'], tail: [] });
    await t.tour.act('start');
    expect(t.s.state().ui.tour).toEqual({ back: '/demo' });
    await t.tour.act('leave');
    expect(t.moved.at(-1)).toBe('/demo');
  });

  // A run's card, answered with `2` twenty minutes into work, closed on the digit; the Enter after it fell on the welcome
  // card the first line had left up behind the room, and started the dry run.
  it('takes no key once a line of yours is in the room or work is on the board, and takes Enter on an untouched first start', () => {
    const at = (seq: number) => ({ seq, at: seq, repo: '/demo' });
    const enter = (t: ReturnType<typeof carded>) => routeKey(t.s.keyContext('', { ...NO_KEYS, return: true }));
    const escape = (t: ReturnType<typeof carded>) => routeKey(t.s.keyContext('', { ...NO_KEYS, escape: true }));
    const untouched = carded();
    expect(enter(untouched)).toContainEqual({ type: 'tour', action: 'start' });
    const spoken = carded();
    spoken.s.event(asStamped({ type: 'turn.started', turnId: 't1', kind: 'chat', input: 'reconcile october', typed: 'here', repo: '/demo' }, at(1)));
    spoken.s.event(asStamped({ type: 'question.asked', questionId: 'q1', text: 'Keep or delete these checkouts?', options: ['keep', 'delete'], repo: '/demo' }, at(2)));
    spoken.s.event(asStamped({ type: 'question.answered', questionId: 'q1', answer: 'delete', by: 'owner', repo: '/demo' }, at(3)));
    const worked = carded();
    for (const event of taskStarted({ taskId: '5', workerId: 'w5', repo: '/demo', brief: 'Add search' })) worked.s.event(event);
    for (const t of [spoken, worked]) {
      expect(t.s.state().ui.welcome).toBe(null);
      expect([...enter(t), ...escape(t)].some((c) => c.type === 'tour')).toBe(false);
    }
  });

  it('turns the card down for good on Esc', async () => {
    const t = carded();
    await t.tour.act('skip');
    expect(t.s.state().ui.welcome).toBe(null);
    expect(t.called).toEqual(['tour.skip']);
  });

  // Walk 6: the card drew `m` and `d` where they would only be typed. The dry run's letters run at once, so the session
  // draws them there; outside it they wait for ↓ and are not drawn.
  it('draws the card’s letters in the dry run, where they run, and not outside it', () => {
    const { s } = tourOn();
    for (const event of taskStarted({ taskId: '5', workerId: 'w5', repo: '/demo', brief: 'Add search' })) s.event(event);
    s.event(asStamped({ type: 'task.done', taskId: '5', workerId: 'w5', summary: 'done', confidence: 1, kept: { facts: 0, decisions: 0 }, branch: 'work', firstDone: true, reviewOf: null }, { seq: 10, at: 10, repo: '/demo' }));
    // The chips' task is the one Briefy's own news names (`offer.ts taskOf`), never a reply's words.
    s.event(asStamped({ type: 'turn.started', turnId: 't1', kind: 'event', input: 'event: task #5 done — done', news: [{ taskId: '5' }], repo: '/demo' }, { seq: 11, at: 11, repo: '/demo' }));
    s.event(asStamped({ type: 'turn.delta', turnId: 't1', text: 'Task #5 is done.', repo: '/demo' }, { seq: 12, at: 12, repo: '/demo' }));
    s.event(asStamped({ type: 'turn.done', turnId: 't1', usage: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 }, ttftMs: 1, totalMs: 1, repo: '/demo' }, { seq: 13, at: 13, repo: '/demo' }));
    const diff = (): string | undefined => s.frame().talk.map(textOf).find((r) => r.includes('Diff'));
    expect(diff()?.trimEnd().endsWith('Diff')).toBe(true);
    s.patch({ tour: { back: '/demo' } });
    expect(diff()).toMatch(/Diff +d$/u);
  });

  it('keeps the way home across the switch into the dry run', () => {
    const t = tourOn();
    t.s.patch({ tour: { back: '/demo' } });
    t.s.reattach({ repo: '/home/.briefy/dry-runs/1/dry-run', folder: '/home/.briefy/dry-runs/1/dry-run', candidate: 'none:no-model', pending: [], fronts: null, board: [], profile: 'auto-edits', adapters: ['dry-run'], tail: [] });
    expect(t.s.state().ui.tour).toEqual({ back: '/demo' });
  });

  it('opens no model picker over the run, which has no model to pick', () => {
    const t = tourOn(), fronts = frontList({ worker: 'v:small', by: 'follows the model you chose', chosen: false });
    const to = (folder: string): boolean => { t.s.reattach({ repo: folder, folder, candidate: 'none:no-model', pending: [], fronts, board: [], profile: 'auto-edits', adapters: [], tail: [] }); return t.s.state().ui.picking; };
    t.s.patch({ tour: { back: '/demo' } });
    expect(to('/dry-run')).toBe(false);
    t.s.patch({ tour: null });
    expect(to('/new')).toBe(true);
  });

  it('leaves every line alone outside the run', () => {
    const t = tourOn();
    expect(t.tour.takes('add a test')).toBe(false);
  });
});
