// Checks keeps the verifier's words, not a second verdict. Live and replayed events use the same cache.
import { z } from 'zod';
import { stampedSchema, type Stamped } from '../core/events.js';
import { err, ok, type Result } from '../core/result.js';
import { CHECK_MARK, checkStatus, type CheckStatus } from '../core/check-mark.js';
import { keptMissOf } from '../core/words.js';
import { keptOnCheck, madeIn, madeShort, type MadeHeld } from '../core/made.js';
import { executionLines, loadedRunOf, ranPastTime } from '../core/check-words.js';
import { clipWords } from './paint/lay.js';
import { c, type Cell, type Ink } from './paint/model.js';
import { redSaid } from './proved.js';

export { CHECK_MARK, checkStatus, type CheckStatus };
export type Verified = Extract<Stamped, { type: 'task.verified' }>;
/** The events that say how a task's checks stand: its own runs, and each merge, which runs them again on the merged tree. */
export const CHECK_EVENTS = ['task.verified', 'merge.red', 'task.merged'] as const;
export type CheckEvent = Extract<Stamped, { type: (typeof CHECK_EVENTS)[number] }>;
type RedMerge = Extract<Stamped, { type: 'merge.red' }>;
const isCheckEvent = (e: Stamped): e is CheckEvent => CHECK_EVENTS.some((type) => type === e.type);
export type Verification = {
  readonly verdict: Verified | null;
  /** The recorded verdict seqs, once each, so replay and an in-flight read cannot count a run twice. */
  readonly seqs: readonly number[];
  /** The newest merge, held back or landed. */
  readonly merge?: Exclude<CheckEvent, Verified>;
  readonly loaded?: true;
  readonly error?: string;
};
export type Verifications = Readonly<Record<string, Verification>>;
export type VerifiedCheck = Verified['checks'][number];
const EMPTY: Verification = { verdict: null, seqs: [] };

/** The merge the checks held back, while no later run or landing has replaced that result. */
export const redMergeOf = (held: Verification | undefined): RedMerge | null =>
  held?.merge?.type === 'merge.red' && held.merge.seq > (held.verdict?.seq ?? -Infinity) ? held.merge : null;
/** The same, as a line of checks. */
export const redMergeSaid = (held: Verification | undefined): string => {
  const red = redMergeOf(held);
  return red === null ? '' : `${CHECK_MARK.fail} ${redSaid(red)}`;
};

/** How the evidence under a row's words starts: the board's detail and Changes' head find it by this (`evidenceSplit`). */
const CHECKS_LEAD = 'checks  ';
/** How the line of the checks the task's own `.briefy.json` added starts, under the project's: apart, and marked as the
 *  task's own, so `✓ render-short` never reads as one of the project's (the read of the second build). */
const OWN_LEAD = 'the task’s own  ';
/** How the branch's own result starts, under a merge that was red. */
const BRANCH_LEAD = 'on its branch  ';
/** The passes named one by one; more than these are said as a count. A check's name, cut to this. */
const NAMED_PASSES = 3;
const NAME_CHARS = 24;

/** The runner's own count, where this row is that run's. */
const countSaid = (check: VerifiedCheck, status: CheckStatus): string => {
  const run = status === 'not run' ? null : loadedRunOf(check.evidence);
  if (run === null) return '';
  if (run.failed === 0) return `${String(run.passed)} passed`;
  // A pass on a second run keeps the red run's words, whose counts are not this pass's.
  return status === 'noted' ? '' : `${String(run.failed)} failed, ${String(run.passed)} passed`;
};
/** What stands after its name. */
const howSaid = (check: VerifiedCheck, status: CheckStatus, ran: readonly string[]): string => {
  if (status === 'not run') return 'not run';
  if (ranPastTime(check.evidence)) return 'ran past its time';
  return [...ran, status === 'noted' ? 'noted' : ''].filter((part) => part !== '').join(', ');
};

/** One check in the tab's own mark and its runner's own count: `✓ test 11 passed`, `✗ test 2 failed, 9 passed`,
 *  `○ lint not run`, `△ summary noted`; a check that only exits says its name alone. */
const checkSaid = (check: VerifiedCheck): string => {
  const status = checkStatus(check);
  const counted = countSaid(check, status);
  // A file refused is said in its own numbers: the reason is the whole of what a reader needs of that check.
  const missed = status === 'fail' ? keptMissOf(check.name, check.evidence) ?? '' : '';
  const how = howSaid(check, status, [counted, keptOnCheck(check), missed]);
  // A name on one line: a task's own check is named by its worker, line breaks and control characters and all.
  return [CHECK_MARK[status], clipWords(check.name.replace(/[\s\p{Cc}]+/gu, ' ').trim(), NAME_CHARS), how].filter((part) => part !== '').join(' ');
};

/** **What a task's checks said, in one line** (the owner, 2026-11-27: "check what would be best here"). Under a
 *  finished task's summary stood three lists — tests run, setup failed, left out — that only a review's own proof test
 *  fills (`review-check.ts`), so an ordinary task read `none recorded` three times and nothing said whether its checks
 *  passed. The line answers that: what failed first, then what has a note, what did not run, then what passed — a run that counted its
 *  tests by name, the other passes past three as a count. '' before any verdict; a verdict with no check says so,
 *  since nothing then stood behind the change. The checks the task's own `.briefy.json` added are on a line of their
 *  own under it (`OWN_LEAD`), each by its mark, its name and what it kept, never among the project's. */
export const checksLine = (verdict: Verified | null | undefined, lead = CHECKS_LEAD): string => {
  if (verdict === null || verdict === undefined) return '';
  const own = verdict.own ?? [];
  return [`${lead}${checksSaid(verdict.checks)}`, ...(own.length === 0 ? [] : [`${OWN_LEAD}${own.map(checkSaid).join(' · ')}`])].join('\n');
};

/** The same line's words, without the lead the board finds it by: what the report's **Checks** says (walk 2,
 *  2026-11-28: a clean task's `/report` said nothing of the checks the board showed passing). */
export const checksSaid = (checks: readonly VerifiedCheck[]): string => {
  const by = (status: CheckStatus): readonly VerifiedCheck[] => checks.filter((check) => checkStatus(check) === status);
  // A pass that counted its tests is always named: `test 11 passed` is the number a reader wants, and on the first
  // real task the line read `7 checks passed` and hid it (seen live, 2026-11-27).
  // So is a pass that kept a file: the file is what the task was for.
  const counted = by('ok').filter((check) => loadedRunOf(check.evidence) !== null || keptOnCheck(check) !== '');
  const plain = by('ok').filter((check) => !counted.includes(check));
  const named = [...by('fail'), ...by('noted'), ...by('not run'), ...counted].map(checkSaid);
  // Short, since a 40-column pane holds it beside a counted run: the mark already says they passed. **A count says where
  // its names are** (first-time walk, 2026-11-28): "✓ 6 others" named nothing, and `/checks` lists the repo's declared
  // checks, not Briefy's own (brief, committed, summary…) — the Checks tab lists every one of them.
  const many = `${CHECK_MARK.ok} ${named.length === 0 ? `all ${String(plain.length)} passed` : `${String(plain.length)} more`} in Checks`;
  const said = [...named, ...(plain.length > NAMED_PASSES ? [many] : plain.map(checkSaid))];
  return said.length === 0 ? `${CHECK_MARK['not run']} none ran` : said.join(' · ');
};

/** The evidence under a task row's words: the checks' line, then the lists a proof run recorded, where it did — and
 *  where the person has what it made, in the record's short form (`core/made.ts madeShort`: `draft in your folder`). */
export const executionFor = (held: Verifications | undefined, taskId: string, made?: MadeHeld): string => {
  const verdict = held?.[taskId]?.verdict;
  const red = redMergeSaid(held?.[taskId]);
  const checks = red === '' ? [checksLine(verdict)] : [`${CHECKS_LEAD}${red}`, checksLine(verdict, BRANCH_LEAD)];
  return [...checks, executionLines(verdict?.checks ?? []).join(' · '), madeShort(madeIn(made, taskId))].filter((line) => line !== '').join('\n');
};

/** An evidence line as cells: each check's mark in the ink the Checks tab gives it, so a red `✗` under a summary is
 *  seen before the words are read; the words stay quiet. */
const MARK_INK: Readonly<Record<string, Ink>> = { [CHECK_MARK.ok]: 'ok', [CHECK_MARK.fail]: 'fail', [CHECK_MARK.noted]: 'warn', [CHECK_MARK['not run']]: 't4' };
export const evidenceCells = (line: string): readonly Cell[] =>
  line.split(/([✓✗△○])/u).filter((part) => part !== '').map((part) => c(MARK_INK[part] ?? 't3', part));

/** A row's body as its words and the evidence lines under them (`board-model.ts bodyOf` joins them). */
export const evidenceSplit = (body: string): { readonly said: string; readonly evidence: readonly string[] } => {
  const at = body.lastIndexOf(`\n${CHECKS_LEAD}`);
  return at < 0 ? { said: body, evidence: [] } : { said: body.slice(0, at), evidence: body.slice(at + 1).split('\n') };
};

const addVerdict = (was: Verification = EMPTY, e: Verified): Verification => {
  if (was.seqs.includes(e.seq)) return was;
  const verdict = was.verdict;
  return {
    verdict: verdict !== null && verdict.seq > e.seq ? verdict : e,
    seqs: [...was.seqs, e.seq],
    ...(was.merge === undefined ? {} : { merge: was.merge }),
    ...(was.loaded === true ? { loaded: true } : {}),
  };
};
const addEvent = (was: Verification = EMPTY, e: CheckEvent): Verification => {
  if (e.type === 'task.verified') return addVerdict(was, e);
  return was.merge !== undefined && was.merge.seq >= e.seq ? was : { ...was, merge: e };
};

/** The socket and attach replay already carry these events; keep the evidence when they arrive. */
export const verificationAfter = (held: Verifications, e: Stamped): Verifications => {
  if (!isCheckEvent(e)) return held;
  const next = addEvent(held[e.taskId], e);
  return next === held[e.taskId] ? held : { ...held, [e.taskId]: next };
};

/** A refreshed attach tail supplements the complete history already held for this folder. */
export const verificationKept = (before: Verifications, now: Verifications = {}): Verifications => {
  const kept = { ...before };
  for (const [id, next] of Object.entries(now)) {
    const was = kept[id];
    if (was === undefined) { kept[id] = next; continue; }
    const joined = [next.verdict, next.merge].reduce<Verification>((all, e) => (e === null || e === undefined ? all : addEvent(all, e)), was);
    const loaded = was.loaded === true || next.loaded === true;
    const error = next.error ?? (loaded ? undefined : joined.error);
    kept[id] = {
      verdict: joined.verdict,
      seqs: [...new Set([...joined.seqs, ...next.seqs])],
      ...(joined.merge === undefined ? {} : { merge: joined.merge }),
      ...(loaded ? { loaded: true } : {}),
      ...(error === undefined ? {} : { error }),
    };
  }
  return kept;
};

const historySchema = z.array(stampedSchema);

/** A filtered task.events page, validated once before crossing into the renderer's cache. */
export const verificationPage = (taskId: string, raw: unknown): Result<readonly CheckEvent[], string> => {
  const parsed = historySchema.safeParse(raw);
  if (!parsed.success) return err('invalid verification history');
  const events = parsed.data.filter((e): e is CheckEvent => isCheckEvent(e) && e.taskId === taskId);
  return events.length === parsed.data.length ? ok(events) : err('invalid verification history');
};

/** Merge the complete history with any events that arrived live while it was read. */
export const verificationRead = (was: Verification | undefined, taskId: string, raw: unknown): Result<Verification, string> => {
  const parsed = verificationPage(taskId, raw);
  if (!parsed.ok) return parsed;
  let held: Verification = { verdict: was?.verdict ?? null, seqs: was?.seqs ?? [], ...(was?.merge === undefined ? {} : { merge: was.merge }), loaded: true };
  for (const event of parsed.value) held = addEvent(held, event);
  return ok(held);
};
