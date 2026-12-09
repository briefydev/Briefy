// User flow: merging — a clean task lands in the working tree unasked; one no check vouched for lands with a note.
// E64 — disposition (M16 16.4): a clean task reaches the working tree with no key pressed, and one in a repo with no
// checks lands too, saying why on its merge line (owner, 2026-12-05: only a red of the project's own check holds). Until this landed, every exit from review ended on the developer — blockers
// filed a fix task, but verified, reviewed, blocker-free work still sat on a branch until someone typed /merge,
// and eleven of them stacked up in one afternoon (plan.md 25.11 A10).
//
// The gate is the file, not the event: the eval reads the checkout on disk. A merge that only says it happened
// is the exact failure the ⇡ row was invented to stop.
import { fixtureRepo } from '../../workers/fixture.js';
import { allPass, mustBoot, NO_AUTH, observed, OK_COLUMN, ratio, runEval, runOne, sampleOf, write, type Sample } from '../kit.js';
import { unattended } from '../scripted.js';
import { buildersAndReviewers, chooseIndependentReviewer, fullAutoRungs, DECLARING_REPO, landedIn, WORK_FILE, WORK_LINE } from '../full-auto.js';
import type { EventBus, Stamped } from '../../core/events.js';

type Metrics = { readonly landed: boolean; readonly auto: boolean; readonly takenUnvouched: boolean; readonly saidWhy: boolean };

const FILE = WORK_FILE;
const CHECKS = 4;
/** How long to wait for the review and the disposition behind it. A scripted boot turns the review loop off
 *  (it is E27's subject); this eval is precisely about what happens *after* a review, so it turns it back on.
 *  A ceiling, not a pause: each wait ends on its event. 5 s ran out on CI's 2-CPU runner on every run from
 *  2026-10-31 (both cases timed out: 14 s for the whole eval), and the stop that followed found the review still
 *  out, which crashed it ("database is not open"). */
const WAIT_MS = 60_000;
const REPO = DECLARING_REPO;
/** The stand both full-auto evals drive on (`full-auto.ts`, R7): two adapters that behave by role, a reviewer
 *  that finds nothing to block on, and a repo whose contract declares a check. */
const pair = buildersAndReviewers;
/** On the old way, said off at boot: the scripted reviews answer on supervisor rungs (`fullAutoRungs`), and the
 *  independent reviewer is chosen off the chat's own login (`chooseIndependentReviewer`). With own calls on, the default
 *  since the owner's decision 1 (2026-11-16), a boot has no rungs and no chat runs on a login Briefy holds (E64 red on
 *  main's full CI, 2026-11-17: nothing landed). */
const observedPair = async (repo: string) => observed(await mustBoot({ cwd: repo, db: ':memory:', auth: NO_AUTH, workers: 'cold', adapters: pair(), preferred: null, supervisor: fullAutoRungs(), ownCalls: 'off' }));

/** Resolve when the bus carries this event, or when the wait is spent — so a failure reads as a red gate with a
 *  named missing step, never as a hung eval. */
const until = (bus: EventBus, want: (e: Stamped) => boolean): Promise<boolean> =>
  new Promise<boolean>((resolve) => {
    const timer = setTimeout(() => {
      resolve(false);
    }, WAIT_MS);
    const stop = bus.subscribe((e) => {
      if (!want(e)) return;
      clearTimeout(timer);
      stop();
      setTimeout(() => {
        resolve(true);
      }, 0);
    });
  });

type Booted = Awaited<ReturnType<typeof observedPair>>['b'];

/** **Full-auto in force**, the only way a repo gets it: asked for, twenty cards answered in shadow, and the owner's
 *  confirm (part E item 3) — `unattended`, the one switch every eval that runs with nobody at the cards throws.
 *  Asking alone is shadow, and in shadow nothing merges on its own — which is what this eval measured by accident
 *  until R20 pass 6 found the disposition reading the dial as asked for (B1). Earning it is E83's subject; what it
 *  does once earned is this one's, so the cards are written the way the answerer writes them and the confirm is
 *  the daemon's own. */
const fullAuto = unattended;


/** Full-auto, a repo with a declared check, a review on another model: nothing here should need a keystroke. */
const takes = async (): Promise<{ readonly landed: boolean; readonly auto: boolean }> => {
  const repo = await fixtureRepo(REPO, 'init');
  const { b, seen } = await observedPair(repo);
  await b.tasks.setReviewMode('on');
  await chooseIndependentReviewer(b);
  await fullAuto(b);
  const landedEvent = until(b.bus, (e) => e.type === 'task.merged');
  await runOne(b, 'e64-01', WORK_LINE);
  await landedEvent;
  const merged = seen.find((e) => e.type === 'task.merged');
  await b.stop();
  return { landed: await landedIn(repo), auto: merged?.type === 'task.merged' && merged.auto && merged.files.includes(FILE) };
};

/** The same work in a repo that declares no checks: nothing mechanical vouches, so it lands with a note that says so. */
const notes = async (b: Booted, repo: string): Promise<{ readonly takenUnvouched: boolean; readonly saidWhy: boolean }> => {
  const seen: string[] = [];
  b.bus.subscribe((e) => {
    if (e.type === 'task.merged') seen.push(e.note ?? '');
  });
  await b.tasks.setReviewMode('on');
  await chooseIndependentReviewer(b);
  await fullAuto(b);
  const decided = until(b.bus, (e) => (e.type === 'task.alert' && e.kind === 'no-take') || e.type === 'task.merged');
  await runOne(b, 'e64-02', WORK_LINE);
  await decided;
  const landed = await landedIn(repo);
  await b.stop();
  return { takenUnvouched: landed, saidWhy: seen.some((d) => d.includes('no checks')) };
};

await runEval<Metrics>({
  id: 'e64',
  casesPath: 'src/evals/sets/e64.jsonl',
  defaultLimit: 2,
  columns: [OK_COLUMN, { key: 'checks', label: 'took · said auto · took unvouched · said why', align: 'right' }],
  footer: 'gate: verified, independently reviewed, blocker-free work in a repo with declared checks reaches the checkout with no key pressed; a repo that declares none lands it and says why on the merge line',
  run: async () => {
    const took = await takes();
    const bare = await fixtureRepo({ 'package.json': '{"name":"f"}\n', '.briefy.json': '{"checks":[]}\n' }, 'init');
    const { b } = await observedPair(bare);
    const noted = await notes(b, bare);
    const m: Metrics = { ...took, ...noted };
    const ok = m.landed && m.auto && m.takenUnvouched && m.saidWhy;
    write(`  landed=${String(m.landed)} auto=${String(m.auto)} takenUnvouched=${String(m.takenUnvouched)} saidWhy=${String(m.saidWhy)}`);
    const samples: Sample<Metrics>[] = [sampleOf({ evalId: 'e64', candidate: 'disposition', caseId: 'e64-01', ok, metrics: m })];
    return [allPass('disposition', samples, { checks: ratio([m.landed, m.auto, m.takenUnvouched, m.saidWhy].filter(Boolean).length, CHECKS) })];
  },
});
