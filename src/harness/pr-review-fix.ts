// **`@briefy fix` on anyone's PR**. A comment saying so, from someone with a say in the repo, raises one card: the fix
// spends and publishes, and a comment consents to neither. Yes files one fix task on that PR's own head, told the
// review's line comments and the words of the ask; when it lands, its commits are pushed to the PR's branch — Briefy
// opens nothing of its own — and the ask is answered with what changed. A PR from a fork is not Briefy's to push to.
// The task answers to the PR (`reviewOf: pr:<n>`), not to a task of the board, so Briefy's own review, disposition and
// stall watch leave it alone: its ending is this module's.
import { z } from 'zod';
import type { EventBus } from '../core/events.js';
import { briefLine } from '../core/intent.js';
import { fitted } from '../core/fit.js';
import { err, mapOk, ok, type Result } from '../core/result.js';
import { taskIn, taskRows, type Store, type TaskRow } from '../memory/store.js';
import { byPhone, filedAs, isFrom, type Origin } from '../memory/work-origin.js';
import { BY_CUT_PHONE, lastAnswer } from '../memory/phone-cut.js';
import { isOff, unlessCut, whyNot, type Asked, type Off } from '../core/cut-off.js';
import type { StartTask } from '../tools/types.js';
import { ownAnswer, type Asker } from './ask.js';
import { cutHolds, fixOpen } from './merge-wait.js';
import { removedHolds } from '../memory/removed.js';
import type { Gh } from './gh.js';
import { counts, OWN_MARK, restOf, speaker } from './pr-read.js';
import { PROOF_HEADING } from './prove.js';
import { everyPage } from './issues.js';
import { git } from './results.js';
import { pushChecked } from '../workers/landed-secrets.js';
import { mayBriefy } from './own-delivery.js';
import { sayPr, SHORT } from './pr-open.js';

const MENTION = /@briefy\s+fix\b/iu;
const COMMENTS_CHARS = 6000, ASK_CHARS = 600;
const START = 'start', LEAVE = 'leave it';

/** An open PR a teammate may ask a fix on. */
export type Askable = { readonly number: number; readonly title: string; readonly head: string; readonly branch: string; readonly fork: boolean };
type Ask = { readonly id: number; readonly body: string; readonly by: string };

/** One of the PR's lists of comments, each with who said it (`pr-read.ts speaker`). */
const spoken = async (gh: Gh, cwd: string, list: string) => {
  return mapOk(await everyPage(gh, cwd, `repos/{owner}/{repo}/${list}?per_page=100`, z.object({ id: z.number(), body: z.string().default(''), path: z.string().default(''), line: z.number().nullish(), author_association: z.string().default(''), user: z.object({ login: z.string(), type: z.string().default('') }).nullish() })), (value) => value.map((c) => ({ ...c, by: speaker(c.user?.login ?? '', c.user?.type ?? '', c.author_association) })));
};

/** The newest `@briefy fix` from someone with a say in the repo, where Briefy has not answered since. */
const askOn = async (gh: Gh, cwd: string, pr: Askable): Promise<Ask | null> => {
  const said = await spoken(gh, cwd, `issues/${String(pr.number)}/comments`);
  const all = said.ok ? said.value : [];
  // Answered is on GitHub itself — Briefy's own reply after the ask — so a restart never answers an ask twice.
  const answered = Math.max(0, ...all.filter((c) => c.body.includes(OWN_MARK)).map((c) => c.id));
  const ask = all.findLast((c) => c.id > answered && c.by.trusted && MENTION.test(c.body) && !c.body.includes(OWN_MARK) && !c.body.startsWith(PROOF_HEADING));
  return ask === undefined ? null : { id: ask.id, body: ask.body, by: ask.by.author || 'ghost' };
};

/** The proof of this head's review (`prove.ts`), if one was posted: its tests, which the fix adds and makes pass. */
const proofOf = async (gh: Gh, cwd: string, pr: Askable): Promise<string> =>
  (await spoken(gh, cwd, `issues/${String(pr.number)}/comments`).then((said) => (said.ok ? said.value : []))).findLast((c) => counts(c.by) && c.body.startsWith(PROOF_HEADING) && c.body.includes(pr.head.slice(0, SHORT)))?.body ?? '';

/** What the fix is told: the ask, the PR's line comments — the review's, with its suggestions — and the tests that showed
 *  the defects, to keep. Only words that count (`pr-read.ts counts`) are told, and how many were left out. */
const briefOf = async (gh: Gh, cwd: string, pr: Askable, ask: Ask): Promise<string> => {
  const n = String(pr.number), read = await spoken(gh, cwd, `pulls/${n}/comments`), all = read.ok ? read.value : [], told = all.filter((c) => counts(c.by)), left = all.length - told.length;
  const lines = fitted(told.map((c) => `- ${c.path}:${String(c.line)} ${c.body}`).join('\n'), COMMENTS_CHARS, () => `the rest: ${restOf(`pulls/${n}/comments`)}`);
  const proof = fitted(await proofOf(gh, cwd, pr), COMMENTS_CHARS, () => `the rest is the PR's comment that starts "${PROOF_HEADING}": ${restOf(`issues/${n}/comments`)}`);
  const kept = proof === '' ? [] : ['Each must-fix was written as a test and run on this code. Add every test below that failed, at its own path, as written, and make it pass:', proof];
  return briefLine({
    task: [`Fix PR #${String(pr.number)} (${pr.title}) on its own branch, as a teammate asked: "${ask.body.trim()}"`, 'The review on it said:', lines, ...(left === 0 ? [] : [`${String(left)} comment${left === 1 ? '' : 's'} by others left out`]), ...kept].join('\n'),
    constraints: ['fix the cause of what the review and the ask name, wherever in the code it is; change nothing they do not need'],
    doneWhen: ['the fix is committed', 'existing tests still pass', ...(proof === '' ? [] : ['every test the proof showed failing is added and passes'])],
    mode: 'implement',
  });
};

/** The report's first sentence: the teammate reads what changed, not the worker's notes on its own sandbox. */
const HEADLINE_CHARS = 240;
const headline = (summary: string): string => {
  const first = (/^.+?[.!?](?=\s|$)/su.exec(summary.trim())?.[0] ?? summary.trim()).slice(0, HEADLINE_CHARS);
  return first === '' ? '.' : ` — ${first}`;
};

export type ReviewFixes = { readonly look: (pr: Askable) => Promise<void>; readonly stop: () => void };

/** Asks read on each look, each put to the user; each fix they start, when it lands, pushed to its PR and answered. */
export const reviewFixes = (d: { readonly gh: Gh; readonly cwd: string; readonly repo: string; readonly store: Store; readonly bus: EventBus; readonly start: StartTask; readonly asker: Pick<Asker, 'ask'>; /** The PR as it stands now, null where it is not open: a card may wait long past the look that raised it. */ readonly open: (number: number) => Promise<Askable | null>; /** The model a fix starts on; '' where none is known yet. */ readonly worker?: () => string }): ReviewFixes => {
  // A fix is filed only on a yes, so one still open from before a restart keeps it; its PR's branch is read as it lands.
  const filed = taskRows(d.store).filter((r) => isFrom(r, 'pr-review') && r.origin?.ref.includes('#') === true);
  const taken = new Set(filed.map((r) => r.origin?.ref)), fixing = new Map(filed.filter(fixOpen).map((r) => [r.id, '']));
  const cards = new Map<number, { readonly ref: string; readonly stop: AbortController }>();
  const refOf = (pr: Askable, ask: Ask): string => `pr:${String(pr.number)}#issuecomment-${String(ask.id)}`;
  const cardOf = (ref: string): string => `fix-ask:${encodeURIComponent(d.repo)}:${ref}`;
  const answer = async (number: number, text: string): Promise<void> => {
    await d.gh(d.cwd, ['pr', 'comment', String(number), '--body', `${text} ${OWN_MARK}`]);
  };
  const say = (detail: string): void => { d.bus.emit({ type: 'task.alert', taskId: '', kind: 'declared', detail }); };
  /** The user's word on an ask, kept under its card's own name: a restart asks only what nobody answered, and what a phone's yes had not filed. */
  const wordOn = (ref: string): string | undefined => lastAnswer(d.store, cardOf(ref), (e) => ownAnswer(e.answer) && !(e.phone === true && e.answer === START))?.answer;
  const phoned = (ref: string): boolean => lastAnswer(d.store, cardOf(ref), (e) => ownAnswer(e.answer))?.phone === true;
  const whenOpen = (ref: string): string => (phoned(ref) ? 'is asked again' : 'starts');
  const file = async (pr: Askable, ask: Ask, { off }: Asked = {}): Promise<void> => {
    const ref = refOf(pr, ask);
    if (taken.has(ref)) return;
    taken.add(ref);
    await git(d.cwd, ['fetch', '--quiet', 'origin', pr.branch]);
    const brief = await briefOf(d.gh, d.cwd, pr, ask);
    if (isOff(off)) {
      taken.delete(ref);
      say(`PR #${String(pr.number)}: the fix @${ask.by} asked for has not started — the phone that said yes was cut off`);
      return;
    }
    const origin: Origin = { kind: 'pr-review', ref };
    const made = d.store.addTaskFrom(phoned(ref) ? byPhone(origin) : origin, brief, 'implement');
    if (!made.ok) { say(`PR #${String(pr.number)}: the fix @${ask.by} asked for could not be filed — ${made.error.message}`); return; }
    d.store.updateTask(made.value, { reviewOf: `pr:${String(pr.number)}` });
    fixing.set(made.value, pr.branch);
    d.bus.emit({ type: 'task.created', taskId: made.value, brief, compiled: null, ...filedAs(taskIn(d.store, made.value)) });
    d.start(made.value, brief, 'implement', { from: pr.head });
    await answer(pr.number, `On it — fixing this on \`${pr.branch}\` as task #${made.value}.`);
  };
  /** One card for a comment, on every dial: a comment on GitHub never spends or publishes on its own word. */
  const carded = async (pr: Askable, ask: Ask, signal: AbortSignal): Promise<void> => {
    const ref = refOf(pr, ask), model = d.worker?.() ?? '', by: Asked = {};
    const words = fitted(ask.body.trim(), ASK_CHARS, () => `the rest: gh pr view ${String(pr.number)} --comments`);
    const said = await d.asker.ask(`@${ask.by} asks for a fix on PR #${String(pr.number)} (${pr.title}):\n${words}\nStart a task on ${model === '' ? 'your worker model' : model}, then push its commits to ${pr.branch} on origin?`, [START, LEAVE], {
      id: cardOf(ref), kind: 'question', kept: true, signal, answeredOff: (off) => { by.off = off; },
      consequences: { [START]: `spends on one task now, and pushes its fix to ${pr.branch} with no second card`, [LEAVE]: 'starts and posts nothing; this comment is not asked about again' },
    });
    if (!ownAnswer(said)) return;
    if (said !== START) { say(`PR #${String(pr.number)}: the fix @${ask.by} asked for — left for you, nothing started`); return; }
    const now = await d.open(pr.number);
    if (now === null) say(`PR #${String(pr.number)}: the fix @${ask.by} asked for has not started — the PR could not be read as open; it ${whenOpen(ref)} once it is`);
    else await file(now, ask, by);
  };
  /** The card counts as up until its answer is acted on, so no look between raises a second one. */
  const raise = async (pr: Askable, ask: Ask): Promise<void> => {
    const ref = refOf(pr, ask), stop = new AbortController();
    cards.get(pr.number)?.stop.abort();
    cards.set(pr.number, { ref, stop });
    try {
      await carded(pr, ask, stop.signal);
    } finally {
      if (cards.get(pr.number)?.ref === ref) cards.delete(pr.number);
    }
  };
  const look = async (pr: Askable): Promise<void> => {
    const ask = await askOn(d.gh, d.cwd, pr);
    if (ask === null) return;
    const ref = refOf(pr, ask);
    if (taken.has(ref) || cards.get(pr.number)?.ref === ref) return;
    if (pr.fork) {
      taken.add(ref);
      await answer(pr.number, `This PR comes from a fork, which Briefy cannot push to — the review's suggestions apply in one click each.`);
      return;
    }
    const word = wordOn(ref);
    if (word === START) await file(pr, ask);
    else if (word === undefined) void raise(pr, ask);
  };
  /** What is left to do by hand with a fix that was not pushed. */
  const byHand = (row: TaskRow, branch: string): string => (branch === '' || row.branch === null ? '' : `: push ${row.branch} to ${branch} on origin`);
  const landed = async (row: TaskRow, number: number, known: string): Promise<void> => {
    const branch = known === '' ? (await d.open(number))?.branch ?? '' : known;
    // The yes on the ask covers this push; the jail's word still stands. A refusal is said on the task; the PR is told only that the fix is held.
    const still: Off = () => {
      if (branch === '') return 'the PR could not be read as open';
      return removedHolds(d.store, row.id) ?? (cutHolds(d.store, row.id) === null ? whyNot(mayBriefy({ unattended: true }, 'push')) : BY_CUT_PHONE);
    };
    const pushed = await unlessCut(still, () => pushTo(d.cwd, row, { branch, still }));
    const held = pushed.ok ? null : still();
    if (held !== null) {
      sayPr(d, row.id, `PR #${String(number)}: fix #${row.id} did not push — ${held} · stopped here, it is yours${byHand(row, branch)}`);
      await answer(number, `The fix (task #${row.id}) is ready and was not pushed${branch === '' ? '' : ` to \`${branch}\``}: the repo's owner holds it.`);
      return;
    }
    await answer(number, pushed.ok ? `Fixed in ${pushed.value.slice(0, SHORT)}${headline(row.summary)}` : `The fix did not reach \`${branch}\`: ${pushed.error}`);
  };
  const off = d.bus.subscribe((e) => {
    if (e.type !== 'task.done' && e.type !== 'task.failed') return;
    const known = fixing.get(e.taskId), row = taskIn(d.store, e.taskId);
    if (known === undefined || row === undefined) return;
    fixing.delete(row.id);
    const number = Number(row.reviewOf?.slice('pr:'.length));
    if (e.type === 'task.done') void landed(row, number, known);
    else void answer(number, `The fix (task #${row.id}) could not finish: ${e.message}`);
  });
  return { look, stop: () => { off(); for (const c of cards.values()) c.stop.abort(); } };
};

/** The fix's commits onto the PR's own branch, fast-forward only: a teammate who pushed meanwhile is never overwritten. */
const pushTo = async (cwd: string, row: TaskRow, { branch, still }: { readonly branch: string; readonly still: Off }): Promise<Result<string, string>> => {
  if (row.branch === null) return err('the fix left no branch');
  const tip = await git(cwd, ['rev-parse', row.branch]);
  if (!tip.ok) return tip;
  const sha = tip.value.trim();
  const pushed = await pushChecked(git, cwd, { remote: 'origin', sha, branch, still });
  return pushed.ok ? ok(sha) : err(pushed.error.split('\n')[0] ?? pushed.error);
};
