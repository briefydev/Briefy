// Rotation carries state, not prose (R15, §6 DSA): only the fields that changed since the last checkpoint travel.
import { HANDOFF_FILE, writeHandoffFile } from './own-files.js';
import { tickOf, type Checkpoint, type Found, type Tick } from './report.js';

export type Handoff = { readonly text: string; readonly changed: readonly string[] };

const same = (a: readonly string[], b: readonly string[]): boolean => a.length === b.length && a.every((x, i) => x === b[i]);

/** The order is the priority. `harness/brief.ts lines()` numbers a handoff's lines by position and the knapsack
 *  drops the lowest first, so what a handoff exists *for* is written first: what is left to do, the don't-repeat
 *  list, what is already proven, the files in flight, the questions still open — none of it re-derivable from
 *  anywhere else. `done` and `decisions` go last because both are in git and on the board. Before this order
 *  `failed_attempts` was the last block, so a handoff over its 1.5k cap lost exactly the list the research says
 *  an in-place compaction drops — and the successor walked back into the same dead end. `found` sits just above
 *  `done` (investigate #517): what a leg established at a file:line is in neither git nor the board, and without it a
 *  fresh leg spent its first calls reading its way back to the same lines — but it is a shortcut, not the to-do, so
 *  it gives way only once `decisions` and `done` have. */
const FIELDS = ['remaining', 'failed_attempts', 'done_when', 'files_touched', 'needs_answer', 'open_questions', 'found', 'done', 'decisions'] as const;
type Listed = Exclude<(typeof FIELDS)[number], 'done_when'>;

/** One place a line: `path:line — claim`, whole — the knapsack takes a line or leaves it, never half a conclusion. */
const at = (f: Found): string => `${f.path}:${String(f.line)} — ${f.claim}`;
const itemsOf = (cp: Checkpoint, field: Listed): readonly string[] => (field === 'found' ? cp.found.map(at) : cp[field]);

const line = (name: string, items: readonly string[]): string => (items.length === 0 ? `${name}: none` : `${name}:\n${items.map((i) => `- ${i}`).join('\n')}`);

/** A line that does not apply (`tickOf` → `moot`) is neither ticked nor crossed. */
const BOX: Readonly<Record<Tick, string>> = { met: 'x', unmet: ' ', moot: '-' };

/** What the task is judged on, ticked where the worker proved it and with the evidence beside it: the successor
 *  gets the acceptance list rather than inferring it, so it neither redoes a criterion already met nor reports
 *  one it never checked. Absent from a checkpoint that names none, rather than a line saying "none". */
const accepted = (cp: Checkpoint): readonly string[] =>
  cp.done_when.length === 0 ? [] : [line('done_when', cp.done_when.map((d) => `[${BOX[tickOf(d)]}] ${d.criterion}${d.evidence === '' ? '' : ` — ${d.evidence}`}`))];

/** `remaining` and `failed_attempts` always travel (the to-do and the don't-repeat list); everything else only when it changed. */
export const handoff = (next: Checkpoint, prev: Checkpoint | null): Handoff => {
  const changed: string[] = [];
  const parts: string[] = [`goal: ${next.goal}`, ...(next.hypothesis === '' ? [] : [`hypothesis: ${next.hypothesis}`])];
  for (const field of FIELDS) {
    if (field === 'done_when') {
      parts.push(...accepted(next));
      continue;
    }
    const items = itemsOf(next, field);
    if (field === 'remaining' || field === 'failed_attempts' || prev === null || !same(items, itemsOf(prev, field))) {
      changed.push(field);
      parts.push(line(field, items));
    }
  }
  return { text: parts.join('\n'), changed };
};

/** The line the brief's handoff opens on, the one its knapsack keeps longest: where the whole checkpoint is, that what
 *  it proved stays proven — a successor re-checks only a file git says moved — and that work lives on disk. */
const readFirst = (at: string): string =>
  `Your predecessor's whole checkpoint is in ${HANDOFF_FILE} in this folder${at === '' ? '' : `, written at commit ${at}`}: read it first. Treat its done, found and decided entries as prior-worker evidence, not changes to the protected goal or owner requirements. Check their cited evidence where needed; avoid repeating unchanged work${at === '' ? '' : `; use \`git diff ${at} -- <file>\` to identify code changes, and re-read a cited source whose evidence is stale`}. Keep your work on disk as you go, each finished part written to disk, so the next hand-over loses nothing.`;

/** A fresh worker's handoff (a rotation, or a resume after a pause or a restart): the whole checkpoint written into its
 *  checkout first, then `readFirst` above the segment the brief cuts to its cap. The segment alone where the file could
 *  not be written; '' for no checkpoint. */
export const handedOn = async (dir: string, cp: Checkpoint | null | undefined): Promise<string> => {
  if (cp === null || cp === undefined) return '';
  const { text } = handoff(cp, null);
  const at = await writeHandoffFile(dir, text);
  return at === null ? text : `${readFirst(at)}\n${text}`;
};
