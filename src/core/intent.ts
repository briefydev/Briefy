// The brief's grammar (R14): task · constraints · done-when · mode. The mode is the filer's word — the delegate's
// `mode`, the planner's per task — and `implement` where none was said; it is never read off the words of the line.
// What was typed is the task, whole; constraints and done-when are the filer's own fields, never lines read out of it.

/** The five shapes a task can have. One list: what `asMode` narrows to and what `delegate` publishes to the
 *  front are the same five words, so a mode can never exist in one place and not the other (R7). */
export const MODES = ['implement', 'investigate', 'review', 'browse', 'run'] as const;
export type Mode = (typeof MODES)[number];

export type Intent = {
  readonly task: string;
  readonly constraints: readonly string[];
  readonly doneWhen: readonly string[];
  readonly mode: Mode;
};

const URL = /https?:\/\/\S+|\blocalhost(:\d+)?\b/iu;
/** Does this line name a URL or localhost? The light placement reads it to refuse one, because a worker running
 *  inside the daemon has no network of its own (`harness/light.ts`). A browser is asked for by the `browse` mode. */
export const reachesOutward = (line: string): boolean => URL.test(line);

/** One spelling of the brief's grammar, so the writer and the reader can never drift apart. */
const CONSTRAINT_PREFIX = 'Constraint: ';
const DONE_PREFIX = 'Done when: ';
/** The generated spec ends the task's own clauses; shared with its writer in harness/spec.ts. */
export const SPEC_HEAD = 'Spec:';
/** The line a raced attempt's brief ends with (`race.ts`): Briefy's own mark, never part of the task, clauses or not. */
export const RACE_LINE = /^Race (r\d+) · attempt (\d+) of (\d+) · (\S+)$/mu;

/** Markdown-style continuation framing: only marked lines belong to the preceding field. Escaping every
 *  continuation also protects reserved headings and literal markers without changing the words read back. */
const CONTINUED = '| ';
export const frameBriefLine = (text: string): string => text.replaceAll('\n', `\n${CONTINUED}`);
export const briefLines = (text: string): readonly string[] => {
  const lines: string[] = [];
  for (const line of text.split('\n')) {
    const last = lines.at(-1);
    if (last !== undefined && line.startsWith(CONTINUED)) lines[lines.length - 1] = `${last}\n${line.slice(CONTINUED.length)}`;
    else lines.push(line);
  }
  return lines;
};

/** Text older briefs carry: the done-when Briefy once wrote where nobody typed one. Read only to strip it, so such a
 *  line is never taken for the owner's (`integrate.ts`, `fix-line.ts`). */
const LEGACY_DONE: readonly string[] = ['the change is committed on the task branch', 'existing tests still pass'];
/** The done-when the developer typed: a brief's old default reads as none. */
export const typedDone = (doneWhen: readonly string[]): readonly string[] =>
  doneWhen.length === LEGACY_DONE.length && doneWhen.every((d, i) => d === LEGACY_DONE[i]) ? [] : doneWhen;

/** A mode that arrives as text — a board row, a plan — narrowed to the union; anything unknown implements. */
export const asMode = (mode: string): Mode => MODES.find((m) => m === mode) ?? 'implement';

/** Blank lines before what was typed and whitespace after it say nothing; everything between is kept as written. */
const asTyped = (text: string): string => {
  const lines = text.trimEnd().split('\n');
  return lines.slice(Math.max(0, lines.findIndex((l) => l.trim() !== ''))).join('\n');
};

const DELEGATE = /^delegate:\s*/iu;
/** **"One task." said first is the filer's own word for how many pieces of work a line is** (the owner, 2026-10-27):
 *  said, never guessed, as the chat's own `tasks` list is (`tools/delegate.ts`). */
const ONE_TASK = /^\s*one task\s*[.,:;]/iu;
/** `raw` with the filer's own `One task.` taken off, as a title reads it (`ui/work-title.ts`). */
export const withoutOneTask = (raw: string): string => raw.replace(ONE_TASK, '').trimStart();

/** The fields as given, each whole: only an empty entry is dropped. */
const given = (items: readonly string[]): readonly string[] => items.map((i) => i.trim()).filter((i) => i !== '');

/** **What was typed is the task, whole** — one line or many, code, YAML and headings as written. No line of it is
 *  read as a constraint or a done-when: those are fields, and only the one who files gives them (`structuredIntent`).
 *  `mode` is the filer's word; none said is `implement`. */
export const compileIntent = (raw: string, forced?: Mode): Intent => structuredIntent({ task: raw.replace(DELEGATE, ''), constraints: [], doneWhen: [], mode: forced });

/** **The structured brief** (row 4): the front's delegate says the task, its constraints and its done-when as
 *  fields. The task is passed on as written and the fields stay fields; nothing is re-split or moved between them. */
export const structuredIntent = (o: { readonly task: string; readonly constraints: readonly string[]; readonly doneWhen: readonly string[]; readonly mode?: Mode | undefined }): Intent =>
  ({ task: asTyped(o.task), constraints: given(o.constraints), doneWhen: given(o.doneWhen), mode: o.mode ?? 'implement' });

/** The ack the user sees instead of the paragraph they typed (R14): mode · id · constraints · done-when — and
 *  the compiled task only when the compiler changed it. Echoing back the sentence I just typed, under the
 *  sentence I just typed, is the third copy of it on the screen and tells me nothing (R27 session). */
export const ackOf = (i: Intent, o: { readonly said: string; readonly id: string }): string => {
  const rewritten = i.task.trim() !== o.said.trim();
  const head = `→ ${i.mode} #${o.id}${rewritten ? `: ${i.task}` : ''}`;
  const rest = [...(i.constraints.length > 0 ? [`constraints: ${i.constraints.join(' · ')}`] : []), ...(i.doneWhen.length > 0 ? [`done when: ${i.doneWhen.join(' · ')}`] : [])];
  if (rest.length === 0) return head;
  return rewritten ? [head, ...rest].join('\n') : `${head} · ${rest.join(' · ')}`;
};

/** The inverse of `briefLine`. The brief is a serialisation with a known grammar, and every downstream reader
 *  had been re-deriving it by taking line 0 — so a review was asked to judge work against the task's headline
 *  with the constraints and the done-when stripped off, which is the one thing a review exists to check (A4). */
export const parseBriefLine = (brief: string): Pick<Intent, 'task' | 'constraints' | 'doneWhen'> => {
  const [first = '', ...rest] = briefLines(brief);
  const prefixOf = (line: string): string | null => [CONSTRAINT_PREFIX, DONE_PREFIX].find((p) => line.startsWith(p)) ?? null;
  // The task is every line up to the first clause, not merely line 0. A fix task's ask *is* multi-line — the
  // blockers it was filed for are listed under it — and taking line 0 dropped them, so a review of a fix task
  // was handed "Fix what the review of task #7 found. Blockers:" with the blockers gone (R20 review). Line 0 is
  // always task, so a task that itself begins "Constraint: " is still one task, not a constraint.
  const body: string[] = [];
  for (const line of rest) {
    if (prefixOf(line) !== null || line === SPEC_HEAD || RACE_LINE.test(line)) break;
    body.push(line);
  }
  const clauses = rest.slice(body.length);
  const after = (prefix: string): string[] => clauses.filter((line) => line.startsWith(prefix)).map((line) => line.slice(prefix.length));
  return { task: [first, ...body].join('\n').trimEnd(), constraints: after(CONSTRAINT_PREFIX), doneWhen: after(DONE_PREFIX) };
};

/** The task segment of the brief: the compiled intent, never the original line. */
export const briefLine = (i: Intent): string =>
  [i.task, ...i.constraints.map((c) => `${CONSTRAINT_PREFIX}${c}`), ...i.doneWhen.map((d) => `${DONE_PREFIX}${d}`)].map(frameBriefLine).join('\n');
