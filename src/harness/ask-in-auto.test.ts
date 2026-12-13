// The owner, 2026-09-14, on a card that sat blocking task #62 in full-auto: "if i am running in fully auto mode why
// is it asking me, instead supervisor should take care of what would be the best and should deal with everything".
// Full-auto — in shadow and live alike — asks nobody: Briefy's rule answers, the task goes on at once, and what it
// decided is a line in the digest, never a card. These drive a real boot, so a reader wired to the dial
// in force rather than the dial as asked for shows up as a card. The seven cases that wait on that boot's worker are
// onHost: run alone inside the jail they time out on the base too (the owner, 2026-10-22).
import { describe, expect, it, vi } from 'vitest';
import { execFileSync } from 'node:child_process';
import { tmpdir } from 'node:os';
import { mkdtemp, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import type { Stamped } from '../core/events.js';
import { sleep } from '../core/time.js';
import { mustBoot, NO_AUTH, runOne } from '../evals/scripted.js';
import { oneStepWorker, quietWorker } from '../evals/kit.js';
import { tempRepo } from '../workers/fixture.js';
import { onHost } from '../workers/jail-fixture.js';
import type { WorkerAdapter, WorkerEvent } from '../workers/adapter.js';
import { digestLines } from './digest.js';
import { keepRule, OUTSIDE_REQUEST, WRITE_REQUEST } from './fixture.js';
import { SUPERVISED } from './answerer.js';

/** How long a wait polls for a card to come up or go: inside the test's own timeout, far short of the ten minutes a
 *  card waits before it parks. A run is never raced against a clock — a loaded runner took longer than five seconds
 *  to finish one that held no card, and read as one a card was holding (main red at 3dd4e425). */
const WAIT_MS = 15_000;

/** Never: a run with no card to watch for is awaited to its end, and one a card holds runs out the test's timeout. */
const NEVER = new Promise<never>(() => undefined);

/** A worker that asks one question mid-turn and says what it was told, and holds its turn until `held` settles: one
 *  carrying on past a card, with something left to do, while the owner reads it. */
const heard: string[] = [];
let held: Promise<void> = Promise.resolve();
const asking: WorkerAdapter = oneStepWorker(async function* ask(o): AsyncGenerator<WorkerEvent> {
  heard.push(await o.onAsk('on a 500 from upstream: retry with backoff or fail fast?', ['retry with backoff', 'fail fast']));
  await held;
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

/** A boot on `dial`, and every card it raises. `worker` is the one that runs: the quiet one, the one that asks
 *  mid-turn, or the one with two permissions in flight. */
const boot = async (dial: Dial, worker: 'quiet' | 'asking' | 'permissions' = 'quiet'): Promise<{ readonly b: Awaited<ReturnType<typeof mustBoot>>; readonly cards: readonly string[]; /** Settles when the first card a task reached comes up. */ readonly raised: Promise<void> }> => {
  const workers: Record<typeof worker, WorkerAdapter> = { quiet: quietWorker(), asking, permissions };
  const b = await mustBoot({ cwd: await tempRepo(), db: ':memory:', auth: NO_AUTH, workers: 'cold', adapters: [workers[worker]], preferred: null });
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


describe('nobody is asked before a task starts, where nobody is asked at all (the owner, 2026-09-14, #62)', () => {
  onHost.each<Dial>(['shadow', 'live', 'never ask me'])('%s: a line the repo does not settle starts at once, with no card', async (dial) => {
    const { b, cards, raised } = await boot(dial);
    const { state, run } = await startsWithin(b, '62', 'build a small todo app', raised);
    expect([state, cards]).toEqual(['started', []]);
    await run;
    await b.stop();
  });
});

describe('a worker’s question is answered by Briefy’s rule in full-auto, shadow and live alike', () => {
  onHost.each<Dial>(['shadow', 'live'])('%s: no card, and the worker is told what briefy answered', async (dial) => {
    heard.length = 0;
    const { b, cards, raised } = await boot(dial, 'asking');
    const decided: string[] = [];
    b.bus.subscribe((e) => {
      if (e.type === 'decision.made') decided.push(`${e.answer} · rule “${e.rule}”`);
    });
    expect([await ranWithin(runOne(b, '7', 'retry the upstream call'), raised), cards]).toEqual(['ran', []]);
    expect(heard[0]).toContain(`briefy answered this for you: ${SUPERVISED.text}`);
    // The dial is the reason, not a rule of the owner's: the line names none (`core/events.ts` decision.made).
    expect(decided).toEqual([`${SUPERVISED.text} · rule “”`]);
    await b.stop();
  });
});

// The owner, 2026-09-16, row 11: a plan approved in manual, then the dial moved to full-auto, and "#70 is asking" stayed
// up: "it should adapt". `nobodyAskedFor` was read when the card was raised, so a card already up when the dial got
// there was nobody's to answer until its own clock assumed, ten minutes on.
describe('a card already up when the dial reaches full-auto is Briefy’s to answer (the owner, 2026-09-16, #70)', () => {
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

  onHost('a worker’s question: Briefy’s rule answers it, and says so', async () => {
    heard.length = 0;
    const { b } = await boot('manual', 'asking');
    const { digest } = seenOn(b);
    // The worker carries on past its card and is told the answer mid-run, by briefy: its turn holds until then.
    const toldBy: string[] = [];
    let release = (): void => undefined;
    held = new Promise((resolve) => { release = resolve; });
    b.bus.subscribe((e) => {
      if (e.type !== 'task.told' || e.taskId !== '7' || e.by !== 'briefy') return;
      toldBy.push(e.text);
      release();
    });
    const run = runOne(b, '7', 'retry the upstream call');
    await cardUp(b, '7', 'question');
    b.tasks.setProfile('full-auto');
    expect(await ranWithin(run)).toBe('ran');
    expect(heard[0]).toMatch(/^The owner is being asked/u);
    expect(toldBy).toEqual([expect.stringContaining(`briefy answered this for you: ${SUPERVISED.text}`)]);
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

describe('a card up while the worker starts', () => {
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
});
