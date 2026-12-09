// The plan card's three answers, end to end (D6, the owner, 2026-09-16). Pressing `2` on the plan dialog sent
// the row's own label — `Yes, manually approve edits` — and the daemon answered with a **new plan**: "planned
// again for: Yes, manually approve edits". The answer sets held the capitalised labels while the comparison
// lowercased what came in, so every label missed and fell through to feedback. 977227b introduced the labels as
// options and never asked the card with one. The labels come from `core/goal.ts`'s one table, as the card's do.
import { describe, expect, it, vi } from 'vitest';
import { createCard, ownedAfter } from './plan-card.js';
import { NO_CLIENT, type Asker } from './ask.js';
import { PLAN_ANSWERS, type Plan } from '../core/goal.js';
import { createBus, stampedSchema, type Stamped } from '../core/events.js';
import { err, ok } from '../core/result.js';
import { filePlanTasks, goalApprovalBasis } from './goal-plan-filing.js';
import { bootHarness, freshStore } from './fixture.js';
import { wideFrame, withWorker } from '../evals/frame-fixture.js';
import { cardHere, askerOf } from '../ui/card-home.js';
import { saidFor } from '../ui/card-keys.js';
import { statusRowOf } from '../ui/front-row.js';
import { cockpitFrom } from '../ui/screens/cockpit-live.js';
import { planFrame, type FrameInput } from '../ui/screens/frame.js';
import { initial, reduce } from '../ui/state.js';
import { questionOf } from '../engine/attach.js';

const [AUTO = '', EACH = '', DROP = ''] = PLAN_ANSWERS.map((a) => a.answer);

const PLAN: Plan = {
  tasks: [
    { line: 'add a readme', mode: 'implement', depends_on: [] },
    { line: 'add a licence', mode: 'implement', depends_on: [0] },
  ],
};
const AGAIN: Plan = { tasks: [{ line: 'add a readme and a licence', mode: 'implement', depends_on: [] }] };
const LINE = 'add a readme and then a licence';

const frameWords = (frame: FrameInput): string => planFrame(frame).map((row) => row.line.map((cell) => cell.text).join('')).join('\n');
const manualCard = (h: ReturnType<typeof bootHarness>) => createCard({ ...h, replan: () => Promise.resolve(null), dial: () => 'manual' });
/** The manual card already raised for `PLAN` as goal `g1`, on a harness of its own. */
const manualRaised = () => {
  const h = bootHarness();
  const card = manualCard(h);
  return { h, card, answer: card('g1', LINE, PLAN, '') };
};

it('keeps live and restored plan cards visible on the worker tab and attributed to briefy', async () => {
  const { h, card, answer } = manualRaised();
  try {
    await vi.waitFor(() => { expect(h.asker.pending()).toHaveLength(1); });
    const pending = h.asker.pending()[0];
    const event = h.seen.find((e) => e.type === 'question.asked');
    if (pending === undefined || event === undefined) throw new Error('plan was not asked');
    expect(pending.taskId).toBeUndefined();
    expect(event).not.toHaveProperty('taskId');
    expect(h.asker.waitedOn('g1')).toEqual([]);
    const live = reduce(initial('front'), event).questions[0];
    if (live === undefined) throw new Error('live plan was not restored');
    for (const question of [live, questionOf({ ...pending, options: [...pending.options] }, '')]) {
      const base = withWorker(wideFrame(), '57');
      const frame = { ...base, question, conversation: { ...base.conversation, screen: { ...base.conversation.screen, busy: true, questions: [question] } } };
      expect(cardHere([question], frame.ui)).toBe(question);
      expect(askerOf(question)).toBe('briefy');
      expect(saidFor(question, AUTO)).toMatch(/^briefy · /u);
      expect(statusRowOf(frame.conversation)?.cells.map((cell) => cell.text).join('')).toContain('a card is open');
      expect(cockpitFrom(frame).modals?.at(-1)?.title).toBe('briefy asks');
      expect(frameWords(frame)).toContain('briefy asks');
      expect(frameWords({ ...frame, glyphs: { ...frame.glyphs, reader: true } })).toContain('briefy asks:');
    }
    h.asker.answer(pending.questionId, EACH);
    expect(await answer).toEqual({ plan: PLAN, profile: 'manual' });
  } finally { card.stop(); await answer; h.store.close(); }
});

// The owner, 2026-12-05: eight rounds, a gone client's counted too, dropped a goal nobody chose to drop.
it('raises a plan card no client answered again, past any count, and takes the answer that comes', async () => {
  const { h, card, answer } = manualRaised();
  const asked = new Set<string>();
  const next = async (): Promise<string> => {
    await vi.waitFor(() => { const q = h.asker.pending()[0]; expect(q !== undefined && !asked.has(q.questionId)).toBe(true); });
    const id = h.asker.pending()[0]?.questionId ?? '';
    asked.add(id);
    return id;
  };
  try {
    for (let i = 0; i < 9; i += 1) h.asker.answer(await next(), NO_CLIENT);
    h.asker.answer(await next(), EACH);
    expect(await answer).toEqual({ plan: PLAN, profile: 'manual' });
    expect(h.seen.filter((e) => e.type === 'goal.dropped')).toEqual([]);
  } finally { card.stop(); await answer; h.store.close(); }
});

it.each([['initial', 'immediate'], ['replanned', 'immediate'], ['initial', 'deferred'], ['replanned', 'deferred']])('stops before asking if shutdown happens while the %s plan is announced (%s)', async (when, delivery) => {
  const h = bootHarness();
  const card = manualCard(h);
  let plans = 0;
  const count = when === 'initial' ? 0 : 1;
  const unsubscribe = h.bus.subscribe((e) => {
    if (e.type !== 'goal.planned' || plans++ !== count) return;
    if (delivery === 'immediate') card.stop();
    else queueMicrotask(() => { card.stop(); });
  });
  const answer = card('g1', LINE, PLAN, '');
  try {
    if (when === 'replanned') {
      await vi.waitFor(() => { expect(h.asker.pending()).toHaveLength(1); });
      const question = h.asker.pending()[0];
      if (question === undefined) throw new Error('plan was not asked');
      h.asker.answer(question.questionId, 'please reorder the plan');
    }
    expect(await answer).toBeNull();
    expect(h.asker.pending()).toEqual([]);
    expect(h.seen.filter((e) => e.type === 'question.asked')).toHaveLength(count);
  } finally { unsubscribe(); card.stop(); await answer; h.store.close(); }
});

/** An asker that answers each card with the next of `answers`, and remembers what it was asked with. */
const answering = (answers: readonly string[]): { readonly asker: Asker; readonly asked: string[][]; readonly goals: string[] } => {
  const queue = [...answers];
  const asked: string[][] = [];
  const goals: string[] = [];
  const asker: Asker = {
    ask: (_text, options, extra) => {
      asked.push([...options]);
      goals.push(extra?.goalId ?? '');
      return Promise.resolve(queue.shift() ?? 'n');
    },
    answer: () => false,
    pending: () => [],
    denyAll: () => 0,
    withdraw: () => 0,
    waitedOn: () => [],
    unask: () => 0,
    closed: () => undefined,
  };
  return { asker, asked, goals };
};

/** The card put up for `PLAN`, answered with `answers` in turn; how often the planner was asked again. */
const raised = async (answers: readonly string[]): Promise<{ readonly out: Awaited<ReturnType<ReturnType<typeof createCard>>>; readonly replans: string[]; readonly asked: string[][]; readonly goals: string[] }> => {
  const b = bootHarness();
  const replans: string[] = [];
  const { asker, asked, goals } = answering(answers);
  const card = createCard({
    store: b.store,
    bus: b.bus,
    asker,
    replan: (_goalId, _line, feedback) => {
      replans.push(feedback);
      return Promise.resolve(AGAIN);
    },
    dial: () => 'manual',
  });
  const out = await card('g1', LINE, PLAN, '');
  return { out, replans, asked, goals };
};

describe('the plan card reads its own labels as the answers they are', () => {
  it('offers the three labels as the options, in the order the rows read', async () => {
    const { asked } = await raised([AUTO]);
    expect(asked[0]).toEqual(['Yes, and use auto mode', 'Yes, manually approve edits', 'No, drop this plan']);
  });

  // One fact, every surface: a card that names its goal is how its row and dialog show that goal's kept words.
  it('names the goal it is of on every round of the card', async () => {
    const { goals } = await raised(['keep the ids', AUTO]);
    expect(goals).toEqual(['g1', 'g1']);
  });

  it('"Yes, and use auto mode" runs the plan unattended, with no second plan', async () => {
    const { out, replans } = await raised([AUTO]);
    expect(out).toEqual({ plan: PLAN, profile: 'full-auto' });
    expect(replans).toEqual([]);
  });

  it('"Yes, manually approve edits" runs the plan with a card on each edit — the owner pressed 2 and got a new plan', async () => {
    const { out, replans, asked } = await raised([EACH]);
    expect(replans).toEqual([]);
    expect(asked).toHaveLength(1);
    expect(out).toEqual({ plan: PLAN, profile: 'manual' });
  });

  it('"No, drop this plan" drops the goal and says so', async () => {
    const { out, replans } = await raised([DROP]);
    expect(out).toBeNull();
    expect(replans).toEqual([]);
  });

  it('the digits and the bare words still answer, whatever their case', async () => {
    expect((await raised(['1'])).out?.profile).toBe('full-auto');
    expect((await raised(['2'])).out?.profile).toBe('manual');
    expect((await raised(['YES'])).out?.profile).toBe('full-auto');
    expect((await raised(['3'])).out).toBeNull();
    expect((await raised(['No'])).out).toBeNull();
  });

  it('a sentence is feedback: the planner is asked again with it, and the card comes back', async () => {
    const { out, replans, asked } = await raised(['put the licence first', EACH]);
    expect(replans).toEqual(['put the licence first']);
    expect(asked).toHaveLength(2);
    expect(out).toEqual({ plan: AGAIN, profile: 'manual' });
  });
});

// The review of row 102: a second round of feedback was planned with the latest words only, and a part named a round
// before was a part "they did not name". Every round's words stay on the goal.
const ownerGoal = (owner = 'keep tags') => {
  const store = freshStore();
  const added = store.addGoal('a todo app', owner);
  if (!added.ok) throw added.error;
  const bus = createBus();
  const events = vi.fn<(event: Stamped) => void>();
  bus.subscribe(events);
  return { store, goal: { id: added.value, owner }, bus, events };
};

describe('feedback on a plan', () => {
  it('keeps multiline words across stale snapshots and announces each kept append for its goal', () => {
    const { store, goal, bus, events } = ownerGoal('build a todo app with tags\nkeep local storage');
    const other = store.addGoal('another app', 'keep this separate');
    if (!other.ok) throw other.error;
    const keptAtEvent = vi.fn<(row: ReturnType<typeof store.goal>) => void>();
    bus.subscribe((event) => {
      if (event.type === 'goal.owner') keptAtEvent(store.goal(event.goalId));
    });
    const first = 'build a todo app with tags\nkeep local storage\nand a due date on each\nwith reminders';
    const complete = `${first}\nand dark mode`;
    expect(ownedAfter(store, goal, 'and a due date on each\nwith reminders', bus)).toBe(first);
    expect(ownedAfter(store, goal, 'and dark mode', bus)).toBe(complete);
    expect(store.goal(goal.id)).toMatchObject({ ok: true, value: { owner: complete } });
    expect(store.goal(other.value)).toMatchObject({ ok: true, value: { owner: 'keep this separate' } });
    expect(events.mock.calls.map(([event]) => stampedSchema.parse(event))).toEqual([
      expect.objectContaining({ type: 'goal.owner', goalId: goal.id, owner: first }),
      expect.objectContaining({ type: 'goal.owner', goalId: goal.id, owner: complete }),
    ]);
    expect(keptAtEvent.mock.calls.map(([row]) => row.ok ? row.value?.owner : null)).toEqual([first, complete]);
    store.close();
  });

  it('appends without a bus and ignores blank feedback using the latest stored words', () => {
    const { store, goal, bus, events } = ownerGoal();
    expect(ownedAfter(store, goal, 'keep reminders')).toBe('keep tags\nkeep reminders');
    const write = vi.spyOn(store, 'updateGoal');
    for (const blank of ['', ' \n\t ']) {
      expect(ownedAfter(store, goal, blank, bus)).toBe('keep tags\nkeep reminders');
    }
    expect(write).not.toHaveBeenCalled();
    expect(events).not.toHaveBeenCalled();
    expect(store.goal(goal.id)).toMatchObject({ ok: true, value: { owner: 'keep tags\nkeep reminders' } });
    store.close();
  });

  it('preserves the return without announcing a rejected write or an unavailable goal', () => {
    const { store, goal, bus, events } = ownerGoal();
    const write = vi.spyOn(store, 'updateGoal').mockReturnValue(err(new Error('write refused')));
    expect(ownedAfter(store, { ...goal, owner: 'stale' }, 'keep reminders', bus)).toBe('keep tags\nkeep reminders');
    expect(write).toHaveBeenCalledExactlyOnceWith(goal.id, { owner: 'keep tags\nkeep reminders' });
    expect(store.goal(goal.id)).toMatchObject({ ok: true, value: { owner: 'keep tags' } });
    write.mockClear();
    expect(ownedAfter(store, { id: 'missing', owner: 'snapshot' }, 'feedback', bus)).toBe('snapshot\nfeedback');
    vi.spyOn(store, 'goal').mockReturnValue(err(new Error('read refused')));
    expect(ownedAfter(store, { ...goal, owner: 'snapshot' }, 'feedback', bus)).toBe('snapshot\nfeedback');
    expect(ownedAfter(store, null, 'feedback', bus)).toBe('feedback');
    expect(write).not.toHaveBeenCalled();
    expect(events).not.toHaveBeenCalled();
    store.close();
  });

  it('requires the goal identity and complete owner words on the event boundary', () => {
    expect(stampedSchema.safeParse({ type: 'goal.owner', owner: 'keep tags', seq: 1, at: 1 }).success).toBe(false);
    expect(stampedSchema.safeParse({ type: 'goal.owner', goalId: 'g1', seq: 1, at: 1 }).success).toBe(false);
  });
});



/** A harness with one goal whose owner asks that every accepted part be kept. */
const keptGoal = () => {
  const h = bootHarness(), made = h.store.addGoal(LINE, 'keep every accepted part');
  if (!made.ok) throw made.error;
  return { h, made };
};
/** The one plan card up, once it is. */
const oneCard = async (h: ReturnType<typeof bootHarness>) => {
  await vi.waitFor(() => { expect(h.asker.pending()).toHaveLength(1); });
  const [question] = h.asker.pending();
  if (question === undefined) throw new Error('missing plan question');
  return question;
};

it.each([{ owner: 'new owner instruction' }, { repo: '/different-repository' }, { state: 'running' as const, plan: JSON.stringify(AGAIN) }])('refuses a plan answer after its presented goal control changes: %j', async (patch) => {
  const { h, made } = keptGoal();
  const card = manualCard(h), answer = card(made.value, LINE, PLAN, '');
  try {
    const question = await oneCard(h);
    expect(h.store.updateGoal(made.value, patch).ok).toBe(true);
    h.asker.answer(question.questionId, AUTO);
    expect(await answer).toBeNull();
    expect(h.store.goalTasks(made.value)).toEqual({ ok: true, value: [] });
    expect(h.seen.filter((event) => event.type === 'goal.approved')).toEqual([]);
    expect(h.store.goal(made.value)).toMatchObject({ ok: true, value: patch });
  } finally { card.stop(); await answer; h.store.close(); }
});

it('binds policy approval to its shown goal and a private copy of the plan', async () => {
  const { h, made } = keptGoal();
  const plan = structuredClone(PLAN);
  const card = createCard({ ...h, replan: () => Promise.resolve(null), dial: () => 'full-auto' });
  try {
    const out = await card(made.value, LINE, plan, '');
    const row = h.store.goal(made.value);
    if (!row.ok || row.value === null || out?.acceptance === undefined) throw new Error('missing bound approval');
    expect(out.acceptance).toEqual({ expected: goalApprovalBasis(h.store, row.value), plan: JSON.stringify(PLAN) });
    expect(out.plan).toEqual(PLAN);
    expect(out.plan).not.toBe(plan);
    expect(h.asker.pending()).toEqual([]);
    expect(h.seen.filter((event) => event.type === 'supervisor.decided')).toHaveLength(1);
    expect(h.store.updateGoal(made.value, { owner: 'changed after the policy decision' }).ok).toBe(true);
    const filed = filePlanTasks({ ...h, pin: () => ok('pinned'), approval: { expected: out.acceptance.expected, accepted: out.plan, report: '' } }, made.value, out.plan);
    expect(filed).toEqual(err('the goal changed while its plan approval was in flight'));
    expect(h.store.goalTasks(made.value)).toEqual(ok([]));
  } finally { card.stop(); h.store.close(); }
});


it.each(['manual', 'full-auto'] as const)('refuses %s approval if goal control changes during presentation', async (dial) => {
  const h = bootHarness(), made = h.store.addGoal(LINE, 'original owner words');
  if (!made.ok) throw made.error;
  const card = createCard({ ...h, replan: () => Promise.resolve(null), dial: () => dial });
  h.bus.subscribe((event) => {
    if (event.type === 'goal.planned') expect(h.store.updateGoal(made.value, { owner: 'changed during presentation' }).ok).toBe(true);
  });
  try {
    expect(await card(made.value, LINE, PLAN, '')).toBeNull();
    expect(h.asker.pending()).toEqual([]);
    expect(h.seen.filter((event) => event.type === 'supervisor.decided')).toEqual([]);
    expect(h.store.goal(made.value)).toMatchObject({ ok: true, value: { owner: 'changed during presentation' } });
  } finally { card.stop(); h.store.close(); }
});
