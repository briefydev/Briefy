// What each review key actually does (§12 phase 4). Kept out of `app.tsx` so the component stays wiring and
// this stays readable: one function per action, and the only place that knows a hunk can be edited in place.
import { leftSaid } from '../core/changes.js';
import { foundLines } from '../harness/findings.js';
import type { Client, There } from './client.js';
import { editorOn, noEditorThere, type Handed } from './handover.js';
import { askAbout, asking, atHunk, confirmKey, current, reviewKey, settled, startReview, withSaid, type Review, type ReviewAction, type ReviewHunk } from './review.js';
import { reviewAnswer } from './review-wire.js';

type ReviewDeps = {
  readonly client: Client;
  readonly say: (text: string) => void;
  readonly io: Handed;
  readonly env: Readonly<Record<string, string | undefined>>;
  /** The daemon's machine where it is another (`briefy --host`): the checkout is there, and so is the editor. */
  readonly there?: There;
  readonly get: () => Review | null;
  readonly set: (r: Review | null) => void;
  readonly focus: (where: 'review' | 'agents' | 'input') => void;
};

export type Reviewer = {
  readonly open: (taskId: string) => Promise<void>;
  readonly onKey: (input: string, key: { readonly upArrow: boolean; readonly downArrow: boolean; readonly escape: boolean }) => Promise<void>;
  /** The line typed after `x`: the reason the finding is wrong (pass 4 §1). `engine/lines.ts` routes it here
   *  rather than filing it as a task, because a reason typed into the composer looks exactly like new work. */
  readonly dismiss: (why: string) => Promise<void>;
};

/** What is said of a change with no hunks: what its review found, and what its checkout holds that no commit has. */
const nothingToWalk = (a: { readonly findings: Parameters<typeof foundLines>[0]; readonly uncommitted?: readonly string[] | undefined }): string =>
  [a.findings.length === 0 ? 'nothing changed on that branch' : 'nothing changed on that branch — what its review found:', ...foundLines(a.findings), leftSaid(a.uncommitted ?? [])].filter((line) => line !== '').join('\n');

/** `x` on a hunk the reviewer said nothing about. It names what `x` is for rather than only refusing — the pane
 *  has no other way to tell you that this hunk is simply clean. */
const NOTHING_SAID = 'nothing was found on this hunk — x dismisses what the reviewer said about the hunk you are on';

/** Where the hunk's file is on disk: under the task's own checkout, which the pane was handed as a path. It
 *  used to be cut off the end of `task.open`'s sentence — a path followed by " (branch …)" — so the editor
 *  opened on `briefy/task-7)/src/auth.ts`, which has never existed (R20 review). */
const fileIn = (checkout: string, file: string): string => (checkout === '' ? file : `${checkout}/${file}`);

export const createReviewer = (d: ReviewDeps): Reviewer => {
  const editHunk = async (r: Review, hunk: ReviewHunk): Promise<void> => {
    const ran = await d.io.handOver(editorOn(d.env, [`+${String(hunk.at)}`, fileIn(r.checkout, hunk.file)], d.there));
    d.say(noEditorThere(ran, d.there) ?? (ran.ok ? `edited ${hunk.file} — uncommitted in the task's checkout: commit it there, or leave it for the worker` : ran.error));
  };

  /** One act against the daemon, and what the pane does with the answer. The answer is said **and** kept where
   *  the reviewer is looking, and `next` decides what the pane becomes — which is where the one real rule lives:
   *  a hunk is settled only when taking it back actually worked, because marking it settled either way is the
   *  pane telling you something happened when it did not (R27 session). */
  const acted = async (call: { readonly method: string; readonly params: unknown }, next: (ok: boolean) => Review): Promise<void> => {
    const done = await d.client.call(call.method, call.params);
    const answer = done.ok ? String(done.value) : done.error;
    d.say(answer);
    d.set(withSaid(next(done.ok), answer));
  };

  const rejectHunk = (r: Review, hunk: ReviewHunk): Promise<void> =>
    acted({ method: 'task.reject', params: { taskId: r.taskId, file: hunk.file, lines: hunk.lines } }, (ok) => (ok ? atHunk(settled(r, hunk.index), 1) : r));

  /** `x`: the finding is remembered, the pane says so, and the **composer** takes the caret. The cockpit has one
   *  composer and it is the only thing on the screen that takes words (P6), so a question the pane asks is asked
   *  there; the pane comes back with the answer. A dismissal with no reason comes straight back on the next
   *  review, which is why this asks rather than just doing it. */
  const askWhy = (r: Review): void => {
    const about = askAbout(r);
    if (about === null) {
      d.say(NOTHING_SAID);
      return;
    }
    d.set(withSaid({ ...r, asking: about }, `dismissing: ${about.claim} · say why in the composer`));
    d.focus('input');
  };

  /** Moving and leaving are about the pane; everything else is about the hunk in front of you, which is looked
   *  up once and skipped where there is none. Two tables rather than one switch: the switch grew past the
   *  complexity cap when `x` and `m` joined it, and what each key does is more legible as a row anyway. */
  const ON_PANE: Readonly<Record<string, (r: Review, action: NonNullable<ReviewAction>) => void>> = {
    // Back to the cockpit as it was (T64 row 4): the pane is a screen over the cockpit, and leaving it used to
    // land on the tasks board, one screen further than you came from.
    leave: () => {
      d.set(null);
      d.focus('input');
    },
    move: (r, action) => {
      d.set(atHunk(r, action.kind === 'move' ? action.delta : 0));
    },
    dismiss: askWhy,
  };

  const ON_HUNK: Readonly<Record<string, (r: Review, hunk: ReviewHunk) => Promise<void> | void>> = {
    keep: (r, hunk) => {
      d.set(atHunk(settled(r, hunk.index), 1));
    },
    reject: rejectHunk,
    edit: editHunk,
  };

  const act = async (r: Review, action: NonNullable<ReviewAction>): Promise<void> => {
    const onPane = ON_PANE[action.kind];
    if (onPane !== undefined) {
      onPane(r, action);
      return;
    }
    if (action.kind === 'merge') {
      await mergeIt(r);
      return;
    }
    const hunk = current(r);
    if (hunk !== null) await ON_HUNK[action.kind]?.(r, hunk);
  };

  /** `m`: the review is over and the work goes in. **The cockpit is back first**, and that is not a nicety: the
   *  review is drawn as a full screen (`frame.ts SCREENS`), and so is the tasks board Esc leaves it to, so a
   *  merge that raises the dirty card from either would put a card nobody can see behind a screen nobody can
   *  answer it from. `input` is the cockpit, which is where a card is drawn and where the corner is. */
  const mergeIt = async (r: Review): Promise<void> => {
    d.set(null);
    d.focus('input');
    const done = await d.client.call('task.merge', { taskId: r.taskId });
    d.say(done.ok ? String(done.value) : done.error);
  };

  const dismiss = async (why: string): Promise<void> => {
    const r = d.get();
    const about = asking(r);
    if (r === null || about === null) return;
    // `asking` is cleared either way: a dismissal the daemon refused must not leave the composer eating your
    // next line (M1's shape). The review is where you were, and that is where the answer puts you back.
    await acted({ method: 'task.dismiss', params: { taskId: r.taskId, at: about.at, why } }, () => ({ ...r, asking: null }));
    d.focus('review');
  };

  return {
    dismiss,
    open: async (taskId) => {
      // Every hunk: the pane steps through the whole change, not the part the diff pane opens on.
      const answered = await d.client.call('task.hunks', { taskId, all: true });
      const parsed = answered.ok ? reviewAnswer.safeParse(answered.value) : null;
      if (parsed?.success !== true || parsed.data.hunks.length === 0) {
        // **The findings come back in the same answer, and used to be thrown away with it** (row 2): `^G` on a
        // task whose branch no longer diffs — merged, reverted, its base moved — said "nothing changed on that
        // branch" over three standing `must-fix`. There are no hunks to walk, so there is no pane; the list is
        // said instead, which is the whole of what is left to read.
        d.say(answered.ok ? nothingToWalk(parsed?.success === true ? parsed.data : { findings: [] }) : answered.error);
        return;
      }
      d.set(startReview(taskId, parsed.data));
      d.focus('review');
    },
    onKey: async (input, key) => {
      const r = d.get();
      if (r === null) return;
      // `m` and `r` ask for a second press (`confirmKey`): the first only arms, and says so where you are looking.
      const step = confirmKey(r, reviewKey(input, key), input);
      if (step.review !== r) d.set(step.review);
      if (step.action !== null) await act(step.review, step.action);
      else if ((step.review.armed ?? null) !== null) d.say(step.review.said);
    },
  };
};
