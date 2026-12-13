// Links (T18 row 7): a `path:line` in a reply or a change is a hyperlink to the file, as OSC 8 — the terminal
// opens it where it takes them (kitty, iTerm2, WezTerm, Ghostty, foot, Windows Terminal), and it is plain text
// everywhere else. A `file://` URL with the line as its fragment: the one form every opener reads the path of.
import { resolve } from 'node:path';
import type { Cell } from './paint/model.js';

/** A goal's id whose number is `digits`, standing alone: never a word's tail (`img12`) or a path's (`v2/g1`). The one
 *  shape of a goal id, read by `ID_REF` (what a press opens) and `GOAL_HANDLE` (a handle `namesWork` reads). */
const goalId = (digits: string): string => String.raw`(?<![\p{L}\p{N}_/.#-])g${digits}(?![\p{L}\p{N}_])`;

/** **What a press in the chat opens, named in its words** (T19 row 7): a task, `#12` — its digits the first group — or a
 *  goal, `g125`, the second, never a word's tail (`img12`) or a path's (`v2/g1`). Inked in the link's accent where it is
 *  said (`screens/blocks.ts`, `screens/news-said.ts`), and the row's press (`conversation.ts taskLinked`). */
export const ID_REF = new RegExp(String.raw`#(\d+)\b|(${goalId(String.raw`\d+`)})`, 'u');

/** A piece of work named by its handle: a goal's or a task's id (`g123`, `#12`, `task 12`, `goal g4`), an id placeholder
 *  (`gN`, `#N`), or a branch (`carry/…`, `feat/…`, `fix/…`, `queue/…`) — what a pull request's body reads past
 *  (`harness/pr-body.ts`). Nothing rewrites a title or a subject that holds one: it keeps the words as written. */
const GOAL_HANDLE = String.raw`(?:\bgoal )?${goalId(String.raw`(?:\d+|N)`)}`;
const TASK_HANDLE = String.raw`(?:\btask )?#(?:\d+|N)(?![\p{L}\p{N}_])|\btask \d+\b`;
const BRANCH_HANDLE = String.raw`(?:\bbranch )?(?<![\p{L}\p{N}_/.-])(?:carry|feat|fix|queue)\/[\p{L}\p{N}_.-]+(?:\/[\p{L}\p{N}_.-]+)*`;
const HANDLE = new RegExp(`${GOAL_HANDLE}|${TASK_HANDLE}|${BRANCH_HANDLE}`, 'u');

/** Whether `text` names a piece of work by its handle (`HANDLE`). */
export const namesWork = (text: string): boolean => HANDLE.test(text);

/** The URL of a file in a folder, at a line where one is named. */
export const fileUrl = (repoPath: string, file: string, line?: number): string => `file://${resolve(repoPath, file)}${line === undefined ? '' : `#L${String(line)}`}`;

/** `src/limit.ts:22` inside prose: a path with an extension, a colon, a line — not glued to a word or a URL. */
const PATH_LINE = /(?<![\w/:.-])((?:[\w.-]+\/)*[\w-]+\.\w+):(\d+)(?![\w:])/gu;
const HAS_ONE = new RegExp(PATH_LINE.source, 'u');

/** The cells with every `path:line` they carry as its own linked cell, in the run's own ink: prose around it
 *  keeps its cell, the reference becomes one that opens. Cells that already link, or that are not text, pass. */
export const linkedCells = (cells: readonly Cell[], repoPath: string): readonly Cell[] =>
  cells.flatMap((cell) => {
    if (cell.link !== undefined || !HAS_ONE.test(cell.text)) return [cell];
    const out: Cell[] = [];
    let at = 0;
    for (const m of cell.text.matchAll(PATH_LINE)) {
      if (m.index > at) out.push({ ...cell, text: cell.text.slice(at, m.index) });
      out.push({ ...cell, text: m[0], link: fileUrl(repoPath, m[1] ?? '', Number(m[2])) });
      at = m.index + m[0].length;
    }
    if (at < cell.text.length) out.push({ ...cell, text: cell.text.slice(at) });
    return out;
  });
