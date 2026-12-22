// What a worker is called (task row 66, the owner 2026-10-06: "someone may want to rename the workers for both briefy
// and agents workers"): one name of yours on the task, kept by the daemon and never asked of the agent's CLI, so it is
// the same for Briefy's own workers and for every CLI a room runs. The number stays the handle a link, a branch and a log
// use; the name is the label beside it, and a word every command that takes a task takes too (`front-commands.ts`).
// Pure: the daemon's `/rename`, the client's `^A ,` and the row menu read these rules from here (R7).
import { slugOf } from './branch.js';

/** The longest a name may be: a sidebar row holds about this much beside its number and its state word. */
export const NAME_CHARS = 24;

/** What a room is called on the board before a prompt names it (task row 64: no "room" on screen): its CLI's name,
 *  yours to drive. A row an older daemon titled `room · <cli>` is untitled too. */
export const UNTITLED = ' · yours to drive';
export const untitled = (brief: string): boolean => brief.endsWith(UNTITLED) || brief.startsWith('room · ');

/** The words a task's place in a command also reads as something else: `/kill all`, `/review on|off`, `/review pr`. */
const SLOT_WORDS: ReadonlySet<string> = new Set(['all', 'on', 'off', 'pr', 'prs']);
/** A task's number (`57`, `#57`) or a goal's (`g1`): the handles a name must never be mistaken for. */
const HANDLE = /^(?:#?\d+|g\d+)$/iu;
/** What cannot be seen or is not text: control characters (ESC among them) and format characters (zero-width, bidi). */
const INVISIBLE = /[\p{Cc}\p{Cf}]/gu;
/** Under this many words a line names no work: `hi`, `continue`, `yes`. */
const NAMING_WORDS = 2;

/** A name as typed, made one word you can type back: every run of spaces one `-`, what cannot be seen dropped, no `-`
 *  doubled or at either end. Case is kept as written; it is compared without it (`sameName`). */
export const nameOf = (said: string): string =>
  said
    .split(/\s+/u)
    .join('-')
    .replace(INVISIBLE, '')
    .replace(/-{2,}/gu, '-')
    .replace(/^-|-$/gu, '');

/** Two names are one when they read the same whatever their case: `ETH-check` is taken where `eth-check` is. */
export const sameName = (a: string, b: string): boolean => a !== '' && a.toLowerCase() === b.toLowerCase();

/** The task of these that goes by `word`, or null. A number is never a name (`nameRefusal`), so a word that reads as one
 *  is left to be read as one: names cannot take a number's place. */
export const namedTask = (rows: readonly { readonly id: string; readonly name: string }[], word: string): string | null =>
  HANDLE.test(word) ? null : (rows.find((r) => sameName(r.name, word))?.id ?? null);

/** Whether a word stands where a command takes a task: a handle, or the name one of these workers goes by. */
export const namesTask = (word: string, names: readonly string[]): boolean => HANDLE.test(word) || names.some((name) => sameName(name, word));

/** Why `name` cannot be a worker's name, or '' where it can. `heldBy`: the task of this project already going by it. */
export const nameRefusal = (name: string, heldBy: string | null): string => {
  const chars = Array.from(name).length;
  if (name === '') return 'nothing is left of that name once what cannot be seen is gone';
  if (chars > NAME_CHARS) return `a name is at most ${String(NAME_CHARS)} characters — ${name} has ${String(chars)}`;
  if (HANDLE.test(name)) return `${name} reads as a task's or a goal's number — a name needs a word`;
  if (SLOT_WORDS.has(name.toLowerCase())) return `${name} already means something where a command takes a task — pick another`;
  return heldBy === null ? '' : `#${heldBy} here already goes by ${name}`;
};

/** Whether a line asks for something rather than greets: two words or more. An agent's first `hi` names nothing, so
 *  its title waits for the prompt that does (`rooms.ts asked`). */
export const namesWork = (line: string): boolean => line.trim().split(/\s+/u).filter((w) => w !== '').length >= NAMING_WORDS;

/** A name for a task that has none, made for free from its line the way its branch is (`branch.ts slugOf`): whole words,
 *  as many as fit. '' where the line names no work — an agent nothing has been asked yet, or a `hi`. */
export const suggestedName = (brief: string): string => {
  if (untitled(brief)) return '';
  const kept: string[] = [];
  for (const word of slugOf(brief).split('-')) {
    if ([...kept, word].join('-').length > NAME_CHARS) break;
    kept.push(word);
  }
  return kept.length >= NAMING_WORDS ? kept.join('-') : '';
};

/** What the rename box opens on (task row 113 — `^A ,` and the row menu's `rename it` left a `/rename` line in the
 *  composer before): the task's own name, or the suggestion, to keep or change — '' for you to type one. */
export const renameFill = (t: { readonly name?: string; readonly brief?: string } | undefined): string => {
  const name = t?.name ?? '';
  return name !== '' ? name : suggestedName(t?.brief ?? '');
};
