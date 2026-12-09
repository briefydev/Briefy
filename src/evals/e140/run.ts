// E140 — **the two endings that produce no review at all, and the fix round's** (2026-09-22 drive, row 5).
//
// The loop closes at the two moments a *review* produces: a verdict with findings and no fix coming, and a fix
// round landing (`harness/disposition.test.ts`, from E139). Two endings produce no review at all, and nothing was
// listening for either:
//
//   · the judge reads the change as its own review (`arbiter.ts` gate c, `depth: 'none'`) — **the drive's own
//     task #3**, which finished, was never merged, and had `review: none` said about it and nothing else; and
//   · `/review off`, where no verdict is ever filed for any task.
//
// Under full-auto both were the same silence as #8's: not taken, not held, not mentioned. And the sentence the
// policy already had is false of them — *"cannot tell which model wrote this or which reviewed it"* — because
// who wrote the change is known exactly. What is missing is that nothing **else** read it.
//
// The unit tests drive the disposition over a store. This drives the **whole loop** on a real repo with full-auto
// in force, because these two endings are decided inside the review loop and never reach the disposition's own
// door on their own — and so is a fix round: filed by the review, run, landed and re-checked before its closing
// word. The take case is what keeps the rest honest: work that earned a take is still taken with no key pressed,
// and says nothing.
import type { Stamped } from '../../core/events.js';
import { ok } from '../../core/result.js';
import type { Booted } from '../../harness/booted.js';
import { wakeLine } from '../../harness/front-wake.js';
import { formOf } from '../../ui/forms.js';
import { fixtureRepo, until } from '../../workers/fixture.js';
import { buildersAndReviewers, chooseIndependentReviewer, DECLARING_REPO, landedIn, WORK_FILE, WORK_LINE, type Found } from '../full-auto.js';
import { caseGroup, countOf, droveOn, observed, OK_COLUMN, rowOf, runEval, runOne, type Checks, type Saw } from '../kit.js';
import { mustBoot, NO_AUTH, unattended } from '../scripted.js';

/** Long enough for a task, its review decision and the closing word behind it. */
const WAIT_MS = 20_000;
/** Long enough for a woken front turn to start and finish; short enough that "nothing was said" answers fast. */
const SETTLE_MS = 400;
/** `until` polls on this period (`workers/fixture.ts UNTIL_TICK_MS`); the settle is counted in its ticks. */
const TICK_MS = 10;

/** The judge, answering the two gates a waived review turns on and nothing else (fix 3, gates b and c). It reads
 *  a one-line helper as `trivial` and a trivial change as its own review, which is drive task #3 exactly. Both
 *  are said, because `none` is clamped up to `one-call` on a change called large (`arbiter.ts clamped`): a judge
 *  that waived the review of a large change would be answering past its own rule. Every other question falls
 *  through to the code default it has with no model.
 *
 *  **The prompts are matched on the judge's own answer shapes**, not on prose: they are what `arbiter.ts` puts
 *  to the model at those gates and nothing else does. */
const judgeWaives = (prompt: string): Promise<{ readonly ok: true; readonly value: string } | { readonly ok: false; readonly error: string }> => {
  if (prompt.includes('"size":"trivial|small|large"')) return Promise.resolve(ok(JSON.stringify({ size: 'trivial' })));
  return Promise.resolve(prompt.includes('"depth":"none|one-call|session"') ? ok(JSON.stringify({ depth: 'none' })) : { ok: false as const, error: 'this gate takes its own default' });
};

type Drove = { readonly b: Booted; readonly seen: readonly Stamped[]; readonly repo: string; readonly id: string };

/** A turn nobody typed is still a turn: the closing word wakes the front (`front-wake.ts`), and a boot stopped
 *  under one writes that turn's last event into a store that has already closed — which the store then reports,
 *  in the next case's output, in the words of a full disk. So a wake that started is let finish; one that never
 *  starts costs a settle and no more. What landed while the front was reporting is the next report
 *  (`front-wake.ts drain`), so the wait ends on a quiet spell with nothing running, never on the first turn. */
const wakeEnded = async (seen: readonly Stamped[]): Promise<void> => {
  const running = (): number => countOf(seen, (e) => e.type === 'turn.started') - countOf(seen, (e) => e.type === 'turn.done' || e.type === 'turn.error');
  let quiet = 0;
  await until(() => {
    quiet = running() === 0 ? quiet + 1 : 0;
    return quiet * TICK_MS > SETTLE_MS;
  }, WAIT_MS);
};

/** One ending, driven whole: a repo that declares a check, full-auto **in force**, an independent reviewer, and
 *  one task run through the real runner. `review` is the dial; `waived` puts the judge's answer behind it; `found`
 *  is what the reviewer reports. */
const drive = async (o: { readonly review: 'on' | 'off'; readonly waived: boolean; readonly found?: Found }): Promise<Drove> => {
  const repo = await fixtureRepo(DECLARING_REPO, 'init');
  const { b, seen } = observed(await mustBoot({ cwd: repo, db: ':memory:', auth: NO_AUTH, workers: 'cold', adapters: buildersAndReviewers(o.found), preferred: null, ...(o.waived ? { once: judgeWaives } : {}) }));
  await b.tasks.setReviewMode(o.review);
  await chooseIndependentReviewer(b);
  await unattended(b);
  const id = 'e140';
  await runOne(b, id, WORK_LINE);
  await until(() => seen.some((e) => e.type === 'task.alert' && e.kind === 'no-take') || seen.some((e) => e.type === 'task.merged'), WAIT_MS);
  await wakeEnded(seen);
  return { b, seen, repo, id };
};

const drove = (label: string, o: Parameters<typeof drive>[0], run: (d: Drove) => Saw | Promise<Saw>): Promise<Checks & { readonly ok: boolean }> => droveOn(label, () => drive(o), run);

/** Every closing word this drive said, as the row and the room carry it. */
const closings = (d: Drove): readonly Extract<Stamped, { type: 'task.alert' }>[] => d.seen.filter((e): e is Extract<Stamped, { type: 'task.alert' }> => e.type === 'task.alert' && e.kind === 'no-take');
const merged = (d: Drove): boolean => countOf(d.seen, (e) => e.type === 'task.merged') > 0;
const endings = (d: Drove): readonly string[] => d.seen.flatMap((e) => (e.type === 'task.unreviewed' ? [`#${e.taskId} ${e.why}`] : []));
const wordOf = (d: Drove): string => closings(d).at(0)?.detail ?? '';
const sawOf = (d: Drove): string => `endings: ${endings(d).join(' · ') || '(none)'}\nclosing words:\n${closings(d).map((e) => `#${e.taskId} ${e.detail}`).join('\n') || '(nothing — the drive’s silence)'}`;

// ── 1 and 2. the two endings nothing read ───────────────────────────────────────────────────────────────────

/** One list of accept lines for both, because the only thing that differs is the reason each is owed and the
 *  road it came by. */
const nothingRead = (label: string, o: Parameters<typeof drive>[0], why: string, reason: string): Promise<Checks & { readonly ok: boolean }> =>
  drove(label, o, (d) => {
    const word = wordOf(d);
    return {
      saw: sawOf(d),
      checks: [
        ['the ending reaches a decision at all, instead of finishing in silence', endings(d).includes(`#${d.id} ${why}`)],
        ['no review was filed, so nothing was paid for one', countOf(d.seen, (e) => e.type === 'review.priced') === 0],
        ['it is never taken: nothing independent read the change', !merged(d)],
        ['the loop says it has handed the work back', word.startsWith('handed back — nothing more will happen to this on its own')],
        ['…and why nothing read it, in this ending’s own words', word.includes(reason) && !word.includes('cannot tell')],
        ['…with the door that buys the review it never had', word.includes(`/review ${d.id} buys one`)],
        ['…and the command that lands the work', word.includes(`/merge ${d.id} lands the work`)],
      ],
    };
  });

const theWaivedCloses = (): Promise<Checks & { readonly ok: boolean }> =>
  nothingRead('the judge read the change as its own review', { review: 'on', waived: true }, 'waived', 'not reviewed: the task was sized as trivial, and a trivial change gets no review');

const theDialOffCloses = (): Promise<Checks & { readonly ok: boolean }> =>
  nothingRead('the review dial is off', { review: 'off', waived: false }, 'off', 'nothing read this change: the review dial is off');

/** The two surfaces the closing word has to reach beyond the row, each read from the event the drive saw. */
const wokenBy = (d: Drove): string => {
  const word = closings(d).at(0);
  return word === undefined ? '' : (wakeLine(word) ?? '');
};
const drawnBy = (d: Drove): ReturnType<typeof formOf> => {
  const word = closings(d).at(0);
  return word === undefined ? null : formOf(word);
};

// ── 3. it reaches the developer who walked away ─────────────────────────────────────────────────────────────

const itReachesTheDeveloper = (): Promise<Checks & { readonly ok: boolean }> =>
  drove('what a developer who walked away comes back to', { review: 'off', waived: false }, (d) => {
    const said = wordOf(d);
    const onRow = rowOf(d.b, closings(d).at(0)?.taskId ?? '')?.lastAction ?? '';
    const woken = wokenBy(d);
    const drawn = drawnBy(d);
    return {
      saw: `row.lastAction: ${onRow || '(none)'}\nfront is woken with: ${woken || '(nothing)'}\nthe room draws: ${JSON.stringify(drawn)}`,
      checks: [
        ['the row a re-attaching client seeds from carries it', onRow !== '' && onRow === said],
        ['the front is woken by it, so a walked-away developer is told', woken.includes('handed back')],
        ['the room draws it', drawn !== null],
        ['…in accent, because nothing failed', drawn?.kind === 'pair' && drawn.ink === 'accent'],
      ],
    };
  });

// ── 4. it refuses nothing it should not ─────────────────────────────────────────────────────────────────────

const theTakeStillTakes = (): Promise<Checks & { readonly ok: boolean }> =>
  drove('a clean, independently reviewed task in a repo that declares a check', { review: 'on', waived: false }, async (d) => {
    const landed = await landedIn(d.repo);
    return {
      saw: `merged: ${String(merged(d))} · in the checkout: ${String(landed)}\n${sawOf(d)}`,
      checks: [
        ['work that earned a take is still taken, with no key pressed', merged(d)],
        ['…and reaches the developer’s own checkout', landed],
        ['a take says no closing word: there is nothing standing to say it about', closings(d).length === 0],
        ['and no ending claims nothing read it', endings(d).length === 0],
      ],
    };
  });

// ── 5. the fix round closes the loop ────────────────────────────────────────────────────────────────────────
// The drive's own #6 and #8, whole: the review files its must-fix as one fix, the fix runs and lands, and its
// re-check still finds them. That re-check is the last thing that will happen, so it is where the loop speaks.

/** Two must-fix the reviewer stands by. Neither claims a check fails (`refute.ts` sets that down where the checks
 *  passed) nor names the jail or the host (`refute.ts hostOnly`), so both stand through the fix and its re-check. */
const STANDING: Found = [
  { path: WORK_FILE, line: 1, severity: 'must-fix', claim: 'NaN in either argument is returned as the greatest' },
  { path: WORK_FILE, line: 1, severity: 'must-fix', claim: 'two numeric strings are compared as text, so "9" beats "10"' },
];

/** The fix the review filed against the drive's task, or '' where it filed none. */
const fixOf = (d: Drove): string => d.seen.flatMap((e) => (e.type === 'task.reviewed' && e.taskId === d.id && e.fixTaskId !== '' ? [e.fixTaskId] : [])).at(0) ?? '';

/** Said once, on the task asked for, and only after `fix` landed: a word while the fix ran is the loop ending early. */
const closedAfter = (d: Drove, fix: string): boolean => {
  const said = closings(d);
  const landedAt = d.seen.findIndex((e) => e.type === 'task.done' && e.taskId === fix);
  return said.length === 1 && said[0]?.taskId === d.id && landedAt >= 0 && d.seen.indexOf(said[0]) > landedAt;
};

const theFixRoundCloses = (): Promise<Checks & { readonly ok: boolean }> =>
  drove('a fix round whose re-check still finds the must-fix', { review: 'on', waived: false, found: STANDING }, (d) => {
    const fix = fixOf(d);
    const word = wordOf(d);
    const woken = wokenBy(d);
    const drawn = drawnBy(d);
    return {
      saw: `fix: #${fix || '(none filed)'}\n${sawOf(d)}\nfront is woken with: ${woken || '(nothing)'}`,
      checks: [
        ['the review files what it found as a fix task', fix !== ''],
        ['one closing word, on the task asked for, and only after the fix has landed', closedAfter(d, fix)],
        ['the loop says it has handed the work back', word.startsWith('handed back — nothing more will happen to this on its own')],
        ['…that the fix and its re-check still find both', word.includes(`2 must-fix still stand after fix #${fix} and its re-check`)],
        ['…where they are, and the one merge that lands the work with the fix on it', word.includes(`/report ${d.id} has them`) && word.includes(`/merge ${fix} lands the work`)],
        ['it is never taken: must-fix stand against it', !merged(d)],
        ['the row carries the same sentence', rowOf(d.b, d.id)?.lastAction === word],
        ['the front is woken with it whole, the id leading once', woken === `#${d.id}: ${word}`],
        ['the room draws it on the task, in accent', drawn?.kind === 'pair' && drawn.ink === 'accent' && drawn.verb === `#${d.id}`],
      ],
    };
  });

await runEval<Checks>({
  id: 'e140',
  casesPath: 'src/evals/sets/e140.jsonl',
  defaultLimit: 5,
  columns: [OK_COLUMN, { key: 'checks', label: 'accept lines held', align: 'right' }],
  footer: 'gate: the two endings that produce no review at all — a waived review and an off dial — hand the work back in one sentence naming why nothing read it, the review it never had and the command that lands it; a fix round whose re-check still finds the must-fix hands it back once, naming the fix; work that earned a take is still taken and says nothing',
  run: async () => [
    await caseGroup('e140', 'nothing-read', [
      ['e140-01 the judge waived the review', theWaivedCloses],
      ['e140-02 the review dial is off', theDialOffCloses],
      ['e140-03 it reaches the developer', itReachesTheDeveloper],
      ['e140-04 the take still takes', theTakeStillTakes],
    ]),
    await caseGroup('e140', 'fix-round', [['e140-05 the fix round closes the loop', theFixRoundCloses]]),
  ],
});
