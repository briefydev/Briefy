// Who may reach which host (rooms task row 6; the owner's call: ask on a card). The list goes through without a card;
// any other host is one card per worker, however many connections wait on it; "always for this repo" is a grant every
// later worker of the repo reads; a no holds for that worker and is never asked twice.
import { describe, expect, it, vi } from 'vitest';
import { installsOf } from '../workers/scratch.js';
import { createBus, type Stamped } from '../core/events.js';
import { createCurator } from '../memory/curator.js';
import { seedStore } from '../memory/fixture.js';
import { openStore } from '../memory/store.js';
import { err } from '../core/result.js';
import { ANY_SITE_GRANT, grantState } from '../memory/grants.js';
import { createTaint } from '../tools/taint.js';
import type { CheckReach } from '../workers/check-door.js';
import type { EgressAsk, EgressPolicy } from '../workers/egress.js';
import { namesBeingAsked, SETTING } from '../workers/kept-out-fixture.js';
import { closedLine, createAsker } from './ask.js';
import { fakeDone } from './completion-fixture.js';
import { ALWAYS, ANY, egressOn, egressPolicy, ONCE } from './egress-policy.js';
import { filedTask } from './fixture.js';
import { goalTasksMerged } from './goal-tasks.js';
import { announce, pausedOutcome } from './legs.js';
import { permissionGate, thereFor } from './permissions.js';
import { requestTaskStop } from './task-stop.js';
import { siteCards } from '../tools/site-cards.js';
import { toolCtx } from '../tools/fixture.js';

const REPO = '/repo';

/** The proxy's engine is not under test: the daemon's half is, as the pool tells it a worker is let go. */
const link = vi.hoisted(() => ({ release: vi.fn<(workerId: string) => void>(), checks: vi.fn<(work: string) => CheckReach>() }));
/** The policy a repo's checks are handed, kept for the test to ask as a run's door does. */
vi.mock('../workers/check-door.js', async (real) => ({ ...(await real<object>()), checksReachBy: (_repo: string, policy: (work: string) => CheckReach) => { link.checks.mockImplementation(policy); return () => undefined; } }));
vi.mock('../workers/egress-link.js', async (real) => ({ ...(await real<object>()), egressThrough: (allows: EgressPolicy) => ({ allows, port: () => 0, env: () => ({}), release: link.release }) }));

/** A store of its own, and an asker that answers every card `answer` at once — or, with none, whose cards wait for the
 *  test's answers, in the order they were raised. */
const heldCards = (answer?: string) => {
  const opened = openStore(':memory:');
  if (!opened.ok) throw new Error('no store');
  const cards: string[] = [];
  const answers: ((said: string) => void)[] = [];
  const withdrawn: string[] = [];
  /** The cards up, oldest first, as a client draws them: the head is the one shown. */
  const up: string[] = [];
  const asker = { pending: () => up.map((questionId) => ({ questionId, text: '', options: [] })), withdraw: (key: string) => { withdrawn.push(key); return 1; }, ask: (text: string, _options: readonly string[], extra?: { readonly id?: string }) => { cards.push(text); up.push(extra?.id ?? text); return answer === undefined ? new Promise<string>((resolve) => { answers.push(resolve); }) : Promise.resolve(answer); } };
  const bus = createBus();
  const said: Extract<Stamped, { type: 'task.alert' }>[] = [];
  bus.subscribe((e) => { if (e.type === 'task.alert') said.push(e); });
  const decided: Extract<Stamped, { type: 'supervisor.decided' }>[] = [];
  bus.subscribe((e) => { if (e.type === 'supervisor.decided') decided.push(e); });
  return { store: opened.value, bus, said, cards, answers, withdrawn, decided, up, allowed: egressPolicy({ store: opened.value, asker, bus, repo: REPO }) };
};

describe('the egress policy', () => {
  it('lets a listed host through without a card', async () => {
    const p = heldCards('no');
    expect(await p.allowed({ host: 'api.github.com', workerId: 'w-1' })).toBe(true);
    expect(p.cards).toEqual([]);
    expect(await p.allowed({ host: 'api.github.com', workerId: 'w-1', port: 80 })).toBe(true);
    expect(await p.allowed({ host: 'api.github.com', workerId: 'w-1', port: 8080 })).toBe(false);
    expect(p.cards).toEqual(['a worker wants to reach github.com (api.github.com:8080)']);
  });

  // S1 (Rule of Two): a worker that read untrusted input can send out through a listed host or a grant as well as a new
  // one. Neither raises a card, but each is a task alert, once per worker, site and port: a grant's drawn, the list's traced.
  it('records a listed host and a granted one on the task the first time its worker reaches each, and never a card', async () => {
    const p = heldCards('no');
    const task = p.store.addTask('install the deps', 'implement');
    if (!task.ok) throw task.error;
    p.store.updateTask(task.value, { state: 'running', workerId: 'w-1' });
    for (const host of ['registry.npmjs.org', 'registry.npmjs.org', 'www.npmjs.org']) expect(await p.allowed({ host, workerId: 'w-1' })).toBe(true);
    expect(await p.allowed({ host: 'api.github.com', workerId: 'w-1', port: 80 })).toBe(true);
    const now = Date.now();
    const grant = p.store.grant({ repo: REPO, tool: 'egress', target: 'example.com:443', createdAt: now, expiresAt: now + 60_000, source: 'egress:w-0' });
    if (!grant.ok) throw grant.error;
    expect(await p.allowed({ host: 'cdn.example.com', workerId: 'w-1' })).toBe(true);
    expect(await p.allowed({ host: 'example.com', workerId: 'w-1' })).toBe(true);
    expect(p.cards).toEqual([]);
    expect(p.said.map((e) => [e.taskId, e.kind, e.detail, e.why])).toEqual([
      [task.value, 'reached', "reached npmjs.org:443 without asking — on Briefy's list of hosts", 'registry.npmjs.org:443'],
      [task.value, 'reached', "reached github.com:80 without asking — on Briefy's list of hosts", 'api.github.com:80'],
      [task.value, 'granted', 'reached example.com:443 without asking — an "always for this repo" you gave covers it', 'cdn.example.com:443'],
    ]);
    // Another worker's first reach is its own line; a refused host is a card, never this line.
    expect(await p.allowed({ host: 'registry.npmjs.org', workerId: 'w-2' })).toBe(true);
    expect(await p.allowed({ host: 'refused.example.net', workerId: 'w-2' })).toBe(false);
    expect(p.said.map((e) => e.detail).slice(3)).toEqual(["reached npmjs.org:443 without asking — on Briefy's list of hosts"]);
    // The task's own next worker reaches the same host: its row said so already (2026-12-08).
    p.store.updateTask(task.value, { workerId: 'w-3' });
    expect(await p.allowed({ host: 'registry.npmjs.org', workerId: 'w-3' })).toBe(true);
    expect(p.said).toHaveLength(4);
  });

  // A record that cannot be written is never an answer: the host keeps the one it had, the reach is kept for when writes
  // land again, and the store is not tried at every connection meanwhile — a locked one holds the loop for seconds.
  it('answers the same while a record cannot be written, and keeps each reach once when writes land again', async () => {
    vi.useFakeTimers({ toFake: ['Date'] });
    try {
      const p = heldCards('no');
      const now = Date.now();
      const grant = p.store.grant({ repo: REPO, tool: 'egress', target: 'example.com:443', createdAt: now, expiresAt: now + 3_600_000, source: 'egress:w-0' });
      if (!grant.ok) throw grant.error;
      const emit = vi.spyOn(p.bus, 'emit').mockImplementation(() => { throw new Error('database is locked'); });
      expect(await p.allowed({ host: 'registry.npmjs.org', workerId: '' })).toBe(true);
      expect(await p.allowed({ host: 'registry.npmjs.org', workerId: '' })).toBe(true);
      expect(await p.allowed({ host: 'example.com', workerId: 'w-1' })).toBe(true);
      expect(await p.allowed({ host: 'refused.example.net', workerId: 'w-1' })).toBe(false);
      expect(await p.allowed({ host: 'refused.example.net', workerId: '' })).toBe(false);
      expect(emit).toHaveBeenCalledTimes(1);
      // A closed store takes nothing and says so by null.
      vi.setSystemTime(now + 60_000);
      emit.mockReset().mockReturnValue(null);
      expect(await p.allowed({ host: 'registry.npmjs.org', workerId: '' })).toBe(true);
      expect(emit).toHaveBeenCalledTimes(1);
      vi.setSystemTime(now + 120_000);
      emit.mockRestore();
      const again = { host: 'registry.npmjs.org', workerId: '' };
      expect(await Promise.all([p.allowed(again), p.allowed(again)])).toEqual([true, true]);
      expect(p.said.map((e) => [e.kind, e.why])).toEqual([['reached', 'registry.npmjs.org:443'], ['granted', 'example.com:443']]);
    } finally {
      vi.useRealTimers();
    }
  });

  it('asks once for a worker and a host, however many connections wait', async () => {
    const p = heldCards(ONCE);
    const both = await Promise.all([p.allowed({ host: 'example.com', workerId: 'w-1' }), p.allowed({ host: 'example.com', workerId: 'w-1' }), p.allowed({ host: 'example.com', workerId: 'w-1', port: 8080 })]);
    expect(both).toEqual([true, true, true]);
    expect(await p.allowed({ host: 'example.com', workerId: 'w-1' })).toBe(true);
    expect(await p.allowed({ host: 'example.com', workerId: 'w-1', port: 8080 })).toBe(true);
    expect(await p.allowed({ host: 'cdn.example.com', workerId: 'w-1', port: 8080 })).toBe(true);
    expect(await p.allowed({ host: 'example.com', workerId: 'w-1', port: 8081 })).toBe(true);
    expect(p.cards).toEqual(['a worker wants to reach example.com', 'a worker wants to reach example.com:8080', 'a worker wants to reach example.com:8081']);
  });

  it('gives a raw connection to a port a card of its own, by site and port', async () => {
    const p = heldCards(ALWAYS), at = { host: 'db.example.com', workerId: 'w-1', port: 8080 } as const;
    expect(await p.allowed(at)).toBe(true);
    expect(await p.allowed({ ...at, tunnel: true })).toBe(true);
    expect(await p.allowed({ ...at, port: 5432, tunnel: true })).toBe(true);
    expect(p.cards).toEqual(['8080', '8080/tcp', '5432/tcp'].map((port) => `a worker wants to reach example.com (db.example.com:${port})`));
    const later = egressPolicy({ store: p.store, asker: { withdraw: () => 0, ask: vi.fn(() => Promise.resolve('no')) }, bus: p.bus, repo: REPO }), on = { host: 'example.com', workerId: 'w-2' };
    expect([await later({ ...on, port: 5432, tunnel: true }), await later({ ...on, port: 5432 }), await later({ ...on, port: 5433, tunnel: true })]).toEqual([true, false, false]);
  });

  it('keeps an “always” for a port’s web pages, or one that names no port, from a raw connection to it', async () => {
    const p = heldCards('no'), now = Date.now();
    for (const target of ['example.com:8080', 'example.com']) {
      const given = p.store.grant({ repo: REPO, tool: 'egress', target, createdAt: now, expiresAt: now + 60_000, source: 'egress:w-old' });
      if (!given.ok) throw given.error;
    }
    const on = { host: 'example.com', workerId: 'w-1' };
    expect([await p.allowed({ ...on, port: 8080 }), await p.allowed({ ...on, port: 8080, tunnel: true }), await p.allowed({ ...on, port: 80, tunnel: true })]).toEqual([true, false, false]);
  });

  it('refuses a raw connection to a git host or a registry packages are published to, with no card', async () => {
    const p = heldCards(ONCE);
    for (const host of ['github.com', 'registry.npmjs.org']) expect(await p.allowed({ host, workerId: 'w-1', port: 22, tunnel: true })).toBe(false);
    expect(p.cards).toEqual([]);
  });

  it('holds a no for that worker, never asking twice', async () => {
    const p = heldCards('no');
    expect(await p.allowed({ host: 'example.com', workerId: 'w-1' })).toBe(false);
    expect(await p.allowed({ host: 'example.com', workerId: 'w-1' })).toBe(false);
    expect(p.cards).toHaveLength(1);
  });

  it('keeps "always for this repo" for every later worker', async () => {
    const p = heldCards(ALWAYS);
    expect(await p.allowed({ host: 'example.com', workerId: 'w-1', port: 8080 })).toBe(true);
    const later = egressPolicy({ store: p.store, asker: { withdraw: () => 0, ask: vi.fn(() => Promise.resolve('no')) }, bus: p.bus, repo: REPO });
    expect(await later({ host: 'cdn.example.com', workerId: 'w-2', port: 8080 })).toBe(true);
    expect(await later({ host: 'example.com', workerId: 'w-1' })).toBe(false);
    expect(await later({ host: 'example.com', workerId: 'w-2', port: 80 })).toBe(false);
    expect(await later({ host: 'example.com', workerId: 'w-2', port: 8081 })).toBe(false);
    expect(await p.allowed({ host: 'example.com', workerId: 'w-1' })).toBe(true);
    expect(await p.allowed({ host: 'example.com', workerId: 'w-2' })).toBe(true);
    expect(p.cards).toEqual(['a worker wants to reach example.com:8080', 'a worker wants to reach example.com']);
    const now = Date.now();
    const legacy = p.store.grant({ repo: REPO, tool: 'egress', target: 'legacy.example', createdAt: now, expiresAt: now + 60_000, source: 'egress:w-old' });
    if (!legacy.ok) throw legacy.error;
    expect(await later({ host: 'legacy.example', workerId: 'w-3' })).toBe(true);
    expect(await later({ host: 'legacy.example', workerId: 'w-3', port: 80 })).toBe(true);
    expect(await later({ host: 'legacy.example', workerId: 'w-3', port: 8080 })).toBe(false);
  });

  it('asks about a site once for all its hosts: a CDN is one card, not one each (2026-09-30)', async () => {
    const p = heldCards(ONCE);
    expect(await p.allowed({ host: 'eu1.cdn.example.com', workerId: 'w-1' })).toBe(true);
    expect(await p.allowed({ host: 'us2.cdn.example.com', workerId: 'w-1' })).toBe(true);
    expect(p.cards).toEqual(['a worker wants to reach example.com (eu1.cdn.example.com)']);
  });

  // Front-door E4: a task's worker replaced while its card was up asked again under the new name — #2085 had four cards up
  // for one site at once (2026-10-27). One open card per task and site; the next worker joins it.
  it('joins a card still up for the same task and site when its worker is replaced, and asks a new one after', async () => {
    const { store, cards, answers, allowed } = heldCards();
    const task = store.addTask('research merge queues', 'implement');
    if (!task.ok) throw task.error;
    store.updateTask(task.value, { state: 'running', workerId: 'w-1' });
    const first = allowed({ host: 'devin.ai', workerId: 'w-1' });
    store.updateTask(task.value, { workerId: 'w-2' });
    const second = allowed({ host: 'devin.ai', workerId: 'w-2' });
    expect(cards).toEqual([`#${task.value} wants to reach devin.ai`]);
    answers[0]?.(ONCE);
    expect(await Promise.all([first, second])).toEqual([true, true]);
    // Once is that worker's: a third worker of the task, with no card up, is asked.
    store.updateTask(task.value, { workerId: 'w-3' });
    const third = allowed({ host: 'devin.ai', workerId: 'w-3' });
    answers[1]?.(ONCE);
    expect(await third).toBe(true);
    expect(cards).toHaveLength(2);
  });

  // Front-door E4: two tasks wanting one site raised two cards at once, one decision asked twice. One card is up per site;
  // "always for this repo" answers every task waiting on it, and "once" or "no" stay the worker's, the next task asked after.
  it('raises one card for a site two tasks want: always answers both, once or no only its own', async () => {
    const { store, cards, answers, allowed } = heldCards();
    const [a, , c] = ['read the docs', 'read the docs too', 'and once more'].map((brief, i) => {
      const id = store.addTask(brief, 'implement');
      if (!id.ok) throw id.error;
      store.updateTask(id.value, { state: 'running', workerId: `w-${String(i + 1)}` });
      return id.value;
    });
    const both = [allowed({ host: 'docs.rs', workerId: 'w-1' }), allowed({ host: 'static.docs.rs', workerId: 'w-2' })];
    expect(cards).toEqual([`#${a ?? ''} wants to reach docs.rs`]);
    answers[0]?.(ALWAYS);
    expect(await Promise.all(both)).toEqual([true, true]);
    expect(cards).toHaveLength(1);
    const no = allowed({ host: 'notes.example.org', workerId: 'w-1' });
    const next = allowed({ host: 'notes.example.org', workerId: 'w-3' });
    answers[1]?.('no');
    expect(await no).toBe(false);
    await vi.waitFor(() => { expect(cards).toEqual([`#${a ?? ''} wants to reach docs.rs`, `#${a ?? ''} wants to reach example.org (notes.example.org)`, `#${c ?? ''} wants to reach example.org (notes.example.org)`]); });
    answers[2]?.(ONCE);
    expect(await next).toBe(true);
  });

  it('asks another worker again after a once', async () => {
    const p = heldCards(ONCE);
    await p.allowed({ host: 'example.com', workerId: 'w-1' });
    await p.allowed({ host: 'example.com', workerId: 'w-2' });
    expect(p.cards).toHaveLength(2);
  });
});

/** The policy as the daemon wires it, on the real asker and a store of its own. */
const proxied = (store = seedStore([]), repo = REPO) => {
  // Each event is in the store before anyone hears it, as the daemon's are.
  const bus = createBus((e) => store.nextSeq(e));
  const asker = createAsker(bus);
  const raised: string[] = [];
  bus.subscribe((e) => { if (e.type === 'question.asked') raised.push(e.text); });
  const taint = createTaint({ store, there: thereFor(store) });
  // The gate is what learns of a secret read, as the daemon wires the two.
  permissionGate({ store, bus, asker, repo, profile: () => 'auto-edits', taint });
  const { allows, release, starts, close } = egressOn({ store, asker, bus, repo, taint });
  if (allows === undefined || release === undefined || starts === undefined || close === undefined) throw new Error('the proxy has no policy');
  const move = (id: string, patch: Parameters<typeof store.updateTask>[1]): void => {
    const saved = store.updateTask(id, patch);
    if (!saved.ok) throw saved.error;
  };
  return {
    store, bus, asker, raised, release, starts, move, taint, close,
    reach: (workerId: string, host = 'docs.example.com', port: Pick<EgressAsk, 'port' | 'tunnel'> = {}) => allows({ host, workerId, ...port }),
    running: (workerId: string): string => filedTask({ store }, `read the docs on ${workerId}`, { state: 'running', workerId }),
    /** The runner's own word on a run's end: a failure, or a pause. */
    ends: (id: string, why: string): void => { announce({ store, bus, curator: createCurator(store, bus, REPO), repo: REPO }, id, err(why), ''); },
    stop: (id: string): void => {
      const row = store.task(id);
      if (!row.ok || row.value === null) throw new Error(`no task #${id}`);
      const saved = requestTaskStop({ store, bus }, row.value, 'stopped from the board');
      if (!saved.ok) throw saved.error;
    },
    /** The one card up: its name. */
    card: (): string => asker.pending()[0]?.questionId ?? '',
    up: () => asker.pending().map((q) => q.text),
    /** What the connections get once the one card up is answered. */
    answered: (word: string, ...asks: readonly Promise<boolean | null>[]): Promise<readonly (boolean | null)[]> => {
      if (!asker.answer(asker.pending()[0]?.questionId ?? '', word, 'owner')) throw new Error('no card is up');
      return Promise.all(asks);
    },
    /** The answers kept for a task's life, newest first, as `/memory` lists them. */
    kept: () => { const read = store.grants(repo); return read.ok ? read.value.filter((g) => g.tool === ANY_SITE_GRANT).map((g) => `${g.target} ${grantState(g, Date.now())}`) : []; },
    grants: () => { const read = store.grants(REPO); return read.ok ? read.value.map((g) => g.target) : read.error; },
  };
};
type Proxied = ReturnType<typeof proxied>;
/** What the daemon after this one has: the store, and nothing this one held in memory. */
const restarted = (p: Proxied, repo = REPO): Proxied => { p.close(); return proxied(p.store, repo); };
/** One task running, and the card its worker's reach raised. */
const asked = () => {
  const p = proxied();
  const id = p.running('w-1');
  return { p, id, reached: p.reach('w-1') };
};
/** Two, the second waiting behind the first's card. */
const queued = () => {
  const a = asked();
  return { ...a, next: a.p.running('w-2'), waited: a.p.reach('w-2') };
};
const asksFor = (id: string): string => `#${id} wants to reach example.com (docs.example.com)`;
const OVER = 'nothing waits on its answer any more';

const ENDS: readonly (readonly [string, (p: Proxied, id: string) => void, string])[] = [
  ['finishes', (p, id) => { const done = fakeDone(p.store, id, {}, p.bus); if (!done.ok) throw done.error; }, OVER],
  ['fails', (p, id) => { p.ends(id, 'its checks are red'); }, OVER],
  ['is stopped by you', (p, id) => { p.stop(id); }, 'its task was stopped'],
  ['is stopped by a watch', (p, id) => { p.bus.emit({ type: 'task.alert', taskId: id, kind: 'kill', detail: 'over its cap' }); }, 'its task was stopped'],
  ['is dismissed', (p, id) => { p.move(id, { state: 'dropped', dismissedAt: Date.now() }); p.bus.emit({ type: 'task.dismissed', taskId: id }); }, OVER],
  ['is merged on GitHub', (p, id) => { p.move(id, { state: 'merged' }); p.bus.emit({ type: 'task.merged', taskId: id, branch: 'b', files: [], auto: false }); }, OVER],
  ['has its worker let go with its end never said', (p, id) => { p.move(id, { state: 'failed' }); p.release('w-1'); }, OVER],
];

// Recheck of 2026-11-25: 21 of these cards stood after their task had ended, for up to a day, and ten were then answered
// "always for this repo": a week's grant no running task asked for.
describe('a host card whose task ends', () => {
  it.each(ENDS)('comes down when it %s: what waited is refused, and a late answer gives nothing', async (_, end, why) => {
    const { p, id, reached } = asked();
    const card = p.card();
    expect(p.up()).toEqual([asksFor(id)]);
    end(p, id);
    expect(p.up()).toEqual([]);
    expect(p.asker.answer(card, ALWAYS, 'owner')).toBe(false);
    expect(await reached).toBe(false);
    expect(closedLine(p.asker.closed(card))).toBe(`#${id}'s card is closed — ${why}`);
    expect(p.grants()).toEqual([]);
  });

  it.each([ALWAYS, ONCE])('lets nothing through on “%s” said as it ends', async (word) => {
    const { p, id, reached } = asked();
    const said = p.answered(word, reached);
    p.ends(id, 'its checks are red');
    expect(await said).toEqual([false]);
    expect(p.grants()).toEqual([]);
  });

  it.each([
    ['ends', (p: Proxied, id: string) => { p.ends(id, 'its checks are red'); }],
    ['lets its worker go', (p: Proxied, id: string) => { p.move(id, { state: 'failed' }); p.release('w-1'); }],
  ] as const)('refuses what waited though the card’s closing cannot be written, as the task %s', async (_, end) => {
    const { p, id, reached } = asked();
    const emit = p.bus.emit.bind(p.bus);
    const full = vi.spyOn(p.bus, 'emit').mockImplementation((e) => {
      if (e.type === 'question.answered') throw new Error('database or disk is full');
      return emit(e);
    });
    end(p, id);
    expect(await reached).toBe(false);
    expect(p.grants()).toEqual([]);
    full.mockRestore();
    const next = p.running('w-2');
    const again = p.reach('w-2');
    expect(p.raised.at(-1)).toBe(asksFor(next));
    expect(await p.answered(ONCE, again)).toEqual([true]);
  });

  it('raises no new card once its task is stopped, and keeps no “no” for the worker', async () => {
    const p = proxied();
    const id = p.running('w-1');
    p.stop(id);
    expect(await p.reach('w-1')).toBe(false);
    expect(p.raised).toEqual([]);
    p.move(id, { stopReason: '', stopRevision: 2 });
    const again = p.reach('w-1');
    expect(p.up()).toEqual([asksFor(id)]);
    expect(await p.answered(ONCE, again)).toEqual([true]);
  });

  it('leaves the card of a task still running, whichever other task ends', async () => {
    const { p, id, reached } = asked();
    p.ends(p.running('w-2'), 'its checks are red');
    p.release('w-2');
    expect(p.up()).toEqual([asksFor(id)]);
    expect(await p.answered(ONCE, reached)).toEqual([true]);
  });

  it.each(ENDS)('hands the site to the next task, on a card of its own, when the first %s', async (_, end) => {
    const { p, id, next, reached, waited } = queued();
    end(p, id);
    await vi.waitFor(() => { expect(p.up()).toEqual([asksFor(next)]); });
    expect(p.grants()).toEqual([]);
    expect(await p.answered(ALWAYS, reached, waited)).toEqual([false, true]);
    expect(p.grants()).toEqual(['example.com:443']);
  });

  it.each(['no', ALWAYS])('refuses a task that ended while it waited behind another card, with no card of its own (%s)', async (word) => {
    const { p, id, next, reached, waited } = queued();
    p.ends(next, 'its checks are red');
    expect(await p.answered(word, reached, waited)).toEqual([word === ALWAYS, false]);
    expect(p.raised).toEqual([asksFor(id)]);
  });
});

describe('a host card that stays up', () => {
  it.each<readonly [string, (p: Proxied, id: string) => void]>([
    ['handed over', () => undefined],
    ['paused', (p, id) => { p.ends(id, pausedOutcome('by you')); }],
    ['queued again', (p, id) => { p.move(id, { state: 'queued' }); }],
  ])('is kept for a task that is %s: its next worker joins it', async (_, hold) => {
    const { p, id, reached } = asked();
    hold(p, id);
    p.release('w-1');
    expect(link.release).toHaveBeenLastCalledWith('w-1');
    expect(p.up()).toEqual([asksFor(id)]);
    p.store.updateTask(id, { state: 'queued' });
    p.move(id, { state: 'running', workerId: 'w-2' });
    expect(await p.answered(ALWAYS, reached, p.reach('w-2'))).toEqual([true, true]);
    expect(p.raised).toEqual([asksFor(id)]);
    expect(p.grants()).toEqual(['example.com:443']);
  });

  // A card its task's run waited on would hold a pause and a tell behind it for as long as nobody answers.
  it('is none that holds a pause, and a room at work again leaves it up', async () => {
    const { p, id, reached } = asked();
    expect(p.asker.waitedOn(id)).toEqual([]);
    expect(p.asker.withdraw(id)).toBe(0);
    expect(await p.answered(ONCE, reached)).toEqual([true]);
  });

  it('is unchanged with no task to end', async () => {
    const p = proxied();
    const reached = p.reach('w-9');
    p.ends(p.running('w-1'), 'its checks are red');
    p.release('w-9');
    expect(p.up()).toEqual(['a worker wants to reach example.com (docs.example.com)']);
    expect(await p.answered(ALWAYS, reached)).toEqual([true]);
  });
});

describe('a host card closed with no answer', () => {
  it('is refused and keeps no “no”: the next try asks again, and a person’s no is held', async () => {
    const { p, reached } = asked();
    const joined = p.reach('w-1');
    expect(p.asker.denyAll()).toBe(1);
    expect(await Promise.all([reached, joined])).toEqual([false, false]);
    const again = p.reach('w-1');
    expect(await p.answered('no', again)).toEqual([false]);
    expect(await p.reach('w-1')).toBe(false);
    expect(p.raised).toHaveLength(2);
  });

  it('that could not be raised is no “no” kept for who waited on it', async () => {
    const p = heldCards();
    const ask = vi.fn<() => Promise<string>>().mockRejectedValueOnce(new Error('database is locked')).mockResolvedValue(ONCE);
    const allowed = egressPolicy({ store: p.store, asker: { withdraw: () => 0, ask }, bus: p.bus, repo: REPO });
    const both = await Promise.allSettled([allowed({ host: 'example.com', workerId: 'w-1' }), allowed({ host: 'example.com', workerId: 'w-1' })]);
    expect(both.map((b) => b.status === 'fulfilled' && b.value)).toEqual([false, false]);
    expect(await allowed({ host: 'example.com', workerId: 'w-1' })).toBe(true);
  });
});

/** A task running on `workerId` in the policy's store: its id. */
const running = (p: ReturnType<typeof heldCards>, workerId: string): string => {
  const task = p.store.addTask('cut the reel', 'implement');
  if (!task.ok) throw task.error;
  p.store.updateTask(task.value, { state: 'running', workerId });
  return task.value;
};

type Held = ReturnType<typeof heldCards>;
/** `work` on cards answered `answer` under fake timers. */
const onTimers = async (work: (p: Held) => Promise<void>, answer?: string): Promise<void> => {
  vi.useFakeTimers();
  try {
    await work(heldCards(answer));
  } finally {
    vi.useRealTimers();
  }
};
/** `taskId` resumed: the next call from `workerId` raises a second card. */
const askedOnResume = async (p: Held, taskId: string, workerId: string): Promise<void> => {
  p.bus.emit({ type: 'task.resumed', taskId });
  void p.allowed({ host: 'fonts.bunny.net', workerId });
  await vi.advanceTimersByTimeAsync(0);
  expect(p.cards).toHaveLength(2);
};

// The owner's cards step, 2026-11-30: a new site's card waits 3 minutes while it is shown; past them the worker goes on
// without the site, nothing pauses, and the task's next resume asks again.
describe('a site card nobody answers', () => {
  it('counts only while shown, lapses after 3 minutes as not answered, holds for that worker, and asks again on resume', () => onTimers(async (p) => {
    const taskId = running(p, 'w-1');
    // Another card heads the queue: this one's wait counts for nothing.
    p.up.push('someone else');
    const waiting = p.allowed({ host: 'fonts.bunny.net', workerId: 'w-1' });
    await vi.advanceTimersByTimeAsync(5 * 60_000);
    expect(p.withdrawn).toEqual([]);
    p.up.shift();
    await vi.advanceTimersByTimeAsync(3 * 60_000);
    expect(await waiting).toBeNull();
    expect(p.withdrawn).toHaveLength(1);
    expect(p.said.filter((e) => e.kind === 'skipped').map((e) => e.detail)).toEqual([`went on without bunny.net: nobody answered its card — its next command that wants it asks again`]);
    // The same command goes on without it, and no new card goes up.
    expect(await p.allowed({ host: 'fonts.bunny.net', workerId: 'w-1' })).toBeNull();
    expect(p.cards).toHaveLength(1);
    await askedOnResume(p, taskId, 'w-1');
  }));

  it('asks again for a later command of the worker that wants the site', () => onTimers(async (p) => {
    const taskId = running(p, 'w-1');
    void p.allowed({ host: 'fonts.bunny.net', workerId: 'w-1' });
    await vi.advanceTimersByTimeAsync(3 * 60_000 + 5_000);
    p.bus.emit({ type: 'worker.tool', taskId, workerId: 'w-1', name: 'Bash', input: { command: 'npm run build' }, parent: null, id: 'c2' });
    const again = p.allowed({ host: 'fonts.bunny.net', workerId: 'w-1' });
    await vi.advanceTimersByTimeAsync(0);
    expect(p.cards).toHaveLength(2);
    p.answers[1]?.(ONCE);
    expect(await again).toBe(true);
  }));

  it('counts behind a card no clock takes down, once that has outlived every clock, and lapses', () => onTimers(async () => {
    const p = proxied(), id = p.running('w-1'), got: (boolean | null)[] = [];
    void p.asker.ask('w-9: rm -rf dist', ['yes', 'no'], { stands: true });
    void p.reach('w-1').then((said) => { got.push(said); });
    await vi.advanceTimersByTimeAsync(10 * 60_000);
    expect([got, p.up()]).toEqual([[], ['w-9: rm -rf dist', asksFor(id)]]);
    await vi.advanceTimersByTimeAsync(3 * 60_000 + 10_000);
    expect([got, p.up()]).toEqual([[null], ['w-9: rm -rf dist']]);
  }));

  it('counts none behind another site’s card, however long that one has been up', () => onTimers(async () => {
    const p = proxied(), said: string[] = [];
    const wait = (minutes: number): Promise<unknown> => vi.advanceTimersByTimeAsync(minutes * 60_000);
    ['w-1', 'w-2'].forEach((workerId) => p.running(workerId));
    void p.asker.ask('first', ['yes'], { id: 'first' });
    await wait(5);
    void p.asker.ask('second', ['yes'], { id: 'second' });
    void p.reach('w-1', 'a.example').then(() => { said.push('a'); });
    void p.reach('w-2', 'b.example').then(() => { said.push('b'); });
    await wait(4);
    p.asker.answer('first', 'yes');
    await wait(5);
    p.asker.answer('second', 'yes');
    // The first site's card heads the queue from here, and is over ten minutes old before its own three are out.
    await wait(4.5);
    expect(said).toEqual(['a']);
    await wait(2.5);
    expect(said).toEqual(['a', 'b']);
  }));

  it('is let through by an answer before the limit, and says no skip', () => onTimers(async (p) => {
    running(p, 'w-1');
    expect(await p.allowed({ host: 'fonts.bunny.net', workerId: 'w-1' })).toBe(true);
    await vi.advanceTimersByTimeAsync(5 * 60_000);
    expect(p.said.filter((e) => e.kind === 'skipped')).toEqual([]);
  }, ONCE));
});

// The review of #543: a lapse holds for the task and not for the worker that raised it. The owner, 2026-12-16: no dial
// lets a new site through, so moving to full-auto leaves the card up.
describe('a site card across workers and dials', () => {
  it('stays up when the dial moves to full-auto, and the site is refused until it is answered', async () => {
    const p = heldCards();
    running(p, 'w-1');
    const waiting = p.allowed({ host: 'fonts.bunny.net', workerId: 'w-1' });
    await vi.waitFor(() => { expect(p.cards).toHaveLength(1); });
    p.bus.emit({ type: 'profile.changed', profile: 'full-auto' });
    p.bus.emit({ type: 'shadow.changed', state: 'live', line: '', mayConfirm: false });
    expect([p.withdrawn, p.said, p.decided]).toEqual([[], [], []]);
    p.answers[0]?.('no');
    expect(await waiting).toBe(false);
  });

  it('spends one wait for every task behind the card, and says the skip on each', () => onTimers(async (p) => {
    const ids = [running(p, 'w-1'), running(p, 'w-2')];
    const both = ['w-1', 'w-2'].map((workerId) => p.allowed({ host: 'fonts.bunny.net', workerId }));
    await vi.advanceTimersByTimeAsync(3 * 60_000 + 5_000);
    expect(await Promise.all(both)).toEqual([null, null]);
    expect([p.cards.length, p.withdrawn.length, p.said.filter((e) => e.kind === 'skipped').map((e) => e.taskId)]).toEqual([1, 1, ids]);
  }));

  it('holds a lapse for every worker of the task until its next command or its resume', () => onTimers(async (p) => {
    const taskId = running(p, 'w-1');
    const first = p.allowed({ host: 'fonts.bunny.net', workerId: 'w-1' });
    await vi.advanceTimersByTimeAsync(3 * 60_000 + 5_000);
    expect(await first).toBeNull();
    // A rotation: the task runs on another worker now.
    p.store.updateTask(taskId, { state: 'running', workerId: 'w-2' });
    expect(await p.allowed({ host: 'fonts.bunny.net', workerId: 'w-2' })).toBeNull();
    expect(p.cards).toHaveLength(1);
    await askedOnResume(p, taskId, 'w-2');
  }));
});

describe('a chat’s card up when a worker’s is answered', () => {
  /** The chat of a repo reaching a site, its card on the asker every repo's cards are listed on. */
  const chatOf = (p: Proxied, repo = REPO) => siteCards(() => ({ ...toolCtx(repo, { store: p.store, bus: p.bus, curator: createCurator(p.store, p.bus, repo) }), ask: p.asker.ask }), () => []).reach;
  const sites = (p: Proxied): readonly string[] => p.asker.pending().map((q) => `${q.sites?.repo ?? 'a worker'} ${(q.sites?.at ?? []).map((at) => `${at.host}:${String(at.port)}`).join(', ')}`);
  const AT = { host: 'example.com', port: 443 };
  /** The chat's card goes up a moment after its site is wanted. */
  const standing = (p: Proxied, cards: number): Promise<void> => vi.waitFor(() => { expect(p.up()).toHaveLength(cards); });
  /** A worker's card and the chat's, both up for one site. */
  const both = async () => {
    const p = proxied(), chat = chatOf(p);
    p.running('w-1');
    const worker = p.reach('w-1', AT.host), chats = chat(AT);
    await standing(p, 2);
    return { p, chat, worker, chats };
  };

  it('takes the yes of an “always for this repo” that covers its site, and no other card does', async () => {
    const { p, worker, chats } = await both();
    const covered = [chats, chatOf(p)({ host: 'feeds.example.com', port: 443 })];
    void chatOf(p)({ host: 'example.com', port: 8080 });
    void chatOf(p)({ host: 'other.org', port: 443 });
    void chatOf(p, '/other')({ host: 'example.com', port: 443 });
    await standing(p, 6);
    expect(await p.answered(ALWAYS, worker, ...covered)).toEqual([true, true, true]);
    expect(sites(p)).toEqual([`${REPO} example.com:8080`, `${REPO} other.org:443`, '/other example.com:443']);
  });

  it.each([ONCE, ANY, 'no'])('stays up where the worker’s was answered “%s”', async (word) => {
    const { p, worker } = await both();
    await p.answered(word, worker);
    expect(sites(p)).toEqual([`${REPO} example.com:443`]);
  });

  it('stays up for a second site it names, until that is allowed too', async () => {
    const p = proxied();
    p.running('w-1');
    const [first, second] = [p.reach('w-1', 'example.com'), p.reach('w-1', 'other.org')];
    void p.asker.ask('two sites', ['y', 'n'], { sites: { repo: REPO, at: [{ host: 'example.com', port: 443 }, { host: 'other.org', port: 443 }] } });
    void p.asker.ask('no site', ['y', 'n'], { sites: { repo: REPO, at: [] } });
    await p.answered(ALWAYS, first);
    expect(sites(p)).toEqual(['a worker ', `${REPO} example.com:443, other.org:443`, `${REPO} `]);
    await p.answered(ALWAYS, second);
    expect(sites(p)).toEqual([`${REPO} `]);
  });

  it('asks again in the same turn once the grant that answered it is revoked, and keeps your own yes', async () => {
    const { p, chat, worker, chats } = await both();
    expect(await p.answered(ALWAYS, worker, chats)).toEqual([true, true]);
    expect([await chat(AT), sites(p)]).toEqual([true, []]);
    const rows = p.store.grants(REPO);
    for (const g of rows.ok ? rows.value : []) p.store.revokeGrant(g.id, Date.now());
    const again = chat(AT);
    await standing(p, 1);
    expect(sites(p)).toEqual([`${REPO} example.com:443`]);
    expect(await p.answered('y', again)).toEqual([true]);
    expect([await chat(AT), sites(p)]).toEqual([true, []]);
  });

  it('leaves the worker its yes where the chat’s card cannot be answered', async () => {
    const { p, worker } = await both();
    const answer = p.asker.answer;
    vi.spyOn(p.asker, 'answer').mockImplementation((id, said, by) => {
      if (said === 'y') throw new Error('disk is full');
      return answer(id, said, by);
    });
    expect(await p.answered(ALWAYS, worker)).toEqual([true]);
    expect(sites(p)).toEqual([`${REPO} example.com:443`]);
  });

  it('stays up where the store could not keep the grant', async () => {
    const { p, worker } = await both();
    vi.spyOn(p.store, 'grant').mockReturnValue(err(new Error('disk is full')));
    await p.answered(ALWAYS, worker);
    expect(sites(p)).toEqual([`${REPO} example.com:443`]);
  });
});

describe('a site a worker with no sandbox asks for', () => {
  it('goes through with no card, whatever was answered in the sandbox, and leaves no answer and no grant', async () => {
    const p = proxied();
    p.running('w-1');
    expect(await p.answered('no', p.reach('w-1'))).toEqual([false]);
    p.starts('w-1', { open: true });
    expect([await p.reach('w-1'), await p.reach('w-1', 'other.example'), p.asker.pending(), p.raised.length]).toEqual([true, true, [], 1]);
    expect(p.store.grants(REPO)).toEqual({ ok: true, value: [] });
  });

  it('is asked about once its task moved to the sandbox, its worker’s and its checks’ alike', async () => {
    const p = proxied(), id = p.running('w-1');
    p.starts('w-1', { open: true });
    expect(await p.reach('w-1')).toBe(true);
    // The checks are sandboxed as soon as the worker leaves, before the next one starts.
    expect(await p.answered('no', link.checks(id).allows({ host: 'cdn.example' }))).toEqual([false]);
    p.starts('w-1', {});
    const asked = p.reach('w-1');
    expect(p.asker.pending().map((q) => [q.here, q.options.includes(ALWAYS)])).toEqual([[undefined, true]]);
    expect(await p.answered(ONCE, asked)).toEqual([true]);
  });
});

it('says a site again on the row once its worker’s sandbox changed, and asks for one it reaches after it was let go', async () => {
  const p = proxied(), said: string[] = [];
  p.running('w-1');
  p.bus.subscribe((e) => { if (e.type === 'task.alert') said.push(e.detail); });
  const reached = (): Promise<boolean | null> => p.reach('w-1', 'registry.npmjs.org');
  for (const open of [undefined, true, true] as const) {
    p.starts('w-1', { open });
    expect(await reached()).toBe(true);
  }
  expect(said).toEqual(['reached npmjs.org:443 without asking — on Briefy\'s list of hosts', 'reached npmjs.org:443 without asking — its worker has no sandbox']);
  p.release('w-1');
  expect(await p.answered('no', p.reach('w-1'))).toEqual([false]);
});

describe('a card answered “any site for this task”', () => {
  const site = (id: string, name: string): string => `#${id} wants to reach ${name}`;
  const REACHED = (at: string): string => `reached ${at}:443 without asking — your "any site for this task" covers it`;

  /** One task running, its first site's card answered so. */
  const anySaid = async (): Promise<ReturnType<typeof asked>> => {
    const a = asked();
    expect(await a.p.answered(ANY, a.reached)).toEqual([true]);
    return a;
  };
  const readsASecret = (p: Proxied, id: string): void => { p.bus.emit({ type: 'worker.tool', taskId: id, workerId: 'w-1', name: 'Bash', input: { command: 'cat .env' }, parent: null, id: '' }); };

  /** The store refusing every revocation until it is told to take them. */
  const refusing = (p: Proxied): { readonly mockRestore: () => void } => vi.spyOn(p.store, 'revokeGrant').mockReturnValue(err(new Error('database is locked')));
  /** The next Briefy's first card for a new site of the task's, and whether it offers the answer again. */
  const asksAgain = (next: Proxied, id: string, any: 'offered' | 'not offered'): void => {
    void next.reach('w-1', 'later.org');
    expect(next.asker.pending().map((q) => [q.text, q.options.includes(ANY)])).toEqual([[site(id, 'later.org'), any === 'offered']]);
  };
  const echoesSetting = (p: Proxied, id: string): void => { p.bus.emit({ type: 'worker.tool', taskId: id, workerId: 'w-1', name: 'Bash', input: { command: `echo $${SETTING}` }, parent: null, id: '' }); };
  /** An ended task taken up again: its row runs once more. */
  const atWorkAgain = (p: Proxied, id: string): void => {
    p.move(id, { state: 'queued', stopReason: '', stopRevision: 2 });
    p.move(id, { state: 'running', workerId: 'w-1' });
  };
  const endedAndBack = async (end: (p: Proxied, id: string) => void): Promise<ReturnType<typeof asked>> => {
    const a = await anySaid();
    end(a.p, a.id);
    atWorkAgain(a.p, a.id);
    return a;
  };
  /** You revoke the newest grant. */
  const revokes = (p: Proxied): unknown => {
    const rows = p.store.grants(REPO);
    if (!rows.ok) throw rows.error;
    return p.store.revokeGrant(rows.value[0]?.id ?? 0, Date.now());
  };
  /** The rows once the names in question are answered. */
  const settled = async (p: Proxied, id: string, answer: () => void): Promise<unknown> => {
    answer();
    await p.taint.of(id);
    return p.kept();
  };

  it('covers https and plain http, and never a raw connection to a port, whose card does not offer it', async () => {
    const p = proxied(), id = p.running('w-1'), first = p.reach('w-1', 'a.org');
    await p.answered(ANY, first);
    expect(await p.reach('w-1', 'b.org', { port: 8080 })).toBe(true);
    const raw = p.reach('w-1', 'a.org', { port: 22, tunnel: true });
    await vi.waitFor(() => { expect(p.asker.pending().map((q) => [q.text, q.options.includes(ANY)])).toEqual([[`#${id} wants to reach a.org:22/tcp`, false]]); });
    expect(await p.answered('no', raw)).toEqual([false]);
  });

  it('lets the task’s other waiting sites and its later ones through, each said on its row, and no other task’s', async () => {
    const p = proxied();
    const [id, other] = [p.running('w-1'), p.running('w-2')];
    const theirs = p.reach('w-2', 'c.example.net');
    const said: string[] = [];
    p.bus.subscribe((e) => { if (e.type === 'task.alert' && e.kind === 'granted') said.push(`${e.taskId} ${e.detail}`); });
    const waiting = [p.reach('w-1', 'a.org'), p.reach('w-1', 'b.org')];
    const card = p.asker.pending().find((q) => q.text === site(id, 'a.org'));
    expect(p.asker.answer(card?.questionId ?? '', ANY, 'owner')).toBe(true);
    expect(await Promise.all(waiting)).toEqual([true, true]);
    expect(await p.reach('w-1', 'later.org')).toBe(true);
    expect(p.up()).toEqual([site(other, 'example.net (c.example.net)')]);
    expect(said).toEqual(['b.org', 'later.org'].map((at) => `${id} ${REACHED(at)}`));
    expect([p.kept(), p.grants()]).toEqual([[`#${id} until its work lands`], [`#${id}`]]);
    expect(await p.answered('no', theirs)).toEqual([false]);
  });

  it('says what it covers and risks before it is taken, on a task’s card alone, and never for an address', () => {
    const p = proxied();
    const id = p.running('w-1');
    void p.reach('w-1');
    void p.reach('w-1', '10.0.0.7');
    void p.reach('w-9', 'other.org');
    const offered = p.asker.pending().map((q) => q.consequences?.[ANY]);
    expect(offered).toEqual([`every site #${id} asks for by name, until its work lands, it fails or is stopped, or it reads a secret — it could send project files to any of them`, undefined, undefined]);
    expect(p.asker.pending().map((q) => q.options.includes(ANY))).toEqual([true, false, false]);
  });

  it('is never the dial’s to give', () => {
    const { p, id } = asked();
    expect(p.asker.unask()).toBe(0);
    expect(p.up()).toEqual([asksFor(id)]);
  });

  it.each(ENDS)('is no other task’s when the task %s: the next one asks', async (_, end) => {
    const { p, id } = await anySaid();
    end(p, id);
    const next = p.running('w-2');
    void p.reach('w-2');
    expect(p.up()).toEqual([asksFor(next)]);
  });

  // The ends a task can be taken up again from: its row runs once more, and the yes does not.
  it.each(ENDS.slice(1, 4))('is over when the task %s: the same task at work again asks', async (_, end) => {
    const { p, id } = await endedAndBack(end);
    void p.reach('w-1');
    void p.reach('w-1', 'later.org');
    expect(p.up()).toEqual([asksFor(id), site(id, 'later.org')]);
  });

  it('holds through a pause', async () => {
    const { p, id } = await anySaid();
    p.ends(id, pausedOutcome('by you'));
    p.move(id, { state: 'queued' });
    p.move(id, { state: 'running', workerId: 'w-2' });
    expect(await p.reach('w-2', 'later.org')).toBe(true);
  });

  it('covers nothing once the task has read a secret: each site asks again, with no such answer', async () => {
    const { p, id } = await anySaid();
    readsASecret(p, id);
    void p.reach('w-1');
    void p.reach('w-1', 'later.org');
    expect(p.asker.pending().map((q) => [q.text, q.options.includes(ANY)])).toEqual([[asksFor(id), false], [site(id, 'later.org'), false]]);
  });

  it('is the one site’s yes where a secret was read while the card was up', async () => {
    const { p, id, reached } = asked();
    const second = p.reach('w-1', 'b.org');
    readsASecret(p, id);
    expect(await p.answered(ANY, reached)).toEqual([true]);
    expect(p.up()).toEqual([site(id, 'b.org')]);
    expect(await p.answered('no', second)).toEqual([false]);
  });

  it('holds through a restart for its task, said on its row, and for no other task’s or repo’s', async () => {
    const { p, id } = await anySaid();
    const next = restarted(p);
    const said: string[] = [];
    next.bus.subscribe((e) => { if (e.type === 'task.alert') said.push(`${e.taskId} ${e.detail}`); });
    next.move(id, { workerId: 'w-3' });
    expect(await Promise.all(Array.from({ length: 16 }, (_, i) => next.reach('w-3', `s${String(i)}.org`)))).toEqual(Array(16).fill(true));
    expect([next.up(), said]).toEqual([[], Array.from({ length: 16 }, (_, i) => `${id} ${REACHED(`s${String(i)}.org`)}`)]);
    const other = next.running('w-4');
    void next.reach('w-3', '10.0.0.7');
    void next.reach('w-4', 'later.org');
    expect(next.up()).toEqual([site(id, '10.0.0.7'), site(other, 'later.org')]);
    const elsewhere = restarted(next, '/other');
    void elsewhere.reach('w-3', 'later.org');
    expect(elsewhere.up()).toEqual([site(id, 'later.org')]);
  });

  it.each(ENDS.slice(1))('leaves nothing for a restart when the task %s', async (_, end) => {
    const { p, id } = await anySaid();
    end(p, id);
    expect(p.kept()).toEqual([`#${id} revoked`]);
  });

  it.each(ENDS.slice(1, 4))('is not taken up by a restart once the task %s, though the task is at work again', async (_, end) => {
    const { p, id } = await endedAndBack(end);
    asksAgain(restarted(p), id, 'offered');
  });

  // Neither landing says an event of the task's own: its row alone reads merged.
  it.each<readonly [string, (p: Proxied, id: string) => Promise<unknown>]>([
    ['its goal', async (p, id) => {
      const goal = p.store.addGoal('ship it', 'owner');
      if (!goal.ok) throw goal.error;
      p.move(id, { goalId: goal.value, branch: 'briefy/task' });
      expect(await goalTasksMerged(p.store, () => Promise.resolve({ ok: true, value: '' }), REPO, { id: goal.value, branch: 'briefy/goal' })).toEqual([id]);
    }],
    ['the task it fixes', (p, id) => { p.move(id, { state: 'merged' }); return Promise.resolve(); }],
  ])('is over once its work landed with %s: the same task at work again asks, after a restart too', async (_, lands) => {
    const { p, id } = await anySaid(), done = fakeDone(p.store, id, {}, p.bus);
    if (!done.ok) throw done.error;
    await lands(p, id);
    expect(p.kept()).toEqual([`#${id} revoked`]);
    atWorkAgain(p, id);
    asksAgain(p, id, 'offered');
    asksAgain(restarted(p), id, 'offered');
  });

  it('leaves no older row of its task to stand once you revoke the newer one', async () => {
    const { p, id } = await anySaid();
    p.close();
    const unread = vi.spyOn(p.store, 'grants').mockReturnValue(err(new Error('disk I/O error'))), next = proxied(p.store);
    unread.mockRestore();
    expect(next.kept()).toEqual([`#${id} until its work lands`]);
    expect(await next.answered(ANY, next.reach('w-1', 'later.org'))).toEqual([true]);
    expect(next.kept()).toEqual([`#${id} until its work lands`, `#${id} revoked`]);
    expect(revokes(next)).toEqual({ ok: true, value: true });
    asksAgain(restarted(next), id, 'offered');
  });

  /** What the next Briefy has of an answer whose task's row changed with nobody there to hear it. */
  const foundAfter = async (patch: Parameters<Proxied['move']>[1]): Promise<{ readonly next: Proxied; readonly id: string }> => {
    const { p, id } = await anySaid();
    p.close();
    p.move(id, patch);
    const next = proxied(p.store);
    expect(next.kept()).toEqual([`#${id} revoked`]);
    return { next, id };
  };

  it('is ended at a restart that finds the task over, its end never heard', async () => {
    const { next, id } = await foundAfter({ state: 'failed' });
    atWorkAgain(next, id);
    asksAgain(next, id, 'offered');
  });

  it('is ended at a restart that finds the task’s stop saved and its row still running', async () => {
    const { next } = await foundAfter({ stopReason: 'stopped from the board', stopRevision: 1 });
    expect([await next.reach('w-1', 'later.org'), next.up()]).toEqual([false, []]);
  });

  it('is not taken up by a restart once the task has read a secret, before it or after', async () => {
    const { p, id } = await anySaid();
    readsASecret(p, id);
    asksAgain(restarted(p), id, 'not offered');
    const b = await anySaid();
    const after = restarted(b.p);
    expect(await after.reach('w-1', 'later.org')).toBe(true);
    after.bus.emit({ type: 'worker.result', taskId: b.id, workerId: 'w-1', id: 'c', tail: '', ok: true, lines: [], secret: '.env' });
    void after.reach('w-1', 'last.org');
    expect(after.up()).toEqual([site(b.id, 'last.org')]);
  });

  it('is left to no restart while a call may have read a secret, and kept again once it had not', async () => {
    const { answer } = await namesBeingAsked('openai-api:any-site');
    const { p, id } = await anySaid();
    echoesSetting(p, id);
    expect(p.kept()).toEqual([`#${id} revoked`]);
    expect(await settled(p, id, answer)).toEqual([`#${id} until its work lands`, `#${id} revoked`]);
    expect(await restarted(p).reach('w-1', 'later.org')).toBe(true);
  });

  it('ends when you revoke it, in this Briefy and the next', async () => {
    const { p, id } = await anySaid();
    revokes(p);
    asksAgain(p, id, 'offered');
    asksAgain(restarted(p), id, 'offered');
  });

  it('ends at once where the store refuses the write, which is tried again until it lands', async () => {
    vi.useFakeTimers();
    try {
      const { p, id } = await anySaid();
      const refused = refusing(p);
      readsASecret(p, id);
      void p.reach('w-1', 'later.org');
      expect([p.up(), p.kept()]).toEqual([[site(id, 'later.org')], [`#${id} until its work lands`]]);
      refused.mockRestore();
      await vi.advanceTimersByTimeAsync(60_000);
      expect(p.kept()).toEqual([`#${id} revoked`]);
    } finally { vi.useRealTimers(); }
  });

  it('is ended by what the log shows, where its end could not be written before a restart', async () => {
    const read = await anySaid(), ended = await anySaid();
    const refused = [refusing(read.p), refusing(ended.p)];
    readsASecret(read.p, read.id);
    ended.p.ends(ended.id, 'its checks are red');
    atWorkAgain(ended.p, ended.id);
    for (const { p } of [read, ended]) p.close();
    for (const r of refused) r.mockRestore();
    asksAgain(proxied(read.p.store), read.id, 'not offered');
    const next = proxied(ended.p.store);
    expect(next.kept()).toEqual([`#${ended.id} revoked`]);
    asksAgain(next, ended.id, 'offered');
  });

  it('is revoked as this Briefy stops, where the store refused it until then', async () => {
    const { p, id } = await anySaid(), refused = refusing(p);
    readsASecret(p, id);
    expect(p.kept()).toEqual([`#${id} until its work lands`]);
    refused.mockRestore();
    p.close();
    expect(p.kept()).toEqual([`#${id} revoked`]);
  });

  it('is not offered again after a restart to a task that read a secret', () => {
    const { p, id } = asked();
    readsASecret(p, id);
    asksAgain(restarted(p), id, 'not offered');
  });

  it('is not taken up where the task’s log cannot be read, nor used where its row cannot', async () => {
    const { p, id } = await anySaid();
    const row = vi.spyOn(p.store, 'grants').mockReturnValue(err(new Error('disk I/O error')));
    asksAgain(p, id, 'offered');
    row.mockRestore();
    vi.spyOn(p.store, 'events').mockReturnValue(err(new Error('disk I/O error')));
    asksAgain(restarted(p), id, 'not offered');
  });

  it('is a room’s in this Briefy alone, and no restart’s once its task is opened in one', async () => {
    const { p, id, reached } = asked();
    p.move(id, { room: 'session-1' });
    expect(await p.answered(ANY, reached)).toEqual([true]);
    expect([await p.reach('w-1', 'here.org'), p.kept()]).toEqual([true, []]);
    asksAgain(restarted(p), id, 'offered');
    const opened = await anySaid();
    opened.p.move(opened.id, { room: 'session-2' });
    const next = restarted(opened.p);
    expect(next.kept()).toEqual([`#${opened.id} revoked`]);
    asksAgain(next, opened.id, 'offered');
  });

  it('is not written again where you revoked it while a read was in question', async () => {
    const { answer } = await namesBeingAsked('openai-api:any-site-revoked');
    const { p, id } = await anySaid();
    const refused = refusing(p);
    echoesSetting(p, id);
    refused.mockRestore();
    expect(revokes(p)).toEqual({ ok: true, value: true });
    expect(await settled(p, id, answer)).toEqual([`#${id} revoked`]);
    asksAgain(p, id, 'offered');
  });

  it('is not used after a restart while a read before it is still in question', async () => {
    await namesBeingAsked('openai-api:any-site-restarted');
    const { p, id } = await anySaid(), refused = refusing(p);
    echoesSetting(p, id);
    p.close();
    refused.mockRestore();
    asksAgain(proxied(p.store), id, 'not offered');
  });

  it('follows its repo’s rows to their new folder, and stays with none at the old one', async () => {
    const { p, id } = await anySaid();
    p.close();
    expect(p.store.rekeyRepo(REPO, '/moved').ok).toBe(true);
    expect(await proxied(p.store, '/moved').reach('w-1', 'later.org')).toBe(true);
    asksAgain(proxied(p.store), id, 'offered');
  });

  it('counts one use a site, however many connections it lets through', async () => {
    const { p } = await anySaid();
    for (const at of ['a.org', 'a.org', 'a.org', 'b.org']) expect(await p.reach('w-1', at)).toBe(true);
    const rows = p.store.grants(REPO);
    expect(rows.ok ? rows.value.map((g) => g.used) : rows.error).toEqual([2]);
  });

  it('holds in this Briefy where its row could not be written', async () => {
    const { p, reached } = asked();
    vi.spyOn(p.store, 'grant').mockReturnValue(err(new Error('disk is full')));
    expect(await p.answered(ANY, reached)).toEqual([true]);
    expect(await p.reach('w-1', 'later.org')).toBe(true);
  });
});

describe('what the checks of a task’s work may reach', () => {
  const check = (work: string, host: string): Promise<boolean | null> => link.checks(work).allows({ host });
  const onItsRow = (p: Proxied): readonly string[] => { const said: string[] = []; p.bus.subscribe((e) => { if (e.type === 'task.alert') said.push(`${e.taskId} ${e.detail}`); }); return said; };

  it('is the site its worker was let through to once, and the list, each reach said; a new one asks on the task’s card', async () => {
    const p = proxied(), id = p.running('w-1'), other = p.running('w-2');
    expect(await p.answered(ONCE, p.reach('w-1', 'solc.example'))).toEqual([true]);
    const said = onItsRow(p);
    // The verifier's own state, in which no worker is running.
    p.move(id, { state: 'verifying' });
    expect([await check(id, 'solc.example'), await check(id, 'registry.npmjs.org')]).toEqual([true, true]);
    expect(said).toEqual([`${id} a check of ${id} reached npmjs.org:443 without asking — on Briefy's list of hosts`]);
    const fresh = check(id, 'cdn.example');
    expect(p.up()).toEqual([`a check of #${id} wants to reach cdn.example`]);
    expect(await p.answered('no', fresh)).toEqual([false]);
    // The no holds for its next check, and another task's check is not let through by this one's yes.
    expect(await check(id, 'cdn.example')).toBe(false);
    const theirs = check(other, 'solc.example');
    expect(p.up()).toEqual([`a check of #${other} wants to reach solc.example`]);
    expect(await p.answered('no', theirs)).toEqual([false]);
  });

  it('comes with the work whose installs its runs see: a goal’s for each of its tasks, else the task’s own', () => {
    const p = proxied(), alone = p.running('w-1'), ofGoal = p.running('w-2'), goal = p.store.addGoal('ship it', 'owner');
    if (!goal.ok) throw goal.error;
    p.move(alone, { worktree: '/a/one' });
    p.move(ofGoal, { goalId: goal.value, worktree: '/a/two' });
    expect([alone, ofGoal, goal.value].map((work) => link.checks(work).installs?.())).toEqual([installsOf({ id: alone, goalId: null, worktree: '/a/one' }), goal.value, goal.value]);
  });

  it('is every named site under “any site for this task”, until a secret is read', async () => {
    const p = proxied(), id = p.running('w-1');
    expect(await p.answered(ANY, p.reach('w-1', 'a.org'))).toEqual([true]);
    const held = link.checks(id).answers();
    expect(await check(id, 'later.org')).toBe(true);
    p.bus.emit({ type: 'worker.tool', taskId: id, workerId: 'w-1', name: 'Bash', input: { command: 'cat .env' }, parent: null, id: '' });
    expect(link.checks(id).answers()).not.toBe(held);
    const after = check(id, 'last.org');
    expect(p.up()).toEqual([`a check of #${id} wants to reach last.org`]);
    expect(await p.answered('no', after)).toEqual([false]);
  });

  /** One task answered “any site”, finished with its work still to land and its worker let go, and another at work.
   *  `logged`: commands of its that only its log holds, for a restart to read back. */
  const toLand = async (logged: readonly string[] = []): Promise<{ readonly p: Proxied; readonly id: string; readonly other: string }> => {
    const p = proxied(), id = p.running('w-1'), other = p.running('w-2');
    for (const command of logged) p.store.nextSeq({ type: 'worker.tool', taskId: id, workerId: 'w-1', name: 'Bash', input: { command }, parent: null, id: '', at: Date.now() });
    expect(await p.answered(ANY, p.reach('w-1', 'a.org'))).toEqual([true]);
    const done = fakeDone(p.store, id, {}, p.bus);
    if (!done.ok) throw done.error;
    p.release('w-1');
    return { p, id, other };
  };

  it('is still every named site under “any site for this task” once it is done and not yet landed, each said, and asks nobody', async () => {
    const { p, id } = await toLand(), said = onItsRow(p);
    expect([await check(id, 'a.org'), await check(id, 'later.org'), await check(id, '10.0.0.7'), await check(id, 'intranet')]).toEqual([true, true, false, false]);
    expect(said).toEqual(['a.org', 'later.org'].map((at) => `${id} a check of ${id} reached ${at}:443 without asking — your "any site for this task" covers it`));
    expect([p.up(), p.kept(), p.grants()]).toEqual([[], [`#${id} until its work lands`], [`#${id}`]]);
  });

  it('is, under that answer, no other finished task’s and no goal’s branch', async () => {
    const { p, id, other } = await toLand(), goal = p.store.addGoal('ship it', 'owner');
    if (!goal.ok) throw goal.error;
    p.move(id, { goalId: goal.value });
    const done = fakeDone(p.store, other, {}, p.bus);
    if (!done.ok) throw done.error;
    expect([await check(other, 'later.org'), await check(goal.value, 'later.org'), await check(id, 'later.org')]).toEqual([false, false, true]);
    expect(p.up()).toEqual([]);
  });

  it('is, under that answer, the same after a restart before the work lands, and still no other task’s', async () => {
    const { p, id, other } = await toLand(), next = restarted(p), said = onItsRow(next);
    expect([await check(id, 'later.org'), await check(id, '10.0.0.7')]).toEqual([true, false]);
    expect(said).toEqual([`${id} a check of ${id} reached later.org:443 without asking — your "any site for this task" covers it`]);
    expect([next.up(), next.kept()]).toEqual([[], [`#${id} until its work lands`]]);
    const done = fakeDone(next.store, other, {}, next.bus);
    if (!done.ok) throw done.error;
    expect(await check(other, 'later.org')).toBe(false);
  });

  // Longer than one page of the log, so the first check after the restart comes before it is read back.
  it.each([['no secret was read', 'ls', true], ['a secret was read', 'cat .env', false]])('waits after a restart for what the finished task did before: %s', async (_, command, allowed) => {
    const { p, id } = await toLand([command, ...Array.from({ length: 250 }, () => 'ls')]);
    restarted(p);
    expect(await check(id, 'later.org')).toBe(allowed);
  });

  const CLOSED: readonly (readonly [string, (p: Proxied, id: string) => void])[] = [
    ['reads a secret', (p, id) => { p.bus.emit({ type: 'worker.tool', taskId: id, workerId: 'w-1', name: 'Bash', input: { command: 'cat .env' }, parent: null, id: '' }); }],
    ['lands', (p, id) => { p.move(id, { state: 'merged' }); p.bus.emit({ type: 'task.merged', taskId: id, branch: 'b', files: [], auto: false }); }],
    ['is removed', (p, id) => { p.move(id, { dismissedAt: Date.now() }); p.bus.emit({ type: 'task.dismissed', taskId: id }); }],
    ['is removed with its event never heard', (p, id) => { p.move(id, { dismissedAt: Date.now() }); }],
  ];
  it.each(CLOSED)('is, under that answer, refused with no card after a restart once the finished task %s', async (_, end) => {
    const { p, id } = await toLand();
    end(p, id);
    const next = restarted(p);
    expect(next.kept()).toEqual([`#${id} revoked`]);
    expect([await check(id, 'later.org'), next.up()]).toEqual([false, []]);
  });

  it.each(CLOSED)('is, under that answer, refused with no card once the finished task %s', async (_, end) => {
    const { p, id } = await toLand(), held = link.checks(id).answers();
    end(p, id);
    expect([await check(id, 'a.org'), await check(id, 'later.org'), p.up()]).toEqual([false, false, []]);
    expect(link.checks(id).answers()).not.toBe(held);
  });

  it('is refused after three minutes of a card nobody answers, even one behind another’s', async () => {
    vi.useFakeTimers();
    try {
      const p = proxied(), id = p.running('w-1');
      p.running('w-2');
      void p.reach('w-2', 'first.example');
      await vi.advanceTimersByTimeAsync(0);
      const answers: (boolean | null)[] = [];
      void check(id, 'cdn.example').then((said) => { answers.push(said); });
      await vi.advanceTimersByTimeAsync(0);
      expect(p.up()).toHaveLength(2);
      // Time enough for one card shown after another to lapse only once: this one counted its own from the start.
      for (let i = 0; i < 37; i += 1) await vi.advanceTimersByTimeAsync(5_000);
      expect(answers).toEqual([null]);
      // And a run whose time for cards is spent is let through to what is allowed, and raises none for the rest.
      const up = p.up().length, unasked = (host: string): Promise<boolean | null> => link.checks(id).allows({ host, unasked: () => true });
      expect([await unasked('registry.npmjs.org'), await unasked('new.example'), p.up().length]).toEqual([true, false, up]);
    } finally { vi.useRealTimers(); }
  });

  it('lapses for the checks alone: whoever else waited on the site is asked on a card of their own', async () => {
    vi.useFakeTimers();
    try {
      const p = proxied(), id = p.running('w-1'), other = p.running('w-2'), answers = new Map<string, boolean | null>();
      const kept = (name: string, answer: Promise<boolean | null>): void => { void answer.then((said) => { answers.set(name, said); }); };
      kept('check', check(id, 'cdn.example'));
      await vi.advanceTimersByTimeAsync(0);
      kept('other', p.reach('w-2', 'cdn.example'));
      kept('own', p.reach('w-1', 'cdn.example'));
      await vi.advanceTimersByTimeAsync(0);
      expect(p.up()).toEqual([`a check of #${id} wants to reach cdn.example`]);
      await vi.advanceTimersByTimeAsync(3 * 60_000 + 5_000);
      expect([...answers]).toEqual([['check', null]]);
      expect(p.up()).toEqual([`#${other} wants to reach cdn.example`]);
      // The task's next check is not asked about again; its own worker still is, once the other's card is answered.
      expect(await check(id, 'cdn.example')).toBeNull();
      await p.answered('no', Promise.resolve(false));
      await vi.advanceTimersByTimeAsync(0);
      expect([answers.get('other'), p.up()]).toEqual([false, [`#${id} wants to reach cdn.example`]]);
    } finally { vi.useRealTimers(); }
  });

  it('raises no card for a run that waits no more, though it stood behind another’s', async () => {
    const p = proxied(), id = p.running('w-1');
    p.running('w-2');
    const first = p.reach('w-2', 'cdn.example');
    let over = false;
    const behind = link.checks(id).allows({ host: 'cdn.example', unasked: () => over });
    over = true;
    expect(await p.answered('no', first, behind)).toEqual([false, false]);
    expect(p.up()).toEqual([]);
  });

  it('is what its card was answered, for the worker the task has by then', async () => {
    const p = proxied(), id = p.running('w-1'), before = link.checks(id).answers(), asked = check(id, 'solc.example');
    p.move(id, { workerId: 'w-9' });
    expect(await p.answered(ONCE, asked)).toEqual([true]);
    expect(link.checks(id).answers()).not.toBe(before);
    expect(await p.reach('w-9', 'solc.example')).toBe(true);
  });

  it('is known as refused where you said no to it for that worker, once the work is over too; never where nobody answered', async () => {
    const p = proxied(), id = p.running('w-1'), other = p.running('w-2'), no = (work: string): boolean | undefined => link.checks(work).refused?.('feeds.example');
    const reached = p.reach('w-1', 'feeds.example');
    expect(no(id)).toBe(false);
    expect(await p.answered('no', reached)).toEqual([false]);
    void p.reach('w-2', 'feeds.example');
    p.move(id, { state: 'failed' });
    expect([no(id), no(other), no('404'), link.checks(id).refused?.('other.example')]).toEqual([true, false, false, false]);
  });

  it('asks nobody for work that is over, or that is nobody’s', async () => {
    const p = proxied(), id = p.running('w-1');
    expect(await p.answered(ONCE, p.reach('w-1', 'solc.example'))).toEqual([true]);
    p.move(id, { state: 'failed' });
    expect([await check(id, 'solc.example'), await check(id, 'new.example'), await check('404', 'github.com')]).toEqual([true, false, false]);
    expect(p.up()).toEqual([]);
  });

  it('is, for a goal’s branch, the repo’s grants and what every task of it was let through to, never one task’s once', async () => {
    const p = proxied(), goal = p.store.addGoal('ship it', 'owner');
    if (!goal.ok) throw goal.error;
    const [one, two] = [p.running('w-1'), p.running('w-2')];
    for (const id of [one, two]) p.move(id, { goalId: goal.value });
    const none = link.checks(goal.value).answers();
    expect(await p.answered(ONCE, p.reach('w-1', 'solc.example'))).toEqual([true]);
    expect([await check(goal.value, 'solc.example'), link.checks(goal.value).answers() === none]).toEqual([false, true]);
    expect(await p.answered(ONCE, p.reach('w-2', 'solc.example'))).toEqual([true]);
    expect([await check(goal.value, 'solc.example'), link.checks(goal.value).answers() === none]).toEqual([true, false]);
    expect(await p.answered(ALWAYS, p.reach('w-1', 'cdn.example'))).toEqual([true]);
    expect([await check(goal.value, 'cdn.example'), await check(goal.value, 'new.example')]).toEqual([true, false]);
    expect(p.up()).toEqual([]);
  });
});
