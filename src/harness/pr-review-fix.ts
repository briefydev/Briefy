// **`@briefy fix` on anyone's PR**. Briefy's review of a PR it did not open ends "Reply `@briefy fix`". A comment saying
// so, from someone with a say in the repo, files one fix task on that PR's own head, told the review's line comments and
// the words of the ask; when it lands and the push is allowed, its commits are pushed to the PR's branch — Briefy opens
// nothing of its own — and the ask is answered with what changed. A PR from a fork is not Briefy's to push to.
//
// The task answers to the PR (`reviewOf: pr:<n>`), not to a task of the board, so Briefy's own review, disposition,
// re-check and stall watch all leave it alone: its ending is this module's.
import type { PublishingDoor } from '../core/config.js';
import type { EventBus } from '../core/events.js';
import { briefLine } from '../core/intent.js';
import { fitted } from '../core/fit.js';
import { err, ok, type Result } from '../core/result.js';
import { taskIn, type Store, type TaskRow } from '../memory/store.js';
import { filedAs } from '../memory/work-origin.js';
import type { StartTask } from '../tools/types.js';
import type { Asker } from './ask.js';
import type { Gh } from './gh.js';
import { OWN_MARK } from './pr-read.js';
import { PROOF_HEADING } from './prove.js';
import { commentBodies } from './issues.js';
import { git } from './results.js';
import { pushChecked } from '../workers/landed-secrets.js';
import { mayBriefy } from './own-delivery.js';
import { sayPr } from './pr-open.js';

const MENTION = /@briefy\s+fix\b/iu;
const TRUSTED: ReadonlySet<string> = new Set(['OWNER', 'MEMBER', 'COLLABORATOR']);
const SHORT = 8;
const COMMENTS_CHARS = 6000;

/** An open PR a teammate may ask a fix on. */
type Askable = { readonly number: number; readonly title: string; readonly head: string; readonly branch: string; readonly fork: boolean };
type Ask = { readonly id: number; readonly body: string };

/** The newest `@briefy fix` from someone with a say in the repo, not yet answered. */
const askOn = async (gh: Gh, cwd: string, pr: Askable, done: ReadonlySet<string>): Promise<Ask | null> => {
  const said = await gh(cwd, ['api', `repos/{owner}/{repo}/issues/${String(pr.number)}/comments`, '--jq', '[.[] | {id, body, assoc: .author_association}]']);
  if (!said.ok) return null;
  const rows: unknown = JSON.parse(said.value.trim() === '' ? '[]' : said.value);
  const all = (Array.isArray(rows) ? rows : []).flatMap((r: { id?: number; body?: string; assoc?: string }) => (typeof r.id === 'number' && typeof r.body === 'string' ? [{ id: r.id, body: r.body, assoc: r.assoc ?? '' }] : []));
  // Answered is on GitHub itself — Briefy's own reply after the ask — so a restart never answers an ask twice.
  const answered = Math.max(0, ...all.filter((c) => c.body.includes(OWN_MARK)).map((c) => c.id));
  const asks = all.filter((c) => c.id > answered && TRUSTED.has(c.assoc) && MENTION.test(c.body) && !c.body.includes(OWN_MARK) && !c.body.startsWith(PROOF_HEADING));
  return asks.filter((a) => !done.has(`${String(pr.number)}:${String(a.id)}`)).at(-1) ?? null;
};

/** The proof of this head's review (`prove.ts`), if one was posted: its tests, which the fix adds and makes pass. */
const proofOf = async (gh: Gh, cwd: string, pr: Askable): Promise<string> =>
  (await commentBodies(gh, cwd, pr.number).then((said) => (said.ok ? said.value : []))).filter((b) => b.startsWith(PROOF_HEADING) && b.includes(pr.head.slice(0, SHORT))).at(-1) ?? '';

/** What the fix is told: the ask, every line comment on the PR — the review's, with its suggestions — and the tests
 *  that showed the defects, to keep: a defect a review found stays found. */
const briefOf = async (gh: Gh, cwd: string, pr: Askable, ask: Ask): Promise<string> => {
  const route = `repos/{owner}/{repo}/pulls/${String(pr.number)}/comments`, comments = await gh(cwd, ['api', route, '--paginate', '--jq', '.[] | "- \\(.path):\\(.line) \\(.body)"']);
  const lines = comments.ok ? fitted(comments.value, COMMENTS_CHARS, () => `the rest: gh api ${route} --paginate`) : '';
  const proof = fitted(await proofOf(gh, cwd, pr), COMMENTS_CHARS, () => `the rest is the PR's comment that starts "${PROOF_HEADING}": gh pr view ${String(pr.number)} --comments`);
  const kept = proof === '' ? [] : ['Each must-fix was written as a test and run on this code. Add every test below that failed, at its own path, as written, and make it pass:', proof];
  return briefLine({
    task: [`Fix PR #${String(pr.number)} (${pr.title}) on its own branch, as a teammate asked: "${ask.body.trim()}"`, 'The review on it said:', lines, ...kept].join('\n'),
    constraints: ['change only what the review and the ask call for'],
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

/** Asks read on each look; each fix, when it lands, pushed to its PR and answered. */
export const reviewFixes = (d: { readonly gh: Gh; readonly cwd: string; readonly store: Store; readonly bus: EventBus; readonly start: StartTask; readonly asker: Pick<Asker, 'ask'>; readonly auto: () => boolean; readonly publishing?: PublishingDoor }): ReviewFixes => {
  const done = new Set<string>();
  const fixing = new Map<string, { readonly pr: Askable }>();
  const answer = async (pr: Askable, text: string): Promise<void> => {
    await d.gh(d.cwd, ['pr', 'comment', String(pr.number), '--body', `${text} ${OWN_MARK}`]);
  };
  const look = async (pr: Askable): Promise<void> => {
    const ask = await askOn(d.gh, d.cwd, pr, done);
    if (ask === null) return;
    done.add(`${String(pr.number)}:${String(ask.id)}`);
    if (pr.fork) {
      await answer(pr, `This PR comes from a fork, which Briefy cannot push to — the review's suggestions apply in one click each.`);
      return;
    }
    await git(d.cwd, ['fetch', '--quiet', 'origin', pr.branch]);
    const brief = await briefOf(d.gh, d.cwd, pr, ask);
    const filed = d.store.addTaskFrom({ kind: 'pr-review', ref: `pr:${String(pr.number)}` }, brief, 'implement');
    if (!filed.ok) return;
    d.store.updateTask(filed.value, { reviewOf: `pr:${String(pr.number)}` });
    fixing.set(filed.value, { pr });
    d.bus.emit({ type: 'task.created', taskId: filed.value, brief, compiled: null, ...filedAs(taskIn(d.store, filed.value)) });
    d.start(filed.value, brief, 'implement', { from: pr.head });
    await answer(pr, `On it — fixing this on \`${pr.branch}\` as task #${filed.value}.`);
  };
  /** Null where the push may go: on full-auto with a `/github` word that pushes, or on the person's yes on a card. */
  const heldBack = async (row: TaskRow, pr: Askable): Promise<string | null> => {
    if (d.auto() && ((await d.publishing?.now()) ?? 'local') !== 'local') return null;
    const said = await d.asker.ask(`Push fix #${row.id} to ${pr.branch} on origin, as a teammate asked on PR #${String(pr.number)}?`, ['allow', 'deny'], { taskId: row.id, kind: 'permission' });
    return said === 'allow' ? null : 'you kept it here';
  };
  const landed = async (row: TaskRow, pr: Askable): Promise<void> => {
    // A teammate's comment is no permission: the push meets the jail's word, then asks on a card. A refusal is said on the task; the PR is told only that the fix is held.
    const allowed = mayBriefy({ unattended: true }, 'push');
    const held = allowed.ok ? await heldBack(row, pr) : allowed.error;
    if (held !== null) {
      sayPr(d, row.id, `PR #${String(pr.number)}: fix #${row.id} did not push — ${held} · stopped here, it is yours`);
      await answer(pr, `The fix (task #${row.id}) is ready and was not pushed to \`${pr.branch}\`: the repo's owner holds it.`);
      return;
    }
    const pushed = await pushTo(d.cwd, row, pr.branch);
    await answer(pr, pushed.ok ? `Fixed in ${pushed.value.slice(0, SHORT)}${headline(row.summary)}` : `The fix did not reach \`${pr.branch}\`: ${pushed.error}`);
  };
  const off = d.bus.subscribe((e) => {
    const id = e.type === 'task.done' || e.type === 'task.failed' ? e.taskId : '';
    const asked = fixing.get(id);
    if (asked === undefined) return;
    fixing.delete(id);
    const row = taskIn(d.store, id);
    if (e.type === 'task.done' && row !== undefined) void landed(row, asked.pr);
    else void answer(asked.pr, `The fix (task #${id}) could not finish${e.type === 'task.failed' ? `: ${e.message}` : ''}`);
  });
  return { look, stop: off };
};

/** The fix's commits onto the PR's own branch, fast-forward only: a teammate who pushed meanwhile is never overwritten. */
const pushTo = async (cwd: string, row: TaskRow, branch: string): Promise<Result<string, string>> => {
  if (row.branch === null) return err('the fix left no branch');
  const tip = await git(cwd, ['rev-parse', row.branch]);
  if (!tip.ok) return tip;
  const sha = tip.value.trim();
  const pushed = await pushChecked(git, cwd, { remote: 'origin', sha, branch });
  return pushed.ok ? ok(sha) : err(pushed.error.split('\n')[0] ?? pushed.error);
};
