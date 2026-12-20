// When your plan or your credit runs out (task rows 125–126): one card, your answer the move — never a move without it.
import { afterEach, describe, expect, it } from 'vitest';
import type { EventBus, Stamped } from '../core/events.js';
import { heardBack, KEYS, planBack, spentHold, spentSaid, useKeyRing, useSessionPlan, type KeyRow, type KeySpec } from '../providers/keys.js';
import { planOut, plansBack, SPENT_PLAN } from '../providers/openai-fixture.js';
import { planHeard, planSpent, USAGE_LIMIT } from '../providers/plan-limits.js';
import { spill } from './spill.js';

type Event = Parameters<EventBus['emit']>[0];
type Listener = Parameters<EventBus['subscribe']>[0];

const [SPEC, SECOND] = KEYS;
if (SPEC === undefined || SECOND === undefined) throw new Error('two vendors take a key');

/** Every card-asker a test started, stopped after it: the chat's word on its plan reaches every one still listening. */
const running: { readonly stop: () => void }[] = [];

/** A daemon around the card: its bus, what was asked, what was lent and switched, and the timer it set. */
const daemon = (o: { readonly spec?: KeySpec; readonly key?: KeyRow['state']; readonly onPlan?: boolean; /** Each card's answer: the row picked, or words typed on it. */ readonly answers?: readonly (number | string)[]; readonly whenOut?: Readonly<Record<string, string>>; /** Nobody answers: the card stays up. */ readonly unanswered?: true } = {}) => {
  const now = new Date();
  const resets = new Date(now.getFullYear(), now.getMonth(), now.getDate() + 1, 15, 45).getTime();
  const spec = o.spec ?? SPEC;
  const listeners: Listener[] = [];
  const asked: string[] = [];
  const offered: (readonly string[])[] = [];
  const opened: string[] = [];
  const lent: (string | null)[] = [];
  const turned: string[] = [];
  const kept: string[] = [];
  const timers: (() => void)[] = [];
  const withdrawn: string[] = [];
  const told: string[] = [];
  const quota: string[] = [];
  let holding: string | null = null;
  const answers = [...(o.answers ?? [0])];
  const answerOf = (options: readonly string[]): string => {
    const a = answers.shift() ?? 2;
    return typeof a === 'string' ? a : (options[a] ?? '');
  };
  const chatOn = o.onPlan === false ? `${spec.family}:m1` : `${spec.plan.family}:m1`;
  const spilled = spill({
    bus: { emit: (e: Event) => { const s: Stamped = { ...e, seq: 1, at: 1 }; if (e.type === 'worker.quota') quota.push(e.status); for (const l of listeners) l(s); return s; }, subscribe: (l: Listener) => { listeners.push(l); return () => undefined; } },
    asker: { ask: (text: string, options: readonly string[]) => { asked.push(text); offered.push(options); return o.unanswered ? new Promise<string>(() => undefined) : Promise.resolve(answerOf(options)); }, withdraw: (key: string) => { withdrawn.push(key); return 1; } },
    keys: {
      rows: () => [{ vendor: spec.vendor, name: spec.name, state: o.key ?? 'on', source: 'sealed' }],
      turn: (specs, to) => { turned.push(`${specs.map((s) => s.vendor).join(',')}:${to}`); return Promise.resolve(''); },
      lend: (to) => { holding = to?.id ?? null; lent.push(holding); },
      lent: () => holding,
    },
    chat: { candidate: () => chatOn, list: () => [{ id: `${spec.plan.family}:m1`, model: 'm1' }, { id: `${spec.family}:m1`, model: 'm1' }, { id: `${spec.family}:m2`, model: 'm2' }], say: (line) => { told.push(line); } },
    whenOut: () => o.whenOut ?? {},
    keep: (rule, to) => { kept.push(`${rule}=${to}`); return Promise.resolve(); },
    at: (_at, then) => { timers.push(then); },
    open: (url) => { opened.push(url); },
  });
  const emit = (e: Event): void => { for (const l of listeners) l({ ...e, seq: 1, at: 1 }); };
  const shut = (): void => { emit({ type: 'worker.quota', adapter: spec.plan.adapter, status: 'rejected', utilization: 100, resetsAt: resets, window: 'five_hour' }); };
  running.push(spilled);
  return { asked, offered, opened, lent, turned, kept, timers, withdrawn, told, quota, emit, shut, resets, stop: spilled.stop };
};

const settled = (): Promise<void> => new Promise((r) => { setTimeout(r, 0); });

afterEach(() => {
  useSessionPlan(null);
  useKeyRing(null);
  // The plan's limit is the daemon's, not a test's: each starts with every plan answering — heard while the card-askers
  // still listen, so a card you answered, kept by the daemon past its repo, comes down with it.
  plansBack();
  for (const r of running.splice(0)) r.stop();
});

describe('your plan’s window shut', () => {
  it('asks once, and on your word lends the chat the same model on your key until the window opens again', async () => {
    const d = daemon();
    d.shut();
    d.shut();
    await settled();
    expect(d.asked).toHaveLength(1);
    expect(d.asked[0]).toContain('limit is reached · resets 3:45 pm');
    expect(d.lent).toEqual([`${SPEC.family}:m1`]);
    d.timers[0]?.();
    expect(d.lent).toEqual([`${SPEC.family}:m1`, null]);
  });

  it('moves nothing on wait, and asks nothing with no key on, a chat not on the plan, or no reset known', async () => {
    const wait = daemon({ answers: [2] });
    wait.shut();
    const noKey = daemon({ key: 'off' });
    noKey.shut();
    const onKey = daemon({ onPlan: false });
    onKey.shut();
    // A room's refusal names no reset: its own card offers another CLI, and nothing here could move the chat back.
    const room = daemon();
    room.emit({ type: 'worker.quota', adapter: SPEC.plan.adapter, status: 'rejected', utilization: null, resetsAt: null, window: 'unknown' });
    await settled();
    expect([wait.lent, noKey.asked, onKey.asked, room.asked]).toEqual([[], [], [], []]);
  });

  it('hears the chat’s own word on its plan as a worker’s, on the bus the quota reads', async () => {
    const d = daemon();
    planHeard({ adapter: SPEC.plan.adapter, status: 'rejected', utilization: 100, resetsAt: d.resets, window: 'five_hour' });
    await settled();
    expect([d.asked.length, d.lent]).toEqual([1, [`${SPEC.family}:m1`]]);
  });

  it('keeps "always" for good, and then moves without a card', async () => {
    const first = daemon({ answers: [1] });
    first.shut();
    await settled();
    expect(first.kept).toEqual([`${SPEC.vendor}.plan=key`]);
    const later = daemon({ whenOut: { [`${SPEC.vendor}.plan`]: 'key' } });
    later.shut();
    await settled();
    expect([later.asked, later.lent]).toEqual([[], [`${SPEC.family}:m1`]]);
  });
});

describe('a key’s credit gone', () => {
  /** The vendor's own words for it, as its API says them (`keys.ts broke`). */
  const broke = (d: ReturnType<typeof daemon>): void => { d.emit({ type: 'turn.error', turnId: 't1', message: `400 Your ${SPEC.broke.source.split('|')[0] ?? ''} to access the API` }); };

  it('asks once, and on your word switches the key off — its roles back on your plan', async () => {
    useSessionPlan('max');
    const d = daemon();
    broke(d);
    broke(d);
    await settled();
    expect(d.asked).toHaveLength(1);
    expect(d.turned).toEqual([`${SPEC.vendor}:off`]);
  });

  it('asks nothing where there is no plan to go to', async () => {
    const d = daemon();
    broke(d);
    await settled();
    expect([d.asked, d.turned]).toEqual([[], []]);
  });
});

describe('a plan whose vendor asks for its own page first', () => {
  /** That vendor's word on the plan: its usage spent, or answered again — or a room's guess at its screen. */
  const said = (d: ReturnType<typeof daemon>, status: 'rejected' | 'allowed' = 'rejected', window = USAGE_LIMIT): void => {
    d.emit({ type: 'worker.quota', adapter: SECOND.plan.adapter, status, utilization: null, resetsAt: null, window });
  };
  const holdingPlan = (): void => {
    useKeyRing({ sealed: () => null, off: () => false, plan: () => true });
  };

  it('puts that page first, opens it on your word, and moves nothing', async () => {
    holdingPlan();
    const d = daemon({ spec: SECOND, key: 'none' });
    said(d);
    said(d);
    await settled();
    expect(d.offered).toEqual([['Manage usage', 'Wait']]);
    expect(d.asked[0]?.split('\n')[0]).toBe(spentSaid(SECOND).what);
    expect(d.asked[0]).toContain('Your overall plan may still have usage left');
    expect(d.asked[0]).not.toMatch(/weekly usage limit|workers on |Review your plan or Briefy’s limit/iu);
    expect([d.opened, d.lent]).toEqual([[SECOND.plan.usage], []]);
  });

  it('offers your key second — never for good — and moves the chat back when the plan answers again', async () => {
    holdingPlan();
    const d = daemon({ spec: SECOND, answers: [1] });
    said(d);
    await settled();
    expect(d.offered[0]).toEqual(['Manage usage', `Use my ${SECOND.name}`, 'Wait']);
    expect(d.lent).toEqual([`${SECOND.family}:m1`]);
    said(d, 'allowed');
    expect(d.lent).toEqual([`${SECOND.family}:m1`, null]);
    // S206: its card comes down with it, wherever it was raised.
    expect(d.withdrawn).toEqual([`usage:${SECOND.vendor}`]);
    said(d);
    await settled();
    expect(d.asked).toHaveLength(2);
  });

  it('takes a room’s guess at its screen for no word of the plan’s', async () => {
    holdingPlan();
    const d = daemon({ spec: SECOND });
    said(d, 'rejected', 'unknown');
    await settled();
    expect(d.asked).toEqual([]);
  });

  // S206: one limit, one card — not one per repo the daemon serves.
  it('raises one card for the whole daemon, whichever repo heard it', async () => {
    holdingPlan();
    const [a, b] = [daemon({ spec: SECOND }), daemon({ spec: SECOND })];
    planOut();
    await settled();
    expect(a.asked.length + b.asked.length).toBe(1);
  });

  // The owner, 2026-10-17 22:01: "its reset now" typed into the card closed it, and the next identical card took its place.
  it('stays answered, whatever the answer, while the limit is heard again in every repo', async () => {
    holdingPlan();
    const repos = [daemon({ spec: SECOND, key: 'none', answers: [-1] }), daemon({ spec: SECOND, key: 'none', answers: [-1] })];
    for (let i = 0; i < 2; i += 1) for (const d of repos) said(d);
    await settled();
    expect(repos.map((d) => d.asked.length)).toEqual([1, 0]);
  });

  // The owner, 22:01: "its reset now" typed on the card, just after ChatGPT's one-time reset, reached nothing.
  it('puts words typed on the card to the chat, the plan tried once: held again on a refusal, back once on an answer', async () => {
    holdingPlan();
    const onPlan = `${SECOND.plan.family}:m1`;
    const d = daemon({ spec: SECOND, key: 'none', answers: ['its reset now', 'try it again'] });
    planOut();
    await settled();
    expect([d.told, spentHold(onPlan)]).toEqual([['its reset now'], null]);
    d.emit({ type: 'turn.error', turnId: 't1', message: SPENT_PLAN });
    expect(spentHold(onPlan)).toContain(spentSaid(SECOND).what);
    await settled();
    expect([d.asked.length, d.told]).toEqual([2, ['its reset now', 'try it again']]);
    // The chat's answer, and the forwarder hearing the same call end after it: the plan back, said once.
    heardBack(onPlan);
    planBack(SECOND);
    expect([d.quota, planSpent(SECOND.plan.adapter), d.withdrawn]).toEqual([['rejected', 'rejected', 'allowed'], null, []]);
  });

  it('takes its unanswered card down when the repo that raised it is let go, and the next repo to hear the limit raises it', async () => {
    holdingPlan();
    const [a, b] = [daemon({ spec: SECOND, key: 'none', unanswered: true }), daemon({ spec: SECOND, key: 'none', answers: [-1] })];
    said(a);
    await settled();
    a.stop();
    expect(a.withdrawn).toEqual([`usage:${SECOND.vendor}`]);
    said(b);
    await settled();
    expect([a.asked.length, b.asked.length]).toEqual([1, 1]);
  });

  // The review of task #702: "Wait" said in repo A stays said when A is let go — no identical card in the next repo.
  it('keeps a card you answered for the daemon when its repo is let go, until the plan answers again', async () => {
    holdingPlan();
    const [a, b] = [daemon({ spec: SECOND, key: 'none', answers: [1] }), daemon({ spec: SECOND, key: 'none', answers: [1] })];
    said(a);
    await settled();
    expect(a.offered).toEqual([['Manage usage', 'Wait']]);
    a.stop();
    said(b);
    await settled();
    expect([a.withdrawn, b.asked.length]).toEqual([[], 0]);
    said(b, 'allowed');
    said(b);
    await settled();
    expect(b.asked).toHaveLength(1);
  });

  // The review of task #702: your key lent in repo A, the plan heard answering first in repo B — A's chat moves back.
  it('moves the chat that took your key back, whichever repo hears the plan answer again', async () => {
    holdingPlan();
    const [a, b] = [daemon({ spec: SECOND, answers: [1] }), daemon({ spec: SECOND, key: 'none' })];
    said(a);
    await settled();
    expect(a.lent).toEqual([`${SECOND.family}:m1`]);
    said(b, 'allowed');
    expect([a.lent, a.withdrawn, b.lent]).toEqual([[`${SECOND.family}:m1`, null], [`usage:${SECOND.vendor}`], []]);
  });

  it('holds no plan on a task whose own words quote the limit, and holds it on a vendor’s error that says it', async () => {
    holdingPlan();
    const d = daemon({ spec: SECOND });
    d.emit({ type: 'task.failed', taskId: '1', message: `the model answered: ${SPENT_PLAN}` });
    await settled();
    expect([planSpent(SECOND.plan.adapter), d.asked]).toEqual([null, []]);
    d.emit({ type: 'task.failed', taskId: '2', message: SPENT_PLAN, fault: spentSaid(SECOND) });
    await settled();
    expect([planSpent(SECOND.plan.adapter) !== null, d.asked.length]).toEqual([true, 1]);
  });

  it('hears the limit in a turn’s own words, where the forwarder never saw a code — never re-armed by its sentence', async () => {
    holdingPlan();
    const d = daemon({ spec: SECOND });
    d.emit({ type: 'turn.error', turnId: 't1', message: SPENT_PLAN });
    await settled();
    expect(d.asked).toHaveLength(1);
    const first = planSpent(SECOND.plan.adapter);
    expect(first).not.toBeNull();
    await new Promise((r) => { setTimeout(r, 5); });
    d.emit({ type: 'turn.error', turnId: 't2', message: spentHold(`${SECOND.plan.family}:m1`) ?? '' });
    await settled();
    expect(planSpent(SECOND.plan.adapter)).toEqual(first);
    expect(d.asked).toHaveLength(1);
  });
});

it('shows one spend-limit card for the API route, with its billing fix and no automatic switch', async () => {
  const now = new Date();
  const resetsAt = Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate() + 1);
  const date = new Date(resetsAt).toISOString().slice(0, 10);
  const d = daemon({ answers: [0] });
  const e = { type: 'worker.quota', adapter: SPEC.worker, status: 'rejected', utilization: null, resetsAt, window: 'api usage limit' } as const;
  d.emit(e);
  d.emit(e);
  await settled();
  expect(d.asked).toEqual([expect.stringContaining(`— access resumes ${date} UTC`)]);
  expect(d.asked[0]).toContain('Billing');
  expect(d.offered[0]).toEqual(['Manage usage', 'Wait']);
  // The page is the spec's own (`keys.ts limit.page`): read off `make`, which is a whole address since 2026-11-27,
  // this expected `https://https://…/settings/keys/settings/billing`.
  expect(d.opened).toEqual([SPEC.limit?.page]);
  expect([d.lent, d.turned, d.kept]).toEqual([[], [], []]);
});
