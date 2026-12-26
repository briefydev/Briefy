// The review pane (§12 phase 4): the change one hunk at a time, and the three things you can do about each —
// keep it, take it back, or edit it yourself. Pure, like every other pane: this decides what is drawn and what a
// key means; `app.tsx` does the calling.
//
// `e` is the reason this exists at all. Without editing a hunk in place, disagreeing with one character means
// opening your editor — and once the editor is open so is git, and R26 is broken.
import type { Finding } from '../core/hunks.js';
import { isBlocking } from '../harness/severity.js';

/** The pane and its file reader share one cursor order. Superseded findings have no active row. */
export const activeFindings = (findings: readonly Finding[]): readonly Finding[] => {
  const active = findings.filter((f) => f.superseded === undefined);
  return [...active.filter((f) => isBlocking(f.severity)), ...active.filter((f) => !isBlocking(f.severity))];
};

/** A hunk as the daemon sends it: enough to draw and to act on, without the client parsing a diff itself. */
export type ReviewHunk = { readonly index: number; readonly file: string; readonly added: number; readonly removed: number; readonly at: number; readonly lines: readonly string[] };

/** The finding you pressed `x` on, waiting for the reason (pass 4 §1: "`x` on a finding dismisses it and asks
 *  why in the composer"). `at` is its place in `findings`, one-based — the same number the daemon counts a
 *  finding by, so the client never has to send the claim back for the daemon to match on. A dismissal without a
 *  reason comes straight back on the next review, which is why the reason is asked for rather than optional. */
export type Asking = { readonly at: number; readonly claim: string };

export type Review = { readonly taskId: string; /** Where this task's checkout is, as the daemon says it — never scraped out of a sentence. */ readonly checkout: string; readonly hunks: readonly ReviewHunk[]; readonly findings: readonly Finding[]; /** The reviewer that ran, '' where none has (T64 row 3). */ readonly reviewer: string; readonly at: number; /** First visible row within the current review. */ readonly top: number; readonly done: readonly number[]; /** What the last action answered, shown in the pane rather than behind it. */ readonly said: string; /** The finding waiting for your reason, or null. */ readonly asking: Asking | null; /** A one-key act pressed once and waiting for the same key again (`confirmKey`), or absent. */ readonly armed?: Armed | null; /** The change's lock files, out of its hunks, said in one line (`changes.ts lockSaid`). */ readonly quiet?: readonly { readonly file: string }[] | undefined; /** What its checkout holds and no commit has (`changes.ts leftSaid`). */ readonly uncommitted?: readonly string[] | undefined };

export const startReview = (taskId: string, answer: { readonly checkout: string; readonly hunks: readonly ReviewHunk[]; readonly findings: readonly Finding[]; readonly reviewer?: string; readonly quiet?: readonly { readonly file: string }[] | undefined; readonly uncommitted?: readonly string[] | undefined }): Review => ({ taskId, reviewer: '', ...answer, at: 0, top: 0, done: [], said: '', asking: null });

/** `x` was pressed and the composer is waiting: the placeholder, or `''` when nothing is being asked. The
 *  composer is the only place on the cockpit that takes words (P6), so a question the pane asks is asked
 *  *there* — and the line that answers it has to look like an answer before you type it (`derive.ts`).
 *
 *  The claim itself is not quoted here: the composer cuts a placeholder at forty cells, and a finding's claim is
 *  a sentence. It is on the pane you pressed `x` on, and in the line the pane keeps (`withSaid`). */
export const ASKING_WHY = 'Say why this finding is wrong';
export const asking = (r: Review | null): Asking | null => r?.asking ?? null;
export const askingWhy = (r: Review | null): string => (asking(r) === null ? '' : ASKING_WHY);

/** The finding `x` is about: the one the reviewer tied to the hunk in front of you, and its place in the whole
 *  list, which is what the daemon dismisses by. */
export const askAbout = (r: Review): Asking | null => {
  const found = findingsHere(r)[0];
  return found === undefined ? null : { at: r.findings.indexOf(found) + 1, claim: found.claim };
};

/** Move within the hunks, staying inside them: a review that scrolls past its end has nowhere to be. */
export const atHunk = (r: Review, delta: number): Review => {
  const at = Math.max(0, Math.min(r.hunks.length - 1, r.at + delta));
  return { ...r, at, top: at === r.at ? r.top : 0 };
};

/** What just happened, kept where the reviewer is looking. */
export const withSaid = (r: Review, said: string): Review => ({ ...r, said });

/** A hunk acted on is remembered, so the pane can say what is left rather than making you count. */
export const settled = (r: Review, index: number): Review => ({ ...r, done: r.done.includes(index) ? r.done : [...r.done, index] });

export const current = (r: Review): ReviewHunk | null => r.hunks[r.at] ?? null;


/** What a reviewer said about the hunk in front of you, if anything: what is still open before what the user set aside. */
export const findingsHere = (r: Review): readonly Finding[] => {
  const hunk = current(r);
  if (hunk === null) return [];
  const to = hunk.at + hunk.lines.filter((l) => !l.startsWith('-')).length;
  const here = r.findings.filter((f) => f.path.endsWith(hunk.file) && f.line >= hunk.at && f.line <= to);
  return [...activeFindings(here), ...here.filter((f) => f.superseded !== undefined)];
};


/** What a key means while reviewing. Nothing here calls anything: the caller does, so this stays testable. */
export type ReviewAction = { readonly kind: 'move'; readonly delta: number } | { readonly kind: 'keep' } | { readonly kind: 'reject' } | { readonly kind: 'edit' } | { readonly kind: 'dismiss' } | { readonly kind: 'merge' } | { readonly kind: 'leave' } | null;

const MOVES: Readonly<Record<string, number>> = { j: 1, k: -1 };

/** The two keys the pass names (§1), and the two that were already here. `r` and `x` are what the footer
 *  advertises now, because they are the letters of the verbs — and they are the two keys that let `/reject` and
 *  `/dismiss` be deleted in step 3, so the pane has to answer them before the commands go.
 *
 *  `n` and `d` still answer the same two actions. `n` has taken a hunk back since the pane existed and is in
 *  nobody's way; `d` only ever printed a sentence telling you to go and type `/dismiss <task> <n> <why>` — a key
 *  advertised on the footer that did nothing but name a command, which is the dead end §6 forbids and the exact
 *  shape M1 found in `/checks write`. It dismisses now. */
const ACTIONS: Readonly<Record<string, NonNullable<ReviewAction>>> = {
  y: { kind: 'keep' },
  r: { kind: 'reject' },
  n: { kind: 'reject' },
  e: { kind: 'edit' },
  x: { kind: 'dismiss' },
  d: { kind: 'dismiss' },
  // `m merge` has been on this footer since S9 was drawn and nothing has ever answered it: every key in this
  // pane routes through `reviewKey`, and `m` fell off the end of it. A key a screen advertises and does not
  // answer is the dead end §6 forbids, and it is the one the whole pass is about — found by checking the footer
  // against the keys rather than reading them side by side (§25).
  m: { kind: 'merge' },
};

/** The two keys that act on one press and cannot be taken back from the pane: `m` lands the task, `r`/`n` commits a
 *  hunk's reversal. */
type Armed = 'merge' | 'reject';

const ARMED_SAYS: Readonly<Record<Armed, (r: Review, key: string) => string>> = {
  merge: (r, key) => `press ${key} again to merge task #${r.taskId} · any other key cancels`,
  reject: (_r, key) => `press ${key} again to take this hunk back · any other key cancels`,
};

/** **Two presses for what one slip should not do** (NN/g "Modes": a mode slip must not have disastrous consequences;
 *  GNOME HIG: destructive actions need a confirmation or an undo; Raskin, *The Humane Interface* ch. 3). `j`, `k`, `y`
 *  and `e` sit beside `m` and `r` under the same hand, and the pane is a mode the hands can forget they are in. The
 *  first press arms the act and says so; the same act again does it; any other key disarms and does its own thing. */
export const confirmKey = (r: Review, action: ReviewAction, key: string): { readonly review: Review; readonly action: ReviewAction } => {
  const risky = action?.kind === 'merge' || action?.kind === 'reject' ? action.kind : null;
  if (risky !== null && r.armed !== risky) return { review: withSaid({ ...r, armed: risky }, ARMED_SAYS[risky](r, key)), action: null };
  if (r.armed === undefined || r.armed === null) return { review: r, action };
  return { review: { ...r, armed: null, said: risky === null ? '' : r.said }, action };
};

export const reviewKey = (input: string, key: { readonly upArrow: boolean; readonly downArrow: boolean; readonly escape: boolean }): ReviewAction => {
  if (key.escape || input === 'q') return { kind: 'leave' };
  if (key.downArrow) return { kind: 'move', delta: 1 };
  if (key.upArrow) return { kind: 'move', delta: -1 };
  const move = MOVES[input];
  if (move !== undefined) return { kind: 'move', delta: move };
  return ACTIONS[input] ?? null;
};
