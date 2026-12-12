// User flow: a review finds a must-fix, and the front, /review and /report all say so before anyone merges.
// E129 — **a must-fix finding reaches the developer** (T57).
//
// The drive, 2026-09-21: the reviewer found four `must-fix` on task #1 — the first of them that the diff had
// changed `slugify`'s behaviour against the spec's own *Out of scope: implementation changes*. Every surface
// then said there was nothing to read. The front: *"Review of #1 clean, 0 blockers — merge 1 to land it."*
// `/review 1`: `0 must-fix`. `/report 1`: no finding. A trusting developer landed it.
//
// Three defects, one shape: the verdict counted `severity === 'blocker'` alone, a one-call review's findings
// were stored on no row, and the merge never mentioned them. This eval drives a real one-call review — a real
// repo, a real diff read through git, a scripted reviewer session answering with one `must-fix` and one `nit` — and asks
// the four surfaces the drive asked, plus the merge the drive ended in.
import { createBus, type Stamped } from '../../core/events.js';
import type { Finding } from '../../core/hunks.js';
import type { Result } from '../../core/result.js';
import { branchedRepo, BRANCHED, headSha, until } from '../../workers/fixture.js';
import { bootHarness, filedTask, judgeSaying, reportDone, reportJson } from '../../harness/fixture.js';
import { answering, type Card } from '../../harness/task-fixture.js';
import { findingsOf } from '../../harness/findings.js';
import { wakeLine } from '../../harness/front-wake.js';
import { createReview } from '../../harness/review.js';
import { mergeTask, reportOf } from '../../harness/results.js';
import { withSpec } from '../../harness/spec.js';
import { formOf } from '../../ui/forms.js';
import { caseGroup, held, OK_COLUMN, runEval, write, type Checks } from '../kit.js';

const WAIT_MS = 10_000;
const FILE = 'src/slugify.js';
const AT = 12;
/** What the reviewer answered with: one that blocks, one that does not. */
const FINDINGS = 2;
const CLAIM = 'changed slugify’s behaviour, which the spec put out of scope';

/** Exactly the shape `review-call.ts SHAPE` asks for, so nothing here is friendlier than the real answer: the must-fix
 *  with the check Briefy runs after its one fix round (`round-check.ts`). */
const ANSWER = JSON.stringify({
  findings: [
    { path: FILE, line: AT, severity: 'must-fix', claim: CLAIM, check: { file: 'proof/slugify.test.cjs', content: "require('node:assert').equal(require('../src/slugify.js').slugify('A B'), 'a-b');", run: 'node proof/slugify.test.cjs' } },
    { path: 'README.md', line: 1, severity: 'nit', claim: 'a full stop would read better' },
  ],
});

const SPEC = { size: 'small', files: [FILE], follow: '', outOfScope: ['implementation changes'], acceptance: [{ when: 'a test file is added', shall: 'cover the documented cases' }], omissions: [], interfaces: [], notes: [], assumptions: [], answers: [], dropped: [], testsFirst: true } as const;

type Verdict = Extract<Stamped, { readonly type: 'task.reviewed' }>;
type Drove = { readonly h: ReturnType<typeof bootHarness>; readonly id: string; readonly repo: string; readonly started: readonly string[] };

/** A finished task on a real branch, reviewed in one call by a model that did not write it. */
const drive = async (): Promise<Drove> => {
  const h = bootHarness();
  const { repo, base } = await branchedRepo(BRANCHED);
  const id = filedTask(h, withSpec('add a test file for slugify', { ...SPEC }), { branch: 'briefy/task-1', base, state: 'done', adapter: 'vendor-cli', model: 'model-a', summary: 'done: added it', repo, report: reportJson([FILE]) });
  const started: string[] = [];
  // The call is a bounded job in a reviewer's session (`review-session.ts reviewerAsk`): its worker reports the answer.
  const answer = (taskId: string): void => {
    h.store.updateTask(taskId, { adapter: 'review-cli', model: 'model-b', report: JSON.stringify({ kind: 'report', summary: 'reviewed', notes: ANSWER }) });
    reportDone(h, taskId);
  };
  const review = createReview({ store: h.store, bus: h.bus, repo, saved: 'on', save: () => Promise.resolve(), start: (taskId, brief, mode) => { if (mode === 'review') answer(taskId); else started.push(brief); }, reviewerFor: () => 'review-cli:model-b', judge: judgeSaying({ depth: 'one-call' }).judge });
  h.bus.emit({ type: 'task.done', taskId: id, summary: 'done: added it', confidence: 1, workerId: 'w', kept: { facts: 0, decisions: 0 }, branch: 'briefy/task-1', firstDone: false, reviewOf: null });
  await until(() => h.seen.some((e) => e.type === 'task.reviewed'), WAIT_MS);
  review.stop();
  return { h, id, repo, started };
};

const verdictOf = (d: Drove): Verdict | null => {
  const said = d.h.seen.find((e) => e.type === 'task.reviewed');
  return said?.type === 'task.reviewed' ? said : null;
};

/** The cockpit row's result cell, '' where the event draws no row at all. */
const rowOf = (v: Verdict): string => {
  const line = formOf(v);
  return line?.kind === 'pair' ? line.result : '';
};

const reportIn = (d: Drove): string => {
  const printed = reportOf(d.h.store, d.id);
  return printed.ok ? printed.value : printed.error;
};

/** The one line the front is woken with. Its whole job here is to be neither "clean" nor "0 blockers". */
const frontSays = (front: string, id: string, fixTaskId: string): readonly (readonly [string, boolean])[] => [
  ['the front names the count and where to read them', front === `review of #${id}: 1 must-fix — /review ${id} reads them · fix task #${fixTaskId} filed`],
  ['…and never says clean while one stands', !front.includes('clean') && !front.includes('0 blocker')],
];

/** `/review N` (the pane's own list) and `/report N`, which both read empty through the whole drive. */
const commandsSay = (found: readonly Finding[], report: string): readonly (readonly [string, boolean])[] => [
  ['/review reads the list a one-call review left', found.length === FINDINGS && found[0]?.claim === CLAIM],
  ['/report names it, under the review’s own heading', report.includes('the review found') && report.includes(`must-fix ${FILE}:${String(AT)}`)],
];

const reaches = async (): Promise<Checks & { readonly ok: boolean }> => {
  const d = await drive();
  const v = verdictOf(d);
  if (v === null) return held([['a one-call review said a verdict at all', false]]);
  const front = wakeLine(v) ?? '';
  const found = findingsOf(d.h.store, d.id);
  write(`  front: ${front}\n  row: ${rowOf(v)}\n  /review: ${found.map((f) => `${f.severity} ${f.path}:${String(f.line)}`).join(' · ')}`);
  return held([
    ['the verdict counts the must-fix, and the nit is not one', v.blocking === 1 && v.findings.length === FINDINGS],
    ['one fix task takes it, as a blocker’s would', v.blockers === 1 && v.fixTaskId !== '' && d.started.length === 1],
    ...frontSays(front, d.id, v.fixTaskId),
    ['the cockpit row says it too', rowOf(v).startsWith('1 must-fix')],
    ...commandsSay(found, reportIn(d)),
  ]);
};

/** A refusal's words — or `MERGED`, which a person's `/merge` over a standing must-fix must never see unasked. */
const refusal = (r: Result<string, string>): string => (r.ok ? 'MERGED' : r.error);

const stateOf = (d: Drove): string => {
  const rows = d.h.store.tasks();
  return (rows.ok ? rows.value.find((r) => r.id === d.id)?.state : '') ?? '';
};

const NO_CARD: Card = { text: '', options: [], costs: {} };

/** The drive, with the fix its review filed set to `state`: queued as the review left it, or dropped or failed. */
const fixedTo = async (state: string): Promise<Drove & { readonly fix: string }> => {
  const d = await drive();
  const fix = verdictOf(d)?.fixTaskId ?? '';
  if (state !== 'queued') d.h.store.updateTask(fix, { state });
  return { ...d, fix };
};

/** A typed `/merge` answered `leave it`, then the unattended one: what each said, every card raised, whether the typed
 *  one left the task done and unlanded, and whether the checkout's branch moved by the end. */
const bothMerges = async (d: Drove): Promise<{ readonly typed: string; readonly unattended: string; readonly cards: readonly Card[]; readonly left: boolean; readonly landed: boolean }> => {
  const before = headSha(d.repo);
  const { asker, bus, cards } = answering('leave it');
  const typed = refusal(await mergeTask({ store: d.h.store, bus, asker }, d.repo, d.id));
  const left = headSha(d.repo) === before && stateOf(d) === 'done';
  const unattended = refusal(await mergeTask({ store: d.h.store, bus: createBus(), asker }, d.repo, d.id, { auto: true }));
  write(`  typed: ${typed}\n  unattended: ${unattended}\n  cards: ${String(cards.length)} · after: state ${stateOf(d)}`);
  return { typed, unattended, cards, left, landed: headSha(d.repo) !== before };
};

/** The fix is still queued (#346, S117): both merges are sent to it — no card, nothing landed — and the redirect
 *  names the must-fix it waits on and where it is, so nobody has to open `/review` to learn why. */
const queued = async (): Promise<Checks & { readonly ok: boolean }> => {
  const d = await fixedTo('queued');
  const m = await bothMerges(d);
  const redirect = `task #${d.id} has must-fix fix #${d.fix} still queued against its 1 must-fix at ${FILE}:${String(AT)} — /merge ${d.fix} once it is done`;
  return held([
    ['a typed merge is sent to the queued fix, naming the must-fix and where it is', m.typed.startsWith(redirect)],
    ['…and so is the unattended one', m.unattended.startsWith(redirect)],
    ['neither raises a card or lands anything, and the task stays done', m.cards.length === 0 && !m.landed && stateOf(d) === 'done'],
  ]);
};

/** The drive's ending: `/merge`, on a task with a `must-fix` standing against it and its fix `dropped` or `failed`. The
 *  unattended merge is full-auto's own take, which weighed the must-fix first and carries it as its note
 *  (`merge-wait.ts askCarried`, owner 2026-12-05): it lands with no second card. */
const settled = (state: string) => async (): Promise<Checks & { readonly ok: boolean }> => {
  const d = await fixedTo(state);
  const m = await bothMerges(d);
  const card = m.cards[0] ?? NO_CARD;
  write(`  card: ${card.text}`);
  return held([
    ['the merge card names the must-fix and where it is', card.text.includes('1 must-fix') && card.text.includes(`${FILE}:${String(AT)}`)],
    // The safe answer first, so a bare Enter or `1` leaves the work ready (`harness/merge-card.ts SAFE_FIRST`).
    ['…and offers to leave it or land it anyway, the safe answer first', card.options.join('|') === 'leave it|merge anyway'],
    ['leaving it lands nothing, and the task is still there to take later', m.typed.includes(`/review ${d.id} reads them`) && m.left],
    ['the unattended take lands it without asking again', m.unattended === 'MERGED' && m.landed && m.cards.length === 1],
  ]);
};

await runEval<Checks>({
  id: 'e129',
  casesPath: 'src/evals/sets/e129.jsonl',
  defaultLimit: 1,
  columns: [OK_COLUMN, { key: 'checks', label: 'checks', align: 'right' }],
  footer: 'gate: a one-call review that finds one must-fix is counted by the verdict, said by the front and the cockpit row, read by /review and /report, and said again on the merge card — or, while its fix is queued, on the redirect to it — never "clean"',
  run: async () => [await caseGroup('e129', 'must-fix', [['e129-reaches', reaches], ['e129-queued', queued], ['e129-dropped', settled('dropped')], ['e129-failed', settled('failed')]])],
});
