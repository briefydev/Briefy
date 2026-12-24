// The diff pane's change, a file at a time (2026-09-24, #83). `task.hunks` answers the pane with every file git
// changed and the hunks of the files that fit; a file past them is fetched here the moment its row is opened.
// Nothing waits on it: the row says `loading…` for the one frame or two the daemon takes, and the list — and so
// every row's place — is whole from the first answer, so scrolling never jumps when a body lands.
import type { Client } from '../ui/client.js';
import type { Ui } from '../ui/keymap.js';
import type { DiffView, Extra } from '../ui/live.js';
import type { ReviewHunk } from '../ui/review.js';
import { reviewAnswer } from '../ui/review-wire.js';
import { foldKey } from '../ui/screens/diff.js';
import { askedFrom, type Routed } from './attached-reads.js';
import type { Result } from '../core/result.js';

type Counted = { readonly file: string; readonly added: number; readonly removed: number };
type Answer = { readonly hunks: readonly ReviewHunk[]; readonly files?: readonly Counted[] | undefined; readonly quiet?: readonly Counted[] | undefined; readonly uncommitted?: readonly string[] | undefined; readonly findings?: NonNullable<DiffView['review']>['findings']; readonly reviewer?: string; readonly checkout?: string };

/** A whole-list answer over what the client held. The files it carries hunks for are loaded; a file it left out
 *  keeps the hunks fetched for it before, shown until its own fetch replaces them — a poll while the worker
 *  writes must not blank an open file for a frame. `seq` moves, so every open file is asked again. */
/** The answer's lock files and its checkout's uncommitted ones, where it names any. */
const besideOf = (a: Answer): Pick<DiffView, 'quiet' | 'uncommitted'> => ({ ...(a.quiet === undefined || a.quiet.length === 0 ? {} : { quiet: a.quiet }), ...(a.uncommitted === undefined || a.uncommitted.length === 0 ? {} : { uncommitted: a.uncommitted }) });

export const diffFromAnswer = (prev: DiffView | null, taskId: string, a: Answer): DiffView => {
  const review = a.findings === undefined ? {} : { review: { findings: a.findings, reviewer: a.reviewer ?? '', checkout: a.checkout ?? '' } };
  const beside = besideOf(a);
  if (a.files === undefined) return { taskId, hunks: a.hunks, ...review, ...beside };
  const loaded = new Set(a.hunks.map((h) => h.file));
  const listed = new Set(a.files.map((f) => f.file));
  const kept = prev?.taskId === taskId ? prev.hunks.filter((h) => !loaded.has(h.file) && listed.has(h.file)) : [];
  return { taskId, hunks: [...a.hunks, ...kept], files: a.files, loaded: [...loaded], seq: (prev?.taskId === taskId ? (prev.seq ?? 0) : 0) + 1, ...review, ...beside };
};

/** One file's own answer, put in: its hunks replace whatever was held for it, and it is loaded. */
const withFile = (d: DiffView, file: string, hunks: readonly ReviewHunk[]): DiffView => ({
  ...d,
  ...(d.fileErrors === undefined ? {} : { fileErrors: Object.fromEntries(Object.entries(d.fileErrors).filter(([path]) => path !== file)) }),
  hunks: [...d.hunks.filter((h) => h.file !== file), ...hunks],
  loaded: [...(d.loaded ?? []).filter((f) => f !== file), file],
});

const fileAnswer = (diff: DiffView, file: string, answer: Result<unknown, string>): DiffView => {
  const shaped = reviewAnswer.safeParse(answer.ok ? answer.value : null);
  return shaped.success ? withFile(diff, file, shaped.data.hunks) : { ...diff, fileErrors: { ...diff.fileErrors, [file]: `could not load ${file}: ${answer.ok ? 'the answer was not a diff' : answer.error}` } };
};

/** What the effect reads and writes: any extra that holds a change — the client's own `Extra`, or a test's. */
type Holds = Pick<Extra, 'diff'>;
type Deps<X extends Holds> = EffectDeps<{ readonly attached_seq: number; readonly ui: Pick<Ui, 'diffFolds'> }, X>;

/** What a fetch that fills one of the client's extras reads and writes: the daemon, the state it keys on, the
 *  extra it fills, and the one call that asks for a frame. The PR list's fetch has the same shape (`prs-fetch.ts`). */
export type EffectDeps<S, X> = {
  readonly client: Pick<Client, 'call'>;
  readonly state: () => S & { readonly extra: X };
  readonly setExtra: (f: (x: X) => X) => void;
  readonly changed: () => void;
  /** Where an answer lands (`attached-reads.ts Asked`); absent, one for an attachment since left is dropped. */
  readonly asked?: NonNullable<Routed<X>['asked']>;
};

/** Every open file the pane holds no whole hunks for, asked once per whole-list answer and attachment: a project you
 *  move to asks its own, even where its kept list has the same task and `seq` as the one left (task row 112). */
export const diffFilesEffect = <X extends Holds>(d: Deps<X>): (() => void) => {
  const asked = new Set<string>();
  return () => {
    const { ui, extra, attached_seq } = d.state();
    const diff = extra.diff;
    if (diff?.files === undefined) return;
    const loaded = new Set(diff.loaded ?? []);
    for (const { file } of diff.files) {
      if (ui.diffFolds[foldKey(diff.taskId, file)] !== true || loaded.has(file)) continue;
      const { taskId, seq } = diff;
      const to = askedFrom(d, taskId);
      const key = `${String(attached_seq)}:${to.folder}:${taskId}:${String(seq ?? 0)}:${file}`;
      if (asked.has(key)) continue;
      asked.add(key);
      void d.client.call('task.hunks', { taskId, file }).catch((error: unknown) => ({ ok: false as const, error: error instanceof Error ? error.message : String(error) })).then((r) => {
        // Where it was asked: a project since left keeps it in its cache. A late answer for a list that has since
        // moved on is dropped: the newer list asks again.
        if (to.put((x) => (x.diff?.taskId === taskId && x.diff.seq === seq ? { ...x, diff: fileAnswer(x.diff, file, r) } : x))) d.changed();
      });
    }
  };
};
