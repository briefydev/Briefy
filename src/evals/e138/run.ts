// E138 — **a review that could not run is not a review that found nothing** (2026-09-22 drive, row 4).
//
// The drive: task #10 was filed to review #7, the managed sandbox refused it every read, and it reported exactly
// that — *"Review could not be completed because the managed sandbox rejected all repository reads and test
// execution before Git or npm could start"*, confidence 0, no findings, two of its own criteria ticked ✗ with
// `sandbox_apply: Operation not permitted` as their evidence. Its row was stored **`done`**, and the verdict it
// filed on #7 read `blockers: 0 · blocking: 0 · findings: []` (seq 1390) — "reviewed, nothing found" on every
// screen, and the exact input `disposition.ts` merges on under full-auto. Four more rows like it sit in the
// owner's own home: a blocked review has been stored as a clean one five times.
//
// So this eval files a **real review through the real door** on a real repo, with a reviewer that reports what
// those five reported, and reads what a developer would read afterwards: the review's own row, the verdict (or
// the absence of one), what the reviewed task is told, and what `/review` answers next. The last case is the
// one that keeps the rest honest — a reviewer that *did* read the change still lands its verdict, findings or
// none of them, because a gate that refuses honest work is not a gate, it is a wall.
import { disposeOf } from '../../harness/disposition.js';
import { reviewOnRecord } from '../../harness/findings.js';
import { turnText } from '../../harness/fixture.js';
import { fakeDone } from '../../harness/completion-fixture.js';
import type { Booted } from '../../harness/booted.js';
import type { Stamped } from '../../core/events.js';
import type { WorkerAdapter, WorkerEvent } from '../../workers/adapter.js';
import { branchedRepo, BRANCHED } from '../../workers/fixture.js';
import { adapterOf, bootScripted, caseGroup, countOf, droveOn, observed, OK_COLUMN, rowOf, runEval, untilQuiet, type Checks, type Saw } from '../kit.js';

const LINE = 'add remove(id)';
const SETTLE_MS = 200;
const DENIED = 'sandbox_apply: Operation not permitted';
/** What the five blocked reviews on this machine reported, to the field: no findings, no confidence, and the
 *  sandbox's own error as the evidence against their own acceptance line. */
const BLOCKED: WorkerEvent = {
  type: 'output',
  output: {
    kind: 'report',
    summary: 'Review could not be completed because the managed sandbox rejected all repository reads and test execution before Git or npm could start.',
    changes: [],
    decisions: ['Changed nothing and committed nothing.'],
    open_questions: ['Rerun the review with working read access to the checkout.'],
    lessons: [],
    confidence: 0,
    done_when: [{ criterion: 'Read the diff and all touched files', met: false, evidence: `\`git\` could not start: \`${DENIED}\`.` }],
    findings: [],
  },
};
/** A reviewer that read the change and says so — one nit, the shape seventeen of the twenty-two on record have. */
const READ: WorkerEvent = {
  type: 'output',
  output: {
    kind: 'report',
    summary: 'Read the diff against the spec; one nit.',
    changes: [],
    decisions: [],
    open_questions: [],
    lessons: [],
    confidence: 0.93,
    done_when: [{ criterion: 'findings listed with file and line', met: true, evidence: 'one, below' }],
    findings: [{ path: 'README.md', line: 2, severity: 'nit', claim: 'the sentence repeats the line above it' }],
  },
};

type Drove = { readonly b: Booted; readonly seen: readonly Stamped[]; readonly id: string; readonly reviewId: string; readonly answer: string };
type Held = Checks & { readonly ok: boolean };

const reviewerOf = (report: WorkerEvent): WorkerAdapter =>
  adapterOf(
    () =>
      async function* send(): AsyncGenerator<WorkerEvent> {
        yield await Promise.resolve(report);
      },
  );

/** A finished task on a branch that diffs, and a review of it filed the way a developer files one — `/review N`
 *  typed at the front, the loop's own door (`boot.ts`), down to a real worker in a real worktree and through the
 *  real gate. Nothing about the ending is scripted: the row it leaves is what the harness decided. */
const drive = async (report: WorkerEvent): Promise<Drove> => {
  const { repo, base } = await branchedRepo(BRANCHED);
  const { b, seen } = observed(await bootScripted(reviewerOf(report), repo));
  const filed = b.store.addTask(LINE, 'implement');
  if (!filed.ok) throw filed.error;
  const id = filed.value;
  const finished = fakeDone(b.store, id, { branch: BRANCHED.branch, base, worktree: repo, summary: 'done: added it', adapter: 'vendor-cli', model: 'model-a' });
  if (!finished.ok) throw finished.error;
  const answer = turnText(await b.front.run(`/review ${id}`));
  const reviewRow = () => {
    const rows = b.store.tasks();
    return (rows.ok ? rows.value : []).find((r) => r.reviewOf === id);
  };
  // Quiet is not ended: four evals wide, the worktree's git outlasts SETTLE_MS and the row still reads `queued`.
  const ended = (): boolean => ['done', 'failed'].includes(reviewRow()?.state ?? '');
  if (!ended()) await untilQuiet(b.bus, SETTLE_MS, ended);
  const review = reviewRow();
  return { b, seen, id, reviewId: review?.id ?? '', answer };
};

/** One case, whole: its own boot on the reviewer this case is about, and the boot stopped after it. */
const drove = (label: string, report: WorkerEvent, run: (d: Drove) => Saw): Promise<Held> => droveOn(label, () => drive(report), run);

const verdicts = (d: Drove): readonly Extract<Stamped, { type: 'task.reviewed' }>[] => d.seen.filter((e): e is Extract<Stamped, { type: 'task.reviewed' }> => e.type === 'task.reviewed');
/** A row as the store holds it, with the two fields these cases read never undefined. */
const stateOf = (d: Drove, taskId: string): string => rowOf(d.b, taskId)?.state ?? '(no row)';
const summaryOf = (d: Drove, taskId: string): string => rowOf(d.b, taskId)?.summary ?? '';
/** Every check the gate refused, over every round it ran. */
const refusedIn = (d: Drove): readonly { readonly name: string; readonly evidence: string }[] => d.seen.flatMap((e) => (e.type === 'task.verified' ? e.checks.filter((c) => !c.ok) : []));
const alerts = (d: Drove): readonly string[] => d.seen.flatMap((e) => (e.type === 'task.alert' && e.taskId === d.id ? [e.detail] : []));

// ── 1. the review's own row ─────────────────────────────────────────────────────────────────────────────────

const theRowSaysIt = (): Promise<Held> =>
  drove('the review that could not read', BLOCKED, (d) => {
    const refused = refusedIn(d);
    return {
      saw: `review row #${d.reviewId}: ${stateOf(d, d.reviewId)} · ${summaryOf(d, d.reviewId)}\nrefused: ${refused.map((c) => `${c.name} — ${c.evidence}`).join('\n         ') || '(nothing)'}`,
      checks: [
        ['the review the sandbox blocked does not read `done`', stateOf(d, d.reviewId) !== 'done'],
        ['…it failed, which is what a task nobody could do reads as', stateOf(d, d.reviewId) === 'failed'],
        ['the gate is what refused it, by name', summaryOf(d, d.reviewId).includes('verifier: read the change failed')],
        ['…on the reviewer’s own evidence, not on a guess about sandboxes', refused.some((c) => c.name === 'read the change' && c.evidence.includes(DENIED))],
        ['and the task it was reading is untouched by its failure', stateOf(d, d.id) === 'done'],
      ],
    };
  });

// ── 2. no verdict is invented from it ───────────────────────────────────────────────────────────────────────

const noVerdict = (): Promise<Held> =>
  drove('what the reviewed task is left with', BLOCKED, (d) => {
    // The verdict the drive filed, put to the policy that reads it: `blocking: 0` from a review that read
    // nothing is a merge into the developer's own checkout, which is why none may be filed.
    const wouldMerge = disposeOf({ profile: 'full-auto', state: 'done', blocking: 0, wroteIt: ['vendor-cli:model-a'], reviewedBy: 'other-cli:model-b', declaredChecks: 1, goalId: null });
    return {
      saw: `task.reviewed: ${String(verdicts(d).length)}\nreview_findings: ${JSON.stringify(rowOf(d.b, d.id)?.reviewFindings ?? '')}\nsaid to #${d.id}: ${alerts(d).join('\n           ') || '(nothing)'}\nthat verdict under full-auto: take=${String(wouldMerge.take)} — ${wouldMerge.why}`,
      checks: [
        ['no verdict is filed for a review that read nothing', verdicts(d).length === 0],
        ['…and nothing is written where a verdict would be read back from', (rowOf(d.b, d.id)?.reviewFindings ?? '') === ''],
        ['the task hears that nobody read it, on its own row', alerts(d).some((a) => a.includes(`review: task #${d.reviewId} did not read the change`))],
        ['…and why, naming the ending it had — the gate refused the reading, twice', alerts(d).some((a) => a.includes('— verifier: read the change failed'))],
        ['…with the door back', alerts(d).some((a) => a.includes(`/review ${d.id} again`))],
        ['and the verdict this replaces is one full-auto merges on — the reason none may be filed', wouldMerge.take],
      ],
    };
  });

// ── 3. what `/review` says next ─────────────────────────────────────────────────────────────────────────────

const theDoorIsOpen = (): Promise<Held> =>
  drove('/review N, afterwards', BLOCKED, (d) => {
    const record = reviewOnRecord(d.b.store, d.id);
    return {
      saw: `record: ${record ?? '(none)'}\nwhat the door answered: ${d.answer}`,
      checks: [
        ['a blocked review is no review on record', record === null],
        ['…so nothing says it was reviewed and nothing was found', !(record ?? '').includes('nothing was found')],
        ['and the door that files one is still the door', d.answer.includes(`reviews #${d.id}`)],
      ],
    };
  });

// ── 4. the honest review still lands ────────────────────────────────────────────────────────────────────────

const theReadReviewLands = (): Promise<Held> =>
  drove('the review that did read the change', READ, (d) => {
    const said = verdicts(d).at(0);
    const record = reviewOnRecord(d.b.store, d.id) ?? '';
    return {
      saw: `review row #${d.reviewId}: ${stateOf(d, d.reviewId)}\nverdict: ${JSON.stringify(said?.findings ?? [])}\nrecord: ${record}`,
      checks: [
        ['a review that read the change is done', stateOf(d, d.reviewId) === 'done'],
        ['…its verdict is filed', said?.taskId === d.id && said.findings.length === 1],
        ['…and read back off the record afterwards', record.includes('nit README.md:2')],
        ['nothing tells this task nobody read it', countOf(d.seen, (e) => e.type === 'task.alert' && e.detail.includes('did not read the change')) === 0],
      ],
    };
  });

await runEval<Checks>({
  id: 'e138',
  casesPath: 'src/evals/sets/e138.jsonl',
  defaultLimit: 4,
  columns: [OK_COLUMN, { key: 'checks', label: 'accept lines held', align: 'right' }],
  footer: 'gate: a review whose own report says it could not read the change fails at the gate, files no verdict, tells the task it was meant to read, and leaves `/review` a door — while a review that did read still lands its verdict',
  run: async () => [
    await caseGroup('e138', 'review-blocked', [
      ['e138-01 the review’s own row', theRowSaysIt],
      ['e138-02 no verdict is invented from it', noVerdict],
      ['e138-03 what /review says next', theDoorIsOpen],
      ['e138-04 the review that did read the change', theReadReviewLands],
    ]),
  ],
});
