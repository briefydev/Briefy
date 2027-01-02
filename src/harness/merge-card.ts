// A merge or an undo over changes in your checkout raises **one card**, on the step already in flight: it names the paths
// in the way, says what each answer costs, and finishes the step with the answer. Nobody is at the keyboard for an
// unattended step, so it keeps a refusal that names this card.
import { err, mapOk, ok, type Result } from '../core/result.js'; import { placeOf } from '../core/hunks.js';
import { plural } from '../core/words.js';
import { git } from '../core/git-output.js';
import { unfinishedIn, unfinishedSaid } from '../workers/unfinished.js'; import { standingOn } from '../workers/moving.js';
import { WORKER } from '../core/budgets.js';
import { NO_CLIENT, WITHDRAWN, type Asker } from './ask.js';
import { blockingIn, mustFixLine } from './severity.js';
import { REVIEW_UNREAD } from './reviewed.js';

/** How many of the paths in the way the card names before it says "and N more", and its line stays one line. */
const NAMED = 3;

const COMMIT = 'commit';
const STASH = 'stash';
const CANCEL = 'cancel';

/** What the card is for: the paths in the way, what is waiting on them, and the two ways to clear them. The two
 *  acts are handed in as thunks — this module raises a card and decides, git belongs to `results.ts`. */
export type Blocked = {
  readonly asker: Asker | undefined;
  /** One read of the checkout: the paths `git status --porcelain` named, as it named them. */
  readonly status: () => Promise<Result<readonly Change[], string>>;
  /** What is waiting: `task #4` or `goal g1`, in the words the rest of the results loop uses. */
  readonly label: string;
  /** The branch the merge would land on, decided before the checkout is read (`mergeTarget`). */
  readonly onto: string;
  /** The paths the merge writes in your checkout (`git diff --name-only`): what an untracked path is weighed against. */
  readonly touched: () => Promise<Result<readonly string[], string>>;
  /** Commits exactly these paths, and nothing else staged or changed. */
  readonly commit: (message: string, paths: readonly string[]) => Promise<Result<string, string>>;
  /** Sets these paths aside, and comes back with the stash it took. */
  readonly stash: (paths: readonly string[]) => Promise<Result<string, string>>;
  /** Why the step the card was about is no longer the one to take, read between the answer and the act; null where it is. */
  readonly moved: () => Promise<string | null>;
  /** The step the card clears the way for, in its words: absent, the merge. */
  readonly step?: Step;
};

/** What clearing the checkout did: a line for the merge's own answer ('' where there is nothing to say), and the stash
 *  it took — put back once the merge is over (`results.ts putAsideBack`), null where it took none. */
export type Cleared = { readonly said: string; readonly stash: string | null };

export const NOTHING_CLEARED: Cleared = { said: '', stash: null };

/** `src/auth.ts, README.md and 4 more`: the first few, and a count of the rest. */
const shortList = (items: readonly string[]): string => {
  const shown = items.slice(0, NAMED).join(', ');
  return items.length <= NAMED ? shown : `${shown} and ${String(items.length - NAMED)} more`;
};

/** The paths as a person would name them, off git's own porcelain (`XY path`), so a rename or an untracked file
 *  reads as the file and not as git's status letters. */
const named = (changes: readonly Change[]): string => shortList(changes.map((c) => c.path));
/** One change `git status --porcelain -z` names: its two status letters, its path, and where a rename or copy came from. */
export type Change = { readonly mark: string; readonly path: string; readonly from?: string };
/** `-z` output read as data, no quoting to undo: a rename or copy is its new path, then the old one as the next field. */
export const changesOf = (z: string): readonly Change[] => {
  const fields = z.split('\0').filter((f) => f !== ''), out: Change[] = [];
  while (fields.length > 0) {
    const field = fields.shift() ?? '', mark = field.slice(0, NAME_AT - 1);
    out.push({ mark, path: field.slice(NAME_AT), ...(/[RC]/u.test(mark) ? { from: fields.shift() ?? '' } : {}) });
  }
  return out;
};
/** Porcelain puts two status letters and a space before the path. */
const NAME_AT = 3;

/** The commit the card would make: what it is and what it was in front of, readable later in the developer's own history. */
export const commitMessage = (label: string, step: Step = MERGING): string => `Your own changes, committed before ${step.doing} ${label}`;

/** What each answer costs, under its row: what is written, where it lands, and how to get it back. */
const consequencesFor = (b: Blocked, paths: readonly Change[], left: readonly Change[], s: Step): Readonly<Record<string, string>> => ({
  [COMMIT]: `commits ${plural(paths.length, 'path')} on ${b.onto} as "${commitMessage(b.label, s)}"${left.length === 0 ? '' : `, leaves ${named(left)} as ${left.length === 1 ? 'it is' : 'they are'}`}, then ${s.does}`,
  [STASH]: `sets ${plural(paths.length, 'path')} aside, ${s.does}, then puts them back — where they do not go back cleanly, the stash keeps them`,
  [CANCEL]: `nothing is committed, stashed or ${s.not}; ${b.label} ${s.stays} and your changes stay as they are`,
});

/** What the card asks, the paths named in it: the first question anybody has is "*what* is uncommitted". */
const inTheWay = (label: string, paths: readonly Change[], s: Step): string =>
  `${named(paths)} ${paths.length === 1 ? 'is' : 'are'} uncommitted in your checkout, and ${s.doing} ${label} would land on top of ${paths.length === 1 ? 'it' : 'them'}`;

export const ONCE_CLEAN = 'Briefy tries the merge again by itself once your changes are committed or put away';
/** The step the card clears the way for, in its words, and what its refusal with nobody to ask says comes next: a merge
 *  is made again by itself (`watchClean`), an undo waits for the next `^Z`. */
export type Step = { readonly doing: string; readonly does: string; readonly not: string; readonly stays: string; readonly name: string; readonly later: string; /** It commits on top of the index, so anything staged is in its way (`git revert`). */ readonly index?: true };
const MERGING: Step = { doing: 'merging', does: 'merges', not: 'merged', stays: 'stays ready', name: 'merge', later: `${ONCE_CLEAN}, or run \`/merge\` yourself and the card offers to commit them, set them aside, or leave it` };
export const UNDOING: Step = { doing: 'undoing the merge of', does: 'undoes it', not: 'undone', stays: 'stays merged', name: 'undo', later: 'press ^Z again once they are committed or put away, and the card offers to do either', index: true };
const CLEAN_EVERY_MS = 15_000;
export type CleanWatch = { readonly held: (id: string, why: string, retry: () => void) => Promise<void>; readonly tick: () => Promise<void>; readonly stop: () => void };
/** **A merge your unsaved changes held is made again by itself**: Briefy's own care never stalls work. Only a refusal
 *  naming your changes waits here: your checkout at `cwd` is read every 15 s while one does, with any git operation or
 *  lock standing there, which ending may leave its status as it was, and the merge is made again once that has changed. */
export const watchClean = (cwd: string, everyMs = CLEAN_EVERY_MS): CleanWatch => {
  const waiting = new Map<string, { readonly was: string; readonly retry: () => void }>();
  const read = async (): Promise<string> => { const s = await git(cwd, ['status', '--porcelain']); return s.ok ? `${s.value}${unfinishedSaid(await unfinishedIn(cwd))}` : ''; };
  const tick = async (): Promise<void> => {
    const now = waiting.size === 0 ? null : await read();
    for (const [id, w] of now === null ? [] : waiting) if (now === '' || now !== w.was) { waiting.delete(id); w.retry(); }
  };
  const timer = setInterval(() => { void tick(); }, everyMs);
  timer.unref();
  return { held: async (id, why, retry) => { if (why.includes(ONCE_CLEAN)) waiting.set(id, { was: await read(), retry }); }, tick, stop: () => { clearInterval(timer); waiting.clear(); } };
};

/** **What the review found, said where the merge is decided**: the card names the blocking findings at the one moment
 *  the answer matters, and the merge waits on it. A `/merge` with nobody to answer is refused in the same words. Full-auto's own take never asks: it already weighed
 *  them and carries them as its note (`merge-wait.ts askCarried`). */
export type Standing = {
  readonly asker: Asker | undefined;
  readonly label: string;
  /** How to read them: `/review 4 reads them`. */
  readonly reads: string;
  readonly findings: readonly { readonly severity: string; readonly path: string; readonly line: number }[];
  readonly unread?: boolean; /** Why it is unread, naming what (`reviewed.ts unreadSaid`). */ readonly why?: string | null;
};

const LAND = 'merge anyway';
const LEAVE = 'leave it';
/** **The safe answer comes first**: a card's bar starts on its first option, so a bare Enter or `1` leaves the work
 *  ready, and landing it takes a deliberate move or its digit. */
const SAFE_FIRST = [LEAVE, LAND] as const;

/** `src/slug.js:12, README.md:1 and 2 more` — where they are, in the order the review reported them. */
export const places = (findings: readonly { readonly path: string; readonly line: number }[]): string => shortList(findings.map(placeOf));

/** The existing hook-card deadline, shared by both merge decisions; timeout always leaves the branch ready. */
const askBefore = async (asker: Asker, text: string, options: readonly string[], extra: NonNullable<Parameters<Asker['ask']>[2]> & { readonly id: string }): Promise<string> => {
  const clock = setTimeout(() => asker.answer(extra.id, WITHDRAWN), WORKER.askTimeoutMs);
  clock.unref();
  try { return await asker.ask(text, options, extra); }
  finally { clearTimeout(clock); }
};

const unreadLine = (s: Standing): string => s.unread === true ? `${s.label} is ${s.why ?? REVIEW_UNREAD}` : '';
export const clearFindings = async (s: Standing): Promise<Result<string, string>> => {
  const found = blockingIn(s.findings);
  if (found.length === 0 && s.unread !== true) return ok('');
  const blocking = found.length === 0 ? '' : `${mustFixLine(found.length)} from the review of ${s.label} ${found.length === 1 ? 'is' : 'are'} still standing — ${places(found)}`;
  const line = [unreadLine(s), blocking].filter((l) => l !== '').join(' · ');
  if (s.asker === undefined) return err(`${line}; ${s.reads}, and \`/merge\` typed yourself offers to land it anyway`);
  const answer = await askBefore(s.asker, `${line}. Merge ${s.label} anyway?`, SAFE_FIRST, {
    id: `findings-${s.label}`,
    consequences: { [LAND]: `lands ${s.label} ${s.unread === true ? 'without a completed review' : `with ${mustFixLine(found.length)} unfixed`}`, [LEAVE]: `nothing is merged; ${s.reads}, and ${s.label} stays ready` },
  });
  if (answer === LAND) return ok('');
  const why = [WITHDRAWN, NO_CLIENT].includes(answer) ? 'nobody answered the findings card' : 'the findings card was not approved';
  return err(`${line}; ${why}, so nothing was merged — ${s.reads}`);
};

/** **A branch that changes the hooks your checkout runs** (`hook-paths.ts`). The merge commits in your checkout and git
 *  runs the hooks from the tree it commits, so the branch's hooks would run as you, outside any jail. It is the one
 *  card the unattended merge still raises — full-auto's exception beside money — so the caller hands the asker it has
 *  either way. A card nobody answers comes down on the clock every card has (`WORKER.askTimeoutMs`), so the checkout's
 *  lock is never held for ever, and the work stays ready. */
export type Hooked = { readonly asker: Asker | undefined; readonly id: string; readonly label: string; readonly paths: readonly string[] };

export const clearHooks = async (h: Hooked): Promise<Result<string, string>> => {
  if (h.paths.length === 0) return ok('');
  const line = `${h.label} changes the git hooks your checkout runs — ${shortList(h.paths)}`;
  const later = `/diff ${h.id} reads them, and \`/merge ${h.id}\` asks again`;
  if (h.asker === undefined) return err(`${line}; nobody is attached to ask, so nothing was merged — ${later}`);
  const answer = await askBefore(h.asker, `${line}. Merging commits in your checkout, so git would run them as you, outside any jail. This is asked on full-auto too: beside money, it is the one thing Briefy never decides for you. Merge ${h.label}?`, SAFE_FIRST, {
    id: `hooks-${h.id}`,
    consequences: { [LAND]: `lands ${h.label}, and your checkout runs its hooks from then on`, [LEAVE]: `nothing is merged; ${later}` },
  });
  if (answer === LAND) return ok('');
  return err(answer === WITHDRAWN || answer === NO_CLIENT ? `${line}; nobody answered the card, so nothing was merged — ${later}` : `nothing was merged — ${later}`);
};

/** Porcelain's mark for a path git does not track. */
const UNTRACKED = '??';

/** Whether the merge writes `path` or anything under it: an untracked `notes/` is in the way of a merge that adds
 *  `notes/a.md`, and so is an untracked file `notes`. */
const writes = (touched: readonly string[], path: string): boolean => {
  const under = path.endsWith('/') ? path : `${path}/`;
  return touched.some((t) => t === path || t.startsWith(under));
};

/** Every path a change moves: both sides of a rename. */
const pathsOf = (c: Change): readonly string[] => (c.from === undefined ? [c.path] : [c.path, c.from]);
/** Porcelain's first letter: a change already staged. */
const staged = (c: Change): boolean => !c.mark.startsWith(' ') && c.mark !== UNTRACKED;

/** **What stands in the way**: a path the step writes, and for a step that commits on top of the index, anything staged.
 *  Git keeps every other change as it is, so the card asks only about these; every path where the writes cannot be read. */
const inTheWayOf = async (b: Blocked, paths: readonly Change[]): Promise<readonly Change[]> => {
  const touched = await b.touched();
  if (!touched.ok) return paths;
  return paths.filter((p) => pathsOf(p).some((n) => writes(touched.value, n)) || (b.step?.index === true && staged(p)));
};

/** The changes left where they are, said: nothing the step writes. */
const leftSaid = (b: Blocked, left: readonly Change[]): string => {
  const one = left.length === 1;
  return left.length === 0 ? '' : `${named(left)} ${one ? 'is' : 'are'} ${left.every((p) => p.mark === UNTRACKED) ? 'untracked' : 'uncommitted'} and the ${(b.step ?? MERGING).name} writes nothing there, so ${one ? 'it was' : 'they were'} left as ${one ? 'it is' : 'they are'}`;
};

/** The answer the card was given, done where the step is still the one it was about: a commit leaves nothing to put back, a stash its own. */
const answered = async (b: Blocked, answer: string, paths: readonly Change[]): Promise<Result<Cleared, string>> => {
  const s = b.step ?? MERGING;
  if (answer !== COMMIT && answer !== STASH) return err(`nothing was ${s.not} and nothing was changed — ${plural(paths.length, 'path')} still uncommitted in your checkout`);
  const moved = await b.moved();
  if (moved !== null) return err(`${b.label} was not ${s.not}, and nothing was committed or stashed: ${moved}`);
  const names = paths.flatMap(pathsOf);
  if (answer === COMMIT) return mapOk(await b.commit(commitMessage(b.label, s), names), () => NOTHING_CLEARED);
  const stash = await b.stash(names);
  return stash.ok ? ok({ said: '', stash: stash.value }) : stash;
};

/** Why a step the card was about is not taken: the checkout stands on another branch than when it was asked, and the
 *  answer was about that one. `again` is how the step is asked for once more. */
export const switchedFrom = async (repo: string, was: string, again: string): Promise<string | null> => {
  const now = await standingOn(repo);
  return now === was ? null : `the card was about ${was || 'no branch'}, and your checkout is on ${now || 'no branch'} now — ${was === '' ? 'go back' : `\`git switch ${was}\``}, then ${again}`;
};
/** Read the checkout; where it is dirty, raise the card and do what it was answered with. `ok`: the checkout is clear,
 *  asked or not; `err`: the sentence the person reads, with nothing written. Cancel is first, so Enter commits nothing,
 *  and a card nobody answers comes down on the clock every card has, never holding the checkout's lock for ever. */
export const clearForMerge = async (b: Blocked): Promise<Result<Cleared, string>> => {
  const read = await b.status();
  if (!read.ok) return read;
  const paths = read.value;
  if (paths.length === 0) return ok(NOTHING_CLEARED);
  const blocking = await inTheWayOf(b, paths), left = paths.filter((p) => !blocking.includes(p)), stays = leftSaid(b, left);
  if (blocking.length === 0) return ok({ said: stays, stash: null });
  const s = b.step ?? MERGING;
  if (b.asker === undefined) return err(`${inTheWay(b.label, blocking, s)} — ${s.later}`);
  const answer = await askBefore(b.asker, `${inTheWay(b.label, blocking, s)} — what should happen to your changes?`, [CANCEL, COMMIT, STASH], { id: `checkout-${b.label}`, consequences: consequencesFor(b, blocking, left, s) });
  return mapOk(await answered(b, answer, blocking), (c) => ({ ...c, said: stays }));
};
