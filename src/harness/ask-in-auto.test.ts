// The owner, 2026-09-14, on a card that sat blocking task #62 in full-auto: "if i am running in fully auto mode why
// is it asking me, instead supervisor should take care of what would be the best and should deal with everything".
// Full-auto — in shadow and live alike — asks nobody: the supervisor answers or assumes, the task goes on at once,
// and what it decided is a line in the digest, never a card. These drive a real boot, so a reader wired to the dial
// in force rather than the dial as asked for shows up as a card. The seven cases that wait on that boot's worker are
// onHost: run alone inside the jail they time out on the base too (the owner, 2026-10-22).
import { execFileSync } from 'node:child_process';
import { mkdtemp, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { WORKER } from '../core/budgets.js';
import type { Stamped } from '../core/events.js';
import { ok } from '../core/result.js';
import { sleep } from '../core/time.js';
import { mustBoot, NO_AUTH, runOne } from '../evals/scripted.js';
import { oneStepWorker, quietWorker } from '../evals/kit.js';
import { tempRepo } from '../workers/fixture.js';
import { onHost } from '../workers/jail-fixture.js';
import type { WorkerAdapter, WorkerEvent } from '../workers/adapter.js';
import { WITHDRAWN } from './ask.js';
import { digestLines } from './digest.js';
import { bootHarness, keepRule, OUTSIDE_REQUEST, WRITE_REQUEST } from './fixture.js';
import type { Rung } from './ladder.js';
import { DEFAULT_CONFIG, ownCallsKept } from '../core/config.js';
import { createCompiler } from './spec-expand.js';

/** A supervisor whose spec leaves one thing open, with the assumption it would make. The coverage pass adds nothing. */
const OPEN = { ask: 'where are the todos stored', assume: 'in localStorage' };
const questioning: Rung = {
  name: 'scripted:supervisor',
  ask: (text) => Promise.resolve(ok(text.includes('diligent engineer') ? '{"accept":[]}' : JSON.stringify({ files: ['index.html'], accept: [], questions: [OPEN] }))),
};

/** How long a wait polls for a card to come up or go: inside the test's own timeout, far short of the ten minutes a
 *  card waits before it parks. A run is never raced against a clock — a loaded runner took longer than five seconds
 *  to finish one that held no card, and read as one a card was holding (main red at 3dd4e425). */
const WAIT_MS = 15_000;

/** Never: a run with no card to watch for is awaited to its end, and one a card holds runs out the test's timeout. */
const NEVER = new Promise<never>(() => undefined);

/** A worker that asks one question mid-turn and says what it was told. */
const heard: string[] = [];
const asking: WorkerAdapter = oneStepWorker(async function* ask(o): AsyncGenerator<WorkerEvent> {
  heard.push(await o.onAsk('on a 500 from upstream: retry with backoff or fail fast?', ['retry with backoff', 'fail fast']));
  yield { type: 'tool', id: '', name: 'answered', input: {}, parent: null };
});

/** A worker with two calls in flight at once — one inside the worktree, one past it (a card on every dial) — and what
 *  each was told. */
const told: string[] = [];
const permissions: WorkerAdapter = oneStepWorker(async function* asks(o): AsyncGenerator<WorkerEvent> {
  const both = await Promise.all([o.onPermission(WRITE_REQUEST), o.onPermission(OUTSIDE_REQUEST)]);
  told.push(...both.map((d) => JSON.stringify(d)));
  yield { type: 'tool', id: '', name: 'asked', input: {}, parent: null };
});

type Dial = 'shadow' | 'live' | 'never ask me' | 'auto-edits' | 'manual';

/** A boot on `dial`, and every card it raises. `worker` is the one that runs: the quiet one on a spec with a question
 *  left open, or the one that asks mid-turn on a spec with none — a spec's assumption the scripted report does not
 *  restate is a verifier refusal, and its lesson card is not this file's subject. */
const boot = async (dial: Dial, worker: 'quiet' | 'asking' | 'permissions' = 'quiet'): Promise<{ readonly b: Awaited<ReturnType<typeof mustBoot>>; readonly cards: readonly string[]; /** Settles when the first card a task reached comes up. */ readonly raised: Promise<void> }> => {
  const says = (): Promise<ReturnType<typeof ok<string>>> => Promise.resolve(ok('ANSWER: retry with backoff\nWHY: the upstream is flaky.'));
  const workers: Record<typeof worker, readonly [WorkerAdapter, readonly Rung[]]> = { quiet: [quietWorker(), [questioning]], asking: [asking, []], permissions: [permissions, []] };
  const [adapter, supervisor] = workers[worker];
  // Pre-start cards and the supervisor's own answers are the old way, said off at boot: own calls are on by default since the owner's decision 1 (2026-11-16).
  const b = await mustBoot({ cwd: await tempRepo(), db: ':memory:', auth: NO_AUTH, workers: 'cold', adapters: [adapter], preferred: null, supervisor, once: says, ownCalls: 'off' });
  await b.tasks.setReviewMode('off');
  const cards: string[] = [];
  let up = (): void => undefined;
  const raised = new Promise<void>((resolve) => {
    up = resolve;
  });
  b.bus.subscribe((e) => {
    if (e.type !== 'question.asked') return;
    cards.push(e.text);
    up();
  });
  if (dial === 'never ask me') keepRule(b, 'never ask me', b.repo);
  else b.tasks.setProfile(dial === 'auto-edits' || dial === 'manual' ? dial : 'full-auto');
  // Live is the owner's own act, with no card (the owner, 2026-11-30): the dial's ↵ on full-auto.
  if (dial === 'live') await b.tasks.confirmFullAuto();
  await sleep(0);
  if (dial === 'live' && b.tasks.shadow().state !== 'live') throw new Error('the switch was not taken');
  return { b, cards, raised };
};

/** Whether the task's worker started, or a card came up first and is holding it, and the run itself. Started, not
 *  verified: what the verifier makes of a scripted report is not this file's subject. The run is awaited before the
 *  boot stops: one left going read its task row from the store the stop had closed, three unhandled rejections the
 *  full run pinned on the next case (main red at edb77276). */
const startsWithin = async (b: Awaited<ReturnType<typeof mustBoot>>, id: string, line: string, raised: Promise<void>): Promise<{ readonly state: string; readonly run: ReturnType<typeof runOne> }> => {
  const started = new Promise<string>((resolve) => {
    b.bus.subscribe((e) => {
      if (e.type === 'task.started' && e.taskId === id) resolve('started');
    });
  });
  const run = runOne(b, id, line);
  return { state: await Promise.race([started, raised.then(() => 'still waiting')]), run };
};

/** Whether the run finished, or a card came up first and is holding it. */
const ranWithin = async (run: ReturnType<typeof runOne>, raised: Promise<void> = NEVER): Promise<string> => Promise.race([run.then(() => 'ran'), raised.then(() => 'still waiting')]);

/** Nothing is left up for anyone to answer, and the boot is closed. */
const noCardLeft = async (b: Awaited<ReturnType<typeof mustBoot>>): Promise<void> => {
  expect(b.asker.pending()).toEqual([]);
  await b.stop();
};

const briefOf = (b: Awaited<ReturnType<typeof mustBoot>>, id: string): string => {
  const rows = b.store.tasks();
  return rows.ok ? (rows.value.find((t) => t.id === id)?.brief ?? '') : '';
};

describe('nobody is asked before a task starts, where nobody is asked at all (the owner, 2026-09-14, #62)', () => {
  onHost.each<Dial>(['shadow', 'live', 'never ask me'])('%s: a line the repo does not settle starts at once on the supervisor’s assumption, with no card', async (dial) => {
    const { b, cards, raised } = await boot(dial);
    const { state, run } = await startsWithin(b, '62', 'build a small todo app', raised);
    expect([state, cards]).toEqual(['started', []]);
    expect(briefOf(b, '62')).toContain(`${OPEN.ask} — assumed: ${OPEN.assume}`);
    await run;
    await b.stop();
  });
});

describe('a worker’s question is answered by the supervisor in full-auto, shadow and live alike', () => {
  onHost.each<Dial>(['shadow', 'live'])('%s: no card, and the worker is told what briefy answered', async (dial) => {
    heard.length = 0;
    const { b, cards, raised } = await boot(dial, 'asking');
    const decided: string[] = [];
    b.bus.subscribe((e) => {
      if (e.type === 'decision.made') decided.push(`${e.answer} · rule “${e.rule}”`);
    });
    expect([await ranWithin(runOne(b, '7', 'retry the upstream call'), raised), cards]).toEqual(['ran', []]);
    expect(heard[0]).toContain('briefy answered this for you: retry with backoff');
    // The dial is the reason, not a rule of the owner's: the line names none (`core/events.ts` decision.made).
    expect(decided).toEqual(['retry with backoff · rule “”']);
    await b.stop();
  });
});

// The owner, 2026-09-16, row 11: a plan approved in manual, then the dial moved to full-auto, and "#70 is asking" — the
// compile's pre-start card — stayed up: "it should adapt". `nobodyAskedFor` was read when the card was raised, so a
// card already up when the dial got there was nobody's to answer until its own clock assumed, ten minutes on.
describe('a card already up when the dial reaches full-auto is the supervisor’s (the owner, 2026-09-16, #70)', () => {
  const MOVED = 'when you moved to full-auto';

  /** Everything the boot says from here on: the digest it adds up to, and the cards it took down. */
  const seenOn = (b: Awaited<ReturnType<typeof mustBoot>>): { readonly digest: () => readonly string[]; readonly answered: () => readonly string[] } => {
    const seen: Stamped[] = [];
    b.bus.subscribe((e) => seen.push(e));
    return { digest: () => digestLines(seen), answered: () => seen.flatMap((e) => (e.type === 'question.answered' ? [e.questionId] : [])) };
  };

  /** The card up, the way the owner saw it: `taskId` waiting on a card of `kind`. */
  const cardUp = async (b: Awaited<ReturnType<typeof mustBoot>>, taskId: string, kind: string): Promise<string> => {
    await vi.waitFor(() => {
      expect(b.asker.pending().filter((q) => q.taskId === taskId).map((q) => q.kind)).toContain(kind);
    }, { timeout: WAIT_MS });
    return b.asker.pending().find((q) => q.taskId === taskId && q.kind === kind)?.questionId ?? '';
  };

  it('the pre-start card: assumed as the brief says, the task starts, the digest says when, and the dial back down asks nothing', async () => {
    const { b } = await boot('manual');
    const { digest, answered } = seenOn(b);
    const run = runOne(b, '70', 'build a small todo app');
    const card = await cardUp(b, '70', 'question');
    b.tasks.setProfile('full-auto');
    expect(await ranWithin(run)).toBe('ran');
    expect(answered()).toContain(card);
    expect(briefOf(b, '70')).toContain(`${OPEN.ask} — assumed: ${OPEN.assume}`);
    expect(digest().filter((line) => line.includes(MOVED))).toEqual([expect.stringContaining('#70')]);
    // Back down, nothing is asked again. The one card left is the loop's lesson on the scripted report (a `y` keeps
    // it), which is on every dial and holds no task — not this file's subject.
    b.tasks.setProfile('manual');
    expect(b.asker.pending().map((q) => q.text)).not.toContainEqual(expect.stringContaining('Before task #70'));
    await b.stop();
  });

  onHost('a worker’s question: the supervisor answers it as it would have, and says so', async () => {
    heard.length = 0;
    const { b } = await boot('manual', 'asking');
    const { digest } = seenOn(b);
    const run = runOne(b, '7', 'retry the upstream call');
    await cardUp(b, '7', 'question');
    b.tasks.setProfile('full-auto');
    expect(await ranWithin(run)).toBe('ran');
    expect(heard[0]).toContain('briefy answered this for you: retry with backoff');
    expect(digest().filter((line) => line.includes(MOVED))).toEqual([expect.stringContaining('#7 answered')]);
    await noCardLeft(b);
  });

  onHost('a permission inside the worktree is allowed; a path past it is a card on every dial, and stays yours', async () => {
    told.length = 0;
    const { b } = await boot('manual', 'permissions');
    const run = runOne(b, '8', 'write the config');
    await cardUp(b, '8', 'permission');
    await vi.waitFor(() => {
      expect(b.asker.pending().filter((q) => q.taskId === '8')).toHaveLength(2);
    }, { timeout: WAIT_MS });
    b.tasks.setProfile('full-auto');
    await vi.waitFor(() => {
      expect(b.asker.pending().map((q) => q.text)).toEqual([expect.stringContaining('Write /etc/hosts')]);
    }, { timeout: WAIT_MS });
    // The outside card is answered by hand, as it always was, and the worker read one allow and one deny.
    b.asker.answer(b.asker.pending()[0]?.questionId ?? '', 'deny');
    expect(await ranWithin(run)).toBe('ran');
    expect(told).toEqual(['"allow"', '"deny"']);
    await noCardLeft(b);
  });
});

// The owner's screenshot at 04:39: the ten minutes ran out, the task went on and finished, and the card stayed up —
// "#62 waiting on you" on a task that had already run, restored to every client that attached after.
describe('a pre-start card the task went on without comes down', () => {
  afterEach(() => {
    vi.useRealTimers();
  });

  /** The compiler over its own store, and — when given — the word every card it raises is closed with. */
  const compiling = (closedWith?: string): { readonly h: ReturnType<typeof bootHarness>; readonly brief: Promise<string>; readonly asked: Promise<undefined> } => {
    const h = bootHarness();
    const asked = Promise.withResolvers<undefined>();
    h.bus.subscribe((e) => { if (e.type === 'question.asked') asked.resolve(undefined); });
    if (closedWith !== undefined) h.bus.subscribe((e) => { if (e.type === 'question.asked') setImmediate(() => h.asker.answer(e.questionId, closedWith)); });
    // The supervisor's own pre-start card is the old way, said off: own calls are on by default since 2026-11-16.
    const compile = createCompiler({ config: () => ownCallsKept(DEFAULT_CONFIG, '', 'off'), store: h.store, bus: h.bus, repo: '', rungs: () => [questioning], nobodyAsked: () => false, asker: h.asker });
    return { h, asked: asked.promise, brief: compile({ taskId: '62', line: 'build a small todo app', mode: 'implement', cwd: process.cwd(), base: '' }).then((c) => c.brief) };
  };

  /** The card up, the way the runner leaves it while the task waits to start. */
  const raised = async (): Promise<ReturnType<typeof compiling>> => {
    const c = compiling();
    // CI on 17 November reached the old one-second polling limit before compilation raised its card.
    await Promise.race([c.asked, c.brief]);
    expect(c.h.asker.pending()).toHaveLength(1);
    return c;
  };

  /** The task went on without an answer: its brief says what was assumed, and no card is left for anyone. */
  const wentOn = async (c: ReturnType<typeof compiling>): Promise<void> => {
    expect(await c.brief).toContain(`${OPEN.ask} — assumed: ${OPEN.assume}`);
    expect(c.h.asker.pending()).toEqual([]);
  };

  it('unanswered past the wait: the task starts on the assumption and the card is closed, not left pending', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout'] });
    const c = await raised();
    await vi.advanceTimersByTimeAsync(WORKER.askTimeoutMs);
    await wentOn(c);
    expect(c.h.seen.some((e) => e.type === 'question.answered')).toBe(true);
  });

  it('taken down under a stopped task, it is nobody’s answer: the brief assumes rather than quoting the withdrawal', async () => {
    await wentOn(compiling(WITHDRAWN));
  });

  // R20 review, must-fix: `/kill` on a task still compiling closed its row and left this card up for ten minutes, because
  // only a stop of a running worker took a task's cards down. The asker's withdraw is asked; the kill is what must ask.
  it('comes down when the task is killed while it waits to start', async () => {
    const { b } = await boot('auto-edits');
    const run = runOne(b, '62', 'build a small todo app');
    await vi.waitFor(() => {
      expect(b.asker.pending().map((q) => q.taskId)).toEqual(['62']);
    }, { timeout: WAIT_MS });
    expect(b.tasks.kill('62').ok).toBe(true);
    await run;
    await noCardLeft(b);
  });

  // R20 review, round 3: a kill while the worker is still starting takes its cards down at once now — here the
  // first-commit card of a repo with no commit — and the lease then fails on that refusal. Nothing announced it, so the
  // row sat `queued · warming a worker` for good. It said so ten minutes later before; it must say killed, now.
  it('a kill while the worker starts, on the first-commit card, ends the task as killed with no card left', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'unborn-'));
    execFileSync('git', ['init', '-q', dir]);
    await writeFile(join(dir, 'a.txt'), 'x\n');
    // Below full-auto, where the first-commit card goes up: at full-auto, a new folder's dial (the owner, 2026-12-04),
    // nobody is asked and the gate answers the pool's request on the dial, with no card (`permissions.ts judged`).
    const b = await mustBoot({ cwd: dir, db: ':memory:', auth: NO_AUTH, workers: 'cold', adapters: [quietWorker()], preferred: null, dial: 'auto-edits' });
    const failed: string[] = [];
    b.bus.subscribe((e) => { if (e.type === 'task.failed') failed.push(e.message); });
    const run = runOne(b, '5', 'add a line to a.txt');
    await vi.waitFor(() => {
      expect(b.asker.pending().map((q) => q.kind)).toEqual(['permission']);
    }, { timeout: WAIT_MS });
    expect(b.tasks.kill('5').ok).toBe(true);
    await vi.waitFor(() => {
      expect(failed).toEqual([expect.stringContaining('killed by you')]);
    }, { timeout: WAIT_MS });
    await run;
    await noCardLeft(b);
  });

  it('is one a stop takes down: the card names its task', async () => {
    const c = await raised();
    expect(c.h.asker.withdraw('62')).toBe(1);
    await wentOn(c);
  });
});
