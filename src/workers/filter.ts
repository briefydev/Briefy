// Tool output filtering (pain 4, E16): what a worker reads back from a command is capped and de-noised before
// it costs context — ANSI stripped, repeated lines folded, a long output keeps its head and its tail.
import { RAW, WORKER } from '../core/budgets.js';
import type { TestRun } from '../core/events.js';
import { isObject } from '../core/schema.js';
import { testRunOf } from '../core/check-words.js';
import { credentialsHidden, isCredential, knownIn, passesHidden } from '../core/secrets.js';
import { secretsKnown } from '../providers/keys.js';

const ANSI = /\u001b\[[0-9;?]*[ -/]*[@-~]/gu;
/** A program's output without its colours: what a page that shows it as text should hold. */
export const withoutAnsi = (text: string): string => text.replace(ANSI, '');
const HEAD_SHARE = 0.6;
const REPEAT_MIN = 3;

/** A run of identical lines becomes one line plus a count once it is long enough to be noise. */
const flush = (out: string[], line: string, run: number): void => {
  if (run >= REPEAT_MIN - 1) out.push(`[… previous line repeated ${String(run)}× …]`);
  else for (let k = 0; k < run; k += 1) out.push(line);
};

const fold = (lines: readonly string[]): string[] => {
  const out: string[] = [];
  let run = 0;
  for (const [i, line] of lines.entries()) {
    if (line === lines[i - 1]) {
      run += 1;
      continue;
    }
    flush(out, lines[i - 1] ?? '', run);
    run = 0;
    out.push(line);
  }
  flush(out, lines.at(-1) ?? '', run);
  return out;
};

/** How much of a call's answer a pane draws: one line, clipped — enough to say what happened. Never the whole
 *  thing: a read returns a file and a build returns a log, and a pane that shows either is a pane you cannot
 *  read (§13, 7). */
const TAIL_CHARS = 72;
const ELLIPSIS = '…';

/** The first line of what a call gave back, clipped. It takes either shape the vendors hand back — a string, or
 *  a list of content blocks — because both adapters' streams draw into the one pane, and two spellings of "one
 *  line of it" is how they come to disagree about what a worker did (R7, P1). */
/** The words of what a call gave back, whichever shape the vendor hands it in — a string, or a list of content
 *  blocks — as one text. Both adapters' streams draw into the one pane, and two spellings of "the text of it"
 *  is how they come to disagree about what a worker did (R7, P1). */
const textOf = (content: unknown): string =>
  typeof content === 'string' ? content : Array.isArray(content) ? content.map((b) => (isObject(b) && b['type'] === 'text' && typeof b['text'] === 'string' ? b['text'] : '')).join('\n') : '';

const clipped = (line: string, at: number): string => (line.length <= at ? line : `${line.slice(0, at)}${ELLIPSIS}`);

export const oneLine = (content: unknown): string => clipped(textOf(content).split('\n').find((row) => row.trim() !== '')?.trim() ?? '', TAIL_CHARS);

/** The lines of what a call gave back, ANSI stripped and each cut to a row (T18 row 2), for the pane to draw under
 *  its call: the **first** of them where it worked — the agent CLI shows a block's head, three live and the rest on
 *  a press (the owner, 2026-10-13: "it should look like agent workers") — and the **last** where it failed, because
 *  what a failure printed last is what says why. Blank edge lines are dropped; blank lines inside are kept, so a
 *  stack trace keeps its shape. */
const rowsOf = (content: unknown): string[] => {
  const rows = textOf(content).replace(ANSI, '').replace(/\r\n?/gu, '\n').split('\n').map((row) => row.trimEnd());
  while (rows.length > 0 && rows.at(-1) === '') rows.pop();
  while (rows.length > 0 && rows[0] === '') rows.shift();
  return rows;
};
const cut = (rows: readonly string[], o: { readonly ok: boolean }): readonly string[] =>
  (o.ok ? rows.slice(0, WORKER.resultLines) : rows.slice(-WORKER.resultLines)).map((row) => clipped(row, WORKER.resultLineChars));

/** **What a call gave back, as both adapters hand it to the pane** (P1, R7): its one line, its lines, and — where the
 *  whole output was a test run (design #286 slice 9) — the run, read before `cut` keeps twenty of its rows, so a
 *  passing run's totals past its head and a failing run's names above its tail are not lost. Its lines are what
 *  `rowsOf` and `cut` keep. */
export type Answer = { readonly tail: string; readonly ok: boolean; readonly lines: readonly string[]; readonly tests?: TestRun; /** A secret by where it came from (`keys.ts secretsKnown`) or a credential by its format that the whole output held, named, never its value: it is hidden in the tail and lines. */ readonly secret?: string };
const CREDENTIAL_SAID = 'a credential in its vendor’s format';
export const answerOf = (content: unknown, o: { readonly ok: boolean }): Answer => {
  const known = secretsKnown(), text = passesHidden(textOf(content)), held = knownIn(text, known)?.said ?? (isCredential(text) ? CREDENTIAL_SAID : undefined);
  const said = held === undefined ? text : credentialsHidden(text, known.map((k) => k.value));
  const rows = rowsOf(said);
  const tests = testRunOf(rows.join('\n'));
  return { tail: oneLine(said), ok: o.ok, lines: cut(rows, o), ...(tests === null ? {} : { tests }), ...(held === undefined ? {} : { secret: held }) };
};

export const filterOutput = (raw: string, cap: number = RAW.toolOutputChars): string => {
  const text = fold(passesHidden(raw.replace(ANSI, '')).replace(/\r\n?/gu, '\n').split('\n')).join('\n').trimEnd();
  if (text.length <= cap) return text;
  const head = Math.floor(cap * HEAD_SHARE);
  const tail = cap - head;
  const elided = text.length - head - tail;
  return `${text.slice(0, head)}\n[… ${String(elided)} chars elided …]\n${text.slice(-tail)}`;
};
