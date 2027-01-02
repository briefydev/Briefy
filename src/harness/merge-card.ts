// `/merge` on a dirty tree: **one card**, not two commands (pass 4 §1). A refusal naming `/commit` and `/stash` left
// the developer to choose one, type it, then type the merge again; the merge itself was abandoned with the refusal.
//
// The card is raised at the moment the answer matters, on the merge that is already in flight: it names the
// paths that are actually in the way, says what each answer costs, and **finishes the merge** with the answer.
//
// It is raised only where a person asked. A disposition merge runs unattended (M16 16.4) and there is nobody at
// the keyboard to answer a card, so that path keeps a refusal that names this card.
import { err, mapOk, ok, type Result } from '../core/result.js'; import { placeOf } from '../core/hunks.js';
import { plural } from '../core/words.js';
import { WORKER } from '../core/budgets.js';
import { NO_CLIENT, WITHDRAWN, type Asker } from './ask.js';
import { blockingIn, mustFixLine } from './severity.js';
import { REVIEW_UNREAD } from './reviewed.js';

/** How many of the paths in the way the card names before it says "and N more". Enough to recognise the change
 *  you forgot you had made; short enough that the card's one line is still a line. */
const NAMED = 3;

const COMMIT = 'commit';
const STASH = 'stash';
const CANCEL = 'cancel';

/** What the card is for: the paths in the way, what is waiting on them, and the two ways to clear them. The two
 *  acts are handed in as thunks — this module raises a card and decides, git belongs to `results.ts`. */
export type Blocked = {
  readonly asker: Asker | undefined;
  /** One read of the checkout: the paths `git status --porcelain` named, as it named them. */
  readonly status: () => Promise<Result<readonly string[], string>>;
  /** What is waiting: `task #4` or `goal g1`, in the words the rest of the results loop uses. */
  readonly label: string;
  /** The branch the merge would land on — already known by the time the checkout is read, because the merge
   *  target is decided before anything else (`mergeTarget`). */
  readonly onto: string;
  /** The paths the merge writes in your checkout, as `git diff --name-only` names them: what an untracked path is
   *  weighed against (S20). */
  readonly touched: () => Promise<Result<readonly string[], string>>;
  readonly commit: (message: string, keep: readonly string[]) => Promise<Result<string, string>>;
  /** Sets the checkout aside, and comes back with the stash it took. */
  readonly stash: () => Promise<Result<string, string>>;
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
const named = (paths: readonly string[]): string => shortList(paths.map((line) => line.slice(NAME_AT).split(' -> ').at(-1) ?? line));
/** Porcelain v1 puts two status letters and a space before the path. */
const NAME_AT = 3;

/** The commit the card would make. It says what it is and what it was in front of, because a message briefy
 *  wrote has to be readable a month later by someone who was not here — and it is the developer's own history
 *  it is being written into. */
export const commitMessage = (label: string, step: Step = MERGING): string => `Your own changes, committed before ${step.doing} ${label}`;

/** What each answer costs, under the row it belongs to (§4a S5: the consequence is a line under the row you are
 *  on). Each says the whole of it — what is written, where it lands, and how to get it back. */
const consequencesFor = (b: Blocked, paths: readonly string[], kept: readonly string[], s: Step): Readonly<Record<string, string>> => ({
  [COMMIT]: `commits ${plural(paths.length - kept.length, 'path')} on ${b.onto} as "${commitMessage(b.label, s)}"${kept.length === 0 ? '' : `, leaves ${shortList(kept)} untracked as ${kept.length === 1 ? 'it is' : 'they are'}`}, then ${s.does}`,
  [STASH]: `sets ${plural(paths.length, 'path')} aside, ${s.does}, then puts them back — where they do not go back cleanly, the stash keeps them`,
  [CANCEL]: `nothing is committed, stashed or ${s.not}; ${b.label} ${s.stays} and your changes stay as they are`,
});

/** The one line the card asks. The paths are named here rather than left to the consequence rows because the
 *  first question anybody has is "*what* is uncommitted" — a card that makes you leave it to go and look is a
 *  card that has not answered anything. */
const inTheWay = (label: string, paths: readonly string[], s: Step): string =>
  `${named(paths)} ${paths.length === 1 ? 'is' : 'are'} uncommitted in your checkout, and ${s.doing} ${label} would land on top of ${paths.length === 1 ? 'it' : 'them'}`;

export const ONCE_CLEAN = 'Briefy tries the merge again by itself once your changes are committed or put away';
/** The step the card clears the way for, in its words, and what its refusal with nobody to ask says comes next: a merge
 *  is made again by itself (`watchClean`), an undo waits for the next `^Z`. */
export type Step = { readonly doing: string; readonly does: string; readonly not: string; readonly stays: string; readonly name: string; readonly later: string };
export const MERGING: Step = { doing: 'merging', does: 'merges', not: 'merged', stays: 'stays ready', name: 'merge', later: `${ONCE_CLEAN}, or run \`/merge\` yourself and the card offers to commit them, set them aside, or leave it` };
export const UNDOING: Step = { doing: 'undoing the merge of', does: 'undoes it', not: 'undone', stays: 'stays merged', name: 'undo', later: 'press ^Z again once they are committed or put away, and the card offers to do either' };
const CLEAN_EVERY_MS = 15_000;
export type CleanWatch = { readonly held: (id: string, why: string, retry: () => void) => Promise<void>; readonly tick: () => Promise<void>; readonly stop: () => void };
/** **A merge your unsaved changes held is made again by itself**: Briefy's own care never stalls work. Only a refusal
 *  naming your changes waits here: your checkout is read every 15 s while one does, and the merge is made
 *  again once what it shows has changed — it then decides afresh, and never touches your files. */
export const watchClean = (status: () => Promise<Result<string, string>>, everyMs = CLEAN_EVERY_MS): CleanWatch => {
  const waiting = new Map<string, { readonly was: string; readonly retry: () => void }>();
  const read = async (): Promise<string> => { const s = await status(); return s.ok ? s.value : ''; };
  const tick = async (): Promise<void> => {
    const now = waiting.size === 0 ? null : await read();
    for (const [id, w] of now === null ? [] : waiting) if (now === '' || now !== w.was) { waiting.delete(id); w.retry(); }
  };
  const timer = setInterval(() => { void tick(); }, everyMs);
  timer.unref();
  return { held: async (id, why, retry) => { if (why.includes(ONCE_CLEAN)) waiting.set(id, { was: await read(), retry }); }, tick, stop: () => { clearInterval(timer); waiting.clear(); } };
};

/** **What the review found, said where the merge is decided** (T57 row 4).
 *
 *  A review's blocking findings used to reach the row and nowhere else. The front said *"merge 1 to land it"*,
 *  the merge asked only about the checkout, and work with four `must-fix` against it landed — the developer was
 *  never in a position to decide, because nothing on the way to `/merge` mentioned them. The card names them at
 *  the one moment the answer matters, and the merge waits on it.
 *
 *  A `/merge` with nobody to answer is refused in the same words. Full-auto's own take never asks: it already weighed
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
/** **The safe answer comes first** (Microsoft's dialog guidelines: "select the safest response to be the default";
 *  GNOME HIG: Return never sets off what cannot be undone). A card's bar starts on its first option, so a bare Enter
 *  or `1` leaves the work ready, and landing it takes a deliberate move or its digit. */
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
const UNTRACKED = '?? ';

/** Whether the merge writes `path` or anything under it: an untracked `notes/` is in the way of a merge that adds
 *  `notes/a.md`, and so is an untracked file `notes`. */
const writes = (touched: readonly string[], path: string): boolean => {
  const under = path.endsWith('/') ? path : `${path}/`;
  return touched.some((t) => t === path || t.startsWith(under));
};

/** **Untracked — or, unattended, any edit — and nothing the merge writes** (S20; full-auto refused on any edit, 2026-12-11):
 *  your branch moves up fast-forward (`merge-into.ts landHere`), which keeps a file it does not write, and git refuses one
 *  it would. Null where a person is asked about a tracked path, the merge writes one, or its writes cannot be read. */
const outOfTheWay = async (b: Blocked, paths: readonly string[]): Promise<string | null> => {
  if (!paths.every((p) => p.startsWith(UNTRACKED)) && b.asker !== undefined) return null;
  const touched = await b.touched();
  if (!touched.ok || paths.some((p) => writes(touched.value, p.slice(NAME_AT)))) return null;
  const one = paths.length === 1;
  return `${named(paths)} ${one ? 'is' : 'are'} ${paths.every((p) => p.startsWith(UNTRACKED)) ? 'untracked' : 'uncommitted'} and the ${(b.step ?? MERGING).name} writes nothing there, so ${one ? 'it was' : 'they were'} left as ${one ? 'it is' : 'they are'}`;
};

/** **A commit takes your changes, not every file lying about** (developer drive, 2026-12-10: "commit" put an untracked
 *  scratch file into history): untracked paths the merge does not write stay. None where its writes cannot be read. */
const untrackedKept = async (b: Blocked, paths: readonly string[]): Promise<readonly string[]> => {
  const touched = await b.touched();
  return touched.ok ? paths.filter((p) => p.startsWith(UNTRACKED) && !writes(touched.value, p.slice(NAME_AT))).map((p) => p.slice(NAME_AT)) : [];
};

/** The answer the card was given, done: a commit leaves nothing to put back, a stash its own. */
const answered = async (b: Blocked, answer: string, paths: readonly string[], kept: readonly string[]): Promise<Result<Cleared, string>> => {
  if (answer === COMMIT) return mapOk(await b.commit(commitMessage(b.label, b.step), kept), () => NOTHING_CLEARED);
  if (answer !== STASH) return err(`nothing was ${(b.step ?? MERGING).not} and nothing was changed — ${plural(paths.length, 'path')} still uncommitted in your checkout`);
  const stash = await b.stash();
  return stash.ok ? ok({ said: '', stash: stash.value }) : stash;
};

/** Read the checkout; where it is dirty, raise the card and do what it was answered with. `ok` means the
 *  checkout is clear and the merge may go on — including the ordinary case where it was clean and nothing was
 *  asked at all, and the one where all that is there is untracked and the merge writes none of it (S20); `err` is
 *  the sentence the person reads, and nothing has been written.
 *
 *  Cancel is first, so Enter commits nothing, and a card nobody answers comes down on the clock every card has: either
 *  way it falls through to cancel rather than holding the checkout's lock, and every other merge, for ever. */
export const clearForMerge = async (b: Blocked): Promise<Result<Cleared, string>> => {
  const read = await b.status();
  if (!read.ok) return read;
  const paths = read.value;
  if (paths.length === 0) return ok(NOTHING_CLEARED);
  const aside = await outOfTheWay(b, paths);
  if (aside !== null) return ok({ said: aside, stash: null });
  const s = b.step ?? MERGING;
  if (b.asker === undefined) return err(`${inTheWay(b.label, paths, s)} — ${s.later}`);
  const kept = await untrackedKept(b, paths);
  const answer = await askBefore(b.asker, `${inTheWay(b.label, paths, s)} — what should happen to your changes?`, [CANCEL, COMMIT, STASH], { id: `checkout-${b.label}`, consequences: consequencesFor(b, paths, kept, s) });
  return answered(b, answer, paths, kept);
};
