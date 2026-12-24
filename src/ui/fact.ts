// What a tool call and its result say on one line (§4a C2, E38 "nothing raw"). A report is rendered; a
// `JSON.stringify` on screen is a bug, not a fallback — the reader wants the fact, not the payload.
//
// The rule is the same both ways: pull out the one number or path that says what happened, and where there is
// no such thing, say the shape rather than print it.
import { pushedOnlyHeadline } from '../harness/pr-publication-remote.js';
import { gitSaid, plainly } from '../core/sentences.js';
import { plural } from '../core/words.js';
import { hostOf } from './doing-words.js';

const CHARS = 60;
/** `task` is the delegate's ask (row 4), `verb` the act's, `args` git's, `command` the shell's (task row 84), `do`,
 *  `read` and `check` the browser's and `url` the web's (task row 100; the row read `do · url`): the one argument each of
 *  those is about. */
const PATH_KEYS = ['path', 'file', 'query', 'pattern', 'dir', 'text', 'name', 'id', 'task', 'verb', 'args', 'command', 'do', 'read', 'check', 'url', 'description'];
/** A count by what it counts: `1 line`, `3 files`, `2 found`. */
const COUNT_KEYS: readonly (readonly [string, (n: number) => string])[] = [
  ['lines', (n) => plural(n, 'line')],
  ['hits', (n) => plural(n, 'hit')],
  ['files', (n) => plural(n, 'file')],
  ['count', (n) => `${String(n)} found`],
  ['items', (n) => plural(n, 'item')],
];

const clip = (text: string): string => (text.length > CHARS ? `${text.slice(0, CHARS - 1)}…` : text);

const isRecord = (value: unknown): value is Record<string, unknown> => typeof value === 'object' && value !== null && !Array.isArray(value);

const scalar = (value: unknown): string | null => {
  if (typeof value === 'string') return value;
  if (typeof value === 'number' || typeof value === 'boolean') return String(value);
  return null;
};

/** A scalar's first line with words on it, or null when the value is not a scalar: `npm test`'s output opens on a blank
 *  line, and its row read `⎿` over nothing (the first-time walk, 2026-11-28). */
const firstLine = (value: unknown): string | null => {
  const direct = scalar(value);
  return direct === null ? null : (direct.split('\n').find((l) => l.trim() !== '')?.trim() ?? '');
};

/** What a call was given: the path, the query, the one argument a reader recognises. */
export const argOf = (value: unknown): string => {
  const direct = firstLine(value);
  if (direct !== null) return direct;
  if (!isRecord(value)) return Array.isArray(value) ? `${String(value.length)} items` : '';
  for (const key of PATH_KEYS) {
    const raw = value[key];
    // git's `args` is the line as words: `log --oneline -5`, never `2 items`.
    const found = Array.isArray(raw) && raw.every((a) => typeof a === 'string') ? raw.join(' ') : scalar(raw);
    if (found !== null && found !== '') return found.split('\n')[0] ?? '';
  }
  return Object.keys(value).join(' · ');
};

/** A change's answer (task row 100): the lines it put in and took out — `+2 −1`, `+2`, `−3` — never a `−0`. */
const changeOf = (v: Readonly<Record<string, unknown>>): string | null => {
  const { added, removed } = v;
  if (typeof added !== 'number' || typeof removed !== 'number') return null;
  return [...(added > 0 || removed === 0 ? [`+${String(added)}`] : []), ...(removed > 0 ? [`−${String(removed)}`] : [])].join(' ');
};

/** **A browser goal's answer** (task row 100; the row read `done · line · findings · cost · thoughtMs …`, its keys): the
 *  head of its line — `done`, `not done`, `holds` — then its steps and where it ended, or why it did not get there. The
 *  rest of the line is the goal again, which the call's own row already says. */
const outcomeOf = (v: Readonly<Record<string, unknown>>): string | null => {
  if (typeof v['done'] !== 'boolean' || typeof v['line'] !== 'string') return null;
  const head = v['line'].slice(0, Math.max(0, v['line'].indexOf(': ')));
  const steps = / · (\d+ steps?) · \d+ turns?/u.exec(v['line'])?.[1] ?? '';
  const where = !v['done'] && typeof v['why'] === 'string' ? v['why'] : typeof v['at'] === 'string' ? hostOf(v['at']) : '';
  return clip([head, steps, where].filter((w) => w !== '').join(' · '));
};

/** The counts an answer carries, each by what it counts, or null where it carries none. */
const countsOf = (v: Readonly<Record<string, unknown>>): string | null => {
  const counts = COUNT_KEYS.flatMap(([key, said]) => {
    const n = v[key];
    return typeof n === 'number' ? [said(n)] : Array.isArray(n) ? [said(n.length)] : [];
  });
  return counts.length === 0 ? null : clip(counts.join(' · '));
};

/** The words an answer says of itself, its first line — or, where it says none, its shape. */
const saidOf = (v: Readonly<Record<string, unknown>>): string => {
  const text = scalar(v['text']) ?? scalar(v['summary']) ?? scalar(v['result']);
  return text === null ? clip(Object.keys(v).join(' · ')) : clip(text.split('\n')[0] ?? '');
};

/** **What a call made, as Briefy measured it** (`harness/made-here.ts`): `made Exports/a.csv · 61 rows · 5 columns`, one
 *  line a file, and the count of the rest. */
const MADE = /^(?:(?:made|changed|moved) \S.* · \S.*|and \d+ more files? made or changed)$/u;
const madeOf = (value: unknown): readonly string[] => {
  if (typeof value === 'string') return value.split('\n').map((l) => l.trim()).filter((l) => MADE.test(l));
  return isRecord(value) && typeof value['made'] === 'string' ? [value['made']] : [];
};
/** **What a failed call made, beside why it failed** (the matrix's dzpptx: the line wrote its deck, then a check in it
 *  failed, and the row said only the failure — the deck's slide count, on its answer, was nobody's to see). */
export const failedMade = (value: unknown): readonly string[] => (isRecord(value) && typeof value['error'] === 'string' ? madeOf(value['error']) : []);

/** What a call came back with: a count where there is one, the first line where there is not, never the JSON — and
 *  what it made, measured, said in full beside it (the 17-job matrix, 2026-11-30: a CSV's measured line stood at the
 *  end of the answer, under the one line its row shows, and nobody saw it). */
export const factOf = (value: unknown): string => {
  const made = madeOf(value);
  const first = firstLine(value);
  const fact = first !== null && MADE.test(first) ? '' : factBefore(value);
  return [...(fact === '' ? [] : [fact]), ...made].join(' · ');
};
const factBefore = (value: unknown): string => {
  const direct = firstLine(value);
  if (direct !== null) return clip(direct);
  if (Array.isArray(value)) return plural(value.length, 'item');
  if (!isRecord(value)) return '';
  return changeOf(value) ?? outcomeOf(value) ?? countsOf(value) ?? saidOf(value);
};

/** What a failed call said, or null for one that did not fail. The dispatcher's `{ error }` is the one shape a
 *  refusal or a throw takes on the wire; its words are said the way a person reads them — the machine's own
 *  prefix and the command echoed back are dropped (`sentences.ts`) — and not clipped to a count's width: the
 *  reason is the whole fact here, and `git init failed: Command failed: git init -q /Users/…` cut off at the path
 *  told the owner nothing (2026-09-21). */
export const failureOf = (value: unknown, tool: string): string | null => {
  if (!isRecord(value) || typeof value['error'] !== 'string') return null;
  return gitSaid(plainly(value['error']), tool);
};

/** Whether a failed call never ran, by the mark its result carries, never by its words. */
export const refusedIn = (value: unknown): { readonly refused?: true } => (isRecord(value) && value['refused'] === true ? { refused: true } : {});

/** A pull request asked for where origin is no GitHub: the push alone, read off the whole answer before it is clipped. */
export const didOf = (e: { readonly name: string; readonly output?: unknown }): { readonly did?: string } => {
  const did = e.name === 'act' && typeof e.output === 'string' ? pushedOnlyHeadline(e.output) : null;
  return did === null ? {} : { did };
};
