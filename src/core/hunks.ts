// A diff as hunks you can act on one at a time (§12 phase 4). Reading a review is not the same as agreeing with
// it: without a way to take one hunk back, disagreeing with a single line means opening your editor — and once
// the editor is open so is git, and R26 is broken.
//
// Pure text in, pure text out. Rejecting a hunk produces the reverse patch for that hunk alone, which git can
// apply on the task's branch as a commit of yours; nothing here rewrites history or touches the working tree.
export type Hunk = {
  readonly index: number;
  readonly file: string;
  /** The `@@` header, verbatim: git needs it back exactly as it was to apply anything. */
  readonly header: string;
  readonly lines: readonly string[];
  readonly added: number;
  readonly removed: number;
};

const FILE = /^(?:---|\+\+\+) [ab]\/(.+?)\t?$/u;
const HEADER = /^@@ -(\d+)(?:,(\d+))? \+(\d+)(?:,(\d+))? @@/u;

/** How many lines this hunk claims on each side: the only reliable way to know where it ends. A removed line
 *  whose text begins with `---` is indistinguishable from git's own file header by shape alone — the counts in
 *  the `@@` line are what settle it. */
const budgetOf = (header: string): { old: number; next: number } => {
  const m = HEADER.exec(header);
  return { old: Number(m?.[2] ?? '1'), next: Number(m?.[4] ?? '1') };
};

const spend = (budget: { old: number; next: number }, line: string): { old: number; next: number } => ({
  old: budget.old - (line.startsWith('+') ? 0 : 1),
  next: budget.next - (line.startsWith('-') ? 0 : 1),
});

/** A hunk while its lines are read: they are added in place (row 41) — a hunk copied whole for each of its lines cost
 *  the square of it, and the 40,000-line file a worker writes is one hunk. */
type Draft = { readonly index: number; readonly file: string; readonly header: string; readonly lines: string[]; added: number; removed: number };

const withLine = (h: Draft, line: string): void => {
  h.lines.push(line);
  if (line.startsWith('+')) h.added += 1;
  if (line.startsWith('-')) h.removed += 1;
};

/** Every hunk in a unified diff, in order, each remembering which file it belongs to. */
export const hunksOf = (diff: string): readonly Hunk[] => {
  const out: Hunk[] = [];
  let file = '';
  let current: Draft | null = null;
  let budget = { old: 0, next: 0 };
  const close = (): void => {
    if (current !== null) out.push(current);
    current = null;
  };
  for (const line of diff.split('\n')) {
    if (HEADER.test(line)) {
      close();
      current = { index: out.length, file, header: line, lines: [], added: 0, removed: 0 };
      budget = budgetOf(line);
      continue;
    }
    // Git's own `\ No newline at end of file` counts on neither side, and may follow a hunk's last line.
    if (current !== null && line.startsWith('\\')) {
      withLine(current, line);
      continue;
    }
    if (current === null || budget.old + budget.next <= 0) {
      close();
      // A removed file has a name only on its old side.
      if (line.startsWith('diff --git ')) file = '';
      file = FILE.exec(line)?.[1] ?? file;
      continue;
    }
    budget = spend(budget, line);
    withLine(current, line);
  }
  close();
  return out;
};

/** One line of a hunk, flipped: what taking it back means. Context lines are untouched. */
const flipped = (line: string): string => (line.startsWith('+') ? `-${line.slice(1)}` : line.startsWith('-') ? `+${line.slice(1)}` : line);

/** The `@@` header for the reverse of a hunk: the two sides swap, because the patch now runs the other way. */
const reversedHeader = (header: string): string => {
  const m = HEADER.exec(header);
  if (!m) return header;
  const [, oldStart = '0', oldCount, newStart = '0', newCount] = m;
  return `@@ -${newStart}${newCount === undefined ? '' : `,${newCount}`} +${oldStart}${oldCount === undefined ? '' : `,${oldCount}`} @@`;
};

/** Whether a side of the hunk is a file that is not there: `0,0` is git's word for it. */
const absent = (start: string | undefined, count: string | undefined): boolean => start === '0' && count === '0';

/** A patch that undoes exactly one hunk — what `git apply` is handed when you reject it. A hunk that made a whole file
 *  is taken back by removing it, and one that removed a whole file by bringing it back: `/dev/null` says so, where the
 *  plain sides left an empty file standing (task row 112 — an agent's work is mostly new files). git removes a file only
 *  while it holds exactly the hunk, so one written to since is refused rather than lost. */
export const reversePatch = (h: Hunk): string => {
  const m = HEADER.exec(h.header);
  const made = absent(m?.[1], m?.[2]);
  const removed = absent(m?.[3], m?.[4]);
  return [removed ? '--- /dev/null' : `--- a/${h.file}`, made ? '+++ /dev/null' : `+++ b/${h.file}`, reversedHeader(h.header), ...h.lines.map(flipped), ''].join('\n');
};


/** Where a hunk starts in the file it changes, so a finding on a line can be tied to the hunk that made it. */
export const startsAt = (h: Hunk): number => Number(HEADER.exec(h.header)?.[3] ?? '0');

/** Which hunk, said by what it *is* rather than where it was in the list.
 *
 *  Taking a hunk back adds a revert commit, so that hunk leaves the branch's diff and every later one shifts
 *  down a place. A caller holding a list from before — the review pane holds one for as long as you are in it —
 *  then asks for hunk 2 and gets what used to be hunk 3, reverted and committed, silently, on the developer's
 *  own branch. Position is not identity when the list can change under you (R20 review). */
export type WantedHunk = { readonly file: string; readonly lines: readonly string[] };

const same = (h: Hunk, want: WantedHunk): boolean => h.file === want.file && h.lines.length === want.lines.length && h.lines.every((line, i) => line === want.lines[i]);

/** A hunk found to take back: its file, where it starts there, and the patch that undoes it. */
export type Taken = { readonly file: string; readonly at: number; readonly patch: string };

/** The wanted hunk in `diff`, ready to take back — or null once it is not in it any more: the work has moved on. */
export const takeBack = (diff: string, want: WantedHunk): Taken | null => {
  const hunk = hunksOf(diff).find((h) => same(h, want));
  return hunk === undefined ? null : { file: hunk.file, at: startsAt(hunk), patch: reversePatch(hunk) };
};

/** A must-fix's own check, as its reviewer wrote it: a NEW test file, its source, and the command that runs only it. */
export type FindingCheck = { readonly file: string; readonly content: string; readonly run: string };

/** Where a finding is, as every list says it: its file and line, the file alone, or, with neither, the whole change. */
export const placeOf = (f: { readonly path: string; readonly line: number }): string => (f.path === '' ? 'the whole change' : f.line > 0 ? `${f.path}:${String(f.line)}` : f.path);
/** A finding on one line of a brief or a card: its place, then its claim. */
export const claimAt = (f: { readonly path: string; readonly line: number; readonly claim: string }): string => `${placeOf(f)}${f.path === '' ? ':' : ''} ${f.claim}`;

/** `superseded`: the user overruled it, and why — kept on the record, never blocking, never raised again.
 *  `fix`: the fix task the verdict filed for it — once that fix is in the branch being merged, it is settled.
 *  `check`: the test that fails while the defect is there (`round-check.ts`); a must-fix without one is a note.
 *  `unfixed`: a must-fix set down as a note with nothing showing it fixed, in its reviewer's own words (`severity.ts`).
 *  `fixed`: one its own check showed fixed, in the same words. */
export type Finding = { readonly path: string; readonly line: number; readonly severity: string; readonly claim: string; readonly superseded?: string; readonly fix?: string; readonly unfixed?: string; readonly fixed?: string; readonly check?: FindingCheck | null | undefined; /** A change nobody asked for, as its reviewer marked it (`workers/report.ts UNASKED_MARK`), and its effect. */ readonly unasked?: 'harmless' | 'changes-behaviour' | undefined; readonly effect?: string | undefined };

