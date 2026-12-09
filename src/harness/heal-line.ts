// **How a heal is known** — its own first words, filed by `main-watch.ts healLine` and read back here. A leaf of its own
// so the budget reader (`heal-charge.ts`, read by `spend.ts`) can tell a heal without loading the watch.
import { parseBriefLine, structuredIntent } from '../core/intent.js';

/** How many hex digits of a commit a heal's line and its alerts say. */
export const SHORT = 8;

/** A red check as the heal reads it: its words, and — where it named its failing test files — those still red alone with
 *  the command that runs only them. */
export type Red = { readonly name: string; readonly evidence: string; readonly slow?: string; readonly alone?: { readonly files: readonly string[]; readonly run: string } };

/** The heal's own first words: what `look` knows a heal by, so one red tip is healed once. One spelling (R7): `isHealLine`
 *  reads the same two pieces back. */
const HEAL = 'Fix ';
const RED_AT = ': it is red at ';
export const healOf = (branch: string, sha: string): string => `${HEAL}${branch}${RED_AT}${sha.slice(0, SHORT)}`;

/** The same task labels, headings and bullets the filing parser accepts, without searching later brief fields. */
export const healAsk = (brief: string): string => structuredIntent({ task: parseBriefLine(brief).task, constraints: [], doneWhen: [] }).task;

/** Is this a heal's line — a fix for a red branch? The queue puts it ahead of reviews and new work (S58, `gate.ts`). A
 *  branch name holds no space, so a sentence that happens to say "it is red at" is not one. */
export const isHealLine = (line: string): boolean => {
  const head = healAsk(line);
  const at = head.indexOf(RED_AT);
  return head.startsWith(HEAL) && at > HEAL.length && !head.slice(HEAL.length, at).includes(' ');
};

/** The heal's task as `healLine` wrote it: `briefLine` frames its later lines (`| `), so it is read back the same way. */
export const healTask = (brief: string): string => parseBriefLine(brief).task;

/** The commit a heal was filed at, as its own line says it, or null for a line that is no heal's. */
export const healedAt = (brief: string): string | null => {
  if (!isHealLine(brief)) return null;
  const head = healAsk(brief);
  return head.slice(head.indexOf(RED_AT) + RED_AT.length).slice(0, SHORT);
};
