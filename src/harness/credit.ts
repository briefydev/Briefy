// Briefy's co-author line on the commits made for you (the owner, 2026-10-15): one read of whether it goes in — your
// `coauthor` setting and the repo's `attribution`, weighed once by `core/prefer.ts creditsBriefy` — and one way of putting it in.
// The worker's brief, a room's leftover commit, a `/merge` and a goal's own landings all ask here, so none reads the two
// settings its own way. A repo's commit-msg hook that refuses the line has the last word: a landing then goes in short
// (`merge-way.ts worded`), and a goal's landing, which runs no hook of the repo's, asks it first (`creditedWhereTaken`).
import type { EventBus } from '../core/events.js';
import { creditsBriefy } from '../core/prefer.js';
import { withCredit } from '../core/commit-trailers.js';
import { settingIn } from '../core/setting.js';
import type { Store } from '../memory/store.js';
import { declaredIdentity, type Attribution } from './checks.js';
import { hookRefusal, type Gits } from './merge-way.js';

type Git = Gits['repo'];
export { withCredit, withParagraph, withTrailers } from '../core/commit-trailers.js';

/** What a repo's commits carry of Briefy's: its `attribution`, and whether Briefy's co-author line goes in beside it —
 *  `line` that line as the repo's `identity` names it (`checks.ts declaredIdentity`), Briefy's own where absent, and
 *  `refused` why it stays out where the credit allowed it but the named identity cannot be carried. */
export type Credit = { readonly attribution: Attribution; readonly coauthor: boolean; readonly line?: string; readonly refused?: string };

/** The credit for `repo`'s commits: your `coauthor` setting for `repo`, and the declaration read at `at` — a checkout's
 *  own HEAD where a room commits what it left, the repo's otherwise. */
export const creditOf = async (repo: string, at: string = repo): Promise<Credit> => {
  const { attribution, stated, coauthor } = await declaredIdentity(at);
  if (!creditsBriefy(settingIn('coauthor', repo)?.value ?? null, stated ? attribution : null)) return { attribution, coauthor: false };
  return coauthor.ok ? { attribution, coauthor: true, line: coauthor.value } : { attribution, coauthor: false, refused: coauthor.error };
};

/** The credit where your setting allows the line in `repo`, null where it does not: the declaration is not read then. */
const allowedIn = async (repo: string): Promise<Credit | null> => (repo === '' || settingIn('coauthor', repo)?.value !== 'on' ? null : creditOf(repo));

/** What in `repo`'s declaration keeps out the line your setting allows, or null. */
export const coauthorOut = async (repo: string): Promise<'attribution' | 'identity' | null> => {
  const credit = await allowedIn(repo);
  if (credit === null || credit.coauthor) return null;
  return credit.refused === undefined ? 'attribution' : 'identity';
};

/** What the chat is told of the commits it makes itself, as a worker's rules file tells it (`rules-files.ts`); '' where no
 *  line goes in. Said for one turn alone, since the setting and the declaration can both change before the next. */
export const creditTold = async (repo: string): Promise<string> => {
  const line = (await allowedIn(repo))?.line;
  return line === undefined ? '' : [
    'commits you make here at this turn: end each message with this trailer, last, exactly as it is, beside any co-author line of your own:',
    `    ${line}`,
    'If the commit-msg hook refuses it, commit once more without it and say so.',
  ].join('\n');
};

/** The caller's own line for a co-author line the credit allowed and the repo's identity kept out; '' where none was. */
export const uncredited = (credit: Pick<Credit, 'refused'>): string => (credit.refused === undefined ? '' : `without Briefy’s co-author line: ${credit.refused}`);

/** The credit a worker is leased with — a task's, a room's, a tester's — and, where the repo's identity kept Briefy's line
 *  out, that said on `taskId`'s row (`uncredited`): the worker is told to add no line, so the owner hears why from here
 *  (the review of task #319: `refused` rode into the lease, and nothing read it). */
export const leasedCredit = async (o: { readonly bus: EventBus; readonly repo: string }, taskId: string): Promise<Omit<Credit, 'refused'>> => {
  const { refused, ...credit } = await creditOf(o.repo);
  if (refused !== undefined) o.bus.emit({ type: 'task.alert', taskId, kind: 'declared', detail: uncredited({ refused }) });
  return credit;
};

type Taken = { readonly git: Git; readonly store: Pick<Store, 'byKind'>; readonly repo: string; readonly at?: string; readonly inShort?: true };

/** Whether the repo's hook refuses `message` without Briefy's line too — its own words, not the line — asked only where
 *  the caller lands in short (`inShort`). */
const wordsRefused = async (o: Taken, message: string): Promise<boolean> => {
  if (o.inShort !== true) return false;
  const bare = await hookRefusal(o.git, o.repo, message);
  return bare.ok && bare.value !== '';
};

/** The message a commit goes in with where git runs no hook of the repo's — a goal's own landing (`integrate.ts
 *  landBranch`) and a room's leftover commit (`room-done.ts commitLeft`): Briefy's line only where the credit allows it
 *  — the declaration read at `at`, a checkout's own, the repo's otherwise — and the repo's commit-msg hook takes the
 *  message with it, asked in `repo` itself with a `git` that runs it: a checkout's git runs no hook at all
 *  (`daemonGit`), so asked there it passed everything (the review of task #269). Left out, `omitted` says why, once,
 *  for the caller's own line; '' where nothing was left out. `inShort`: the caller lands a message the hook refuses in
 *  short (`merge-way.ts worded`), as a goal's landing does; a room's commit has no short form, so there a refusal drops
 *  the line whatever else the hook refused (the review of task #328). */
export const creditedWhereTaken = async (o: Taken, message: string): Promise<{ readonly message: string; readonly omitted: string }> => {
  const credit = await creditOf(o.repo, o.at ?? o.repo);
  if (!credit.coauthor) return { message, omitted: uncredited(credit) };
  const credited = withCredit(message, credit);
  const why = await hookRefusal(o.git, o.repo, credited);
  if (why.ok && why.value === '') return { message: credited, omitted: '' };
  // Refused without the line too, the line is not what it refuses: the message's own words are, which a goal's landing
  // answers in short (`landing.ts`, `merge-way.ts worded`) as a task merge does — the line kept for its other landings.
  if (why.ok && (await wordsRefused(o, message))) return { message: credited, omitted: '' };
  return { message, omitted: `without Briefy’s co-author line: ${why.ok ? `the repo's commit-msg hook refused it (${why.value})` : why.error}` };
};
