// The brief's grammar (R14): task · constraints · done-when · mode. The mode is the filer's word — the delegate's
// `mode`, the planner's per task — and `implement` where none was said; it is never read off the words of the line.
// A one-line ask is the task, whole. A brief of several lines is read by its explicit labels (`Done when:`, …).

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

const URL = /https?:\/\/\S+|\blocalhost(:\d+)?\b|\bin (the )?browser\b|\bopen (the )?(site|page|url|browser)\b/iu;
/** Does this line reach past the machine — a page, a host, a browser? The light placement reads it to refuse one,
 *  because a worker running inside the daemon has no network of its own (`harness/light.ts`). */
export const reachesOutward = (line: string): boolean => URL.test(line);
/** A label a brief leads with before its verb: the front writes "Goal: …", a plan document "Task: …". */
const LABEL = /^\s*(?:please\s+)?(?:goal|task|objective)\s*:\s*/iu;

/** Task clauses are joined by this into the one line a worker reads. Never searched for: a `; ` the person wrote
 *  inside their own code is the same two characters (`piecesOf` counts the clauses instead). */
const TASK_JOIN = '; ';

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

const clean = (s: string): string => s.replace(/^(and|then|but)\s+/iu, '').trim();

/** Text older briefs carry: the done-when Briefy once wrote where nobody typed one. Read only to strip it, so such a
 *  line is never taken for the owner's (`integrate.ts`, `fix-line.ts`). */
const LEGACY_DONE: readonly string[] = ['the change is committed on the task branch', 'existing tests still pass'];
/** The done-when the developer typed: a brief's old default reads as none. */
export const typedDone = (doneWhen: readonly string[]): readonly string[] =>
  doneWhen.length === LEGACY_DONE.length && doneWhen.every((d, i) => d === LEGACY_DONE[i]) ? [] : doneWhen;

/** A mode that arrives as text — a board row, a plan — narrowed to the union; anything unknown implements. */
export const asMode = (mode: string): Mode => MODES.find((m) => m === mode) ?? 'implement';

type Clause = { readonly text: string; readonly kind: 'task' | 'constraint' | 'done'; readonly source?: string; readonly section?: 'task' | 'constraint' | 'done' | null; readonly taskList?: boolean };

/** **A brief of several lines is read by its lines, never by its commas** (tasks 2026-09-17 row 4). The front's
 *  delegate wrote a markdown brief — a goal, a `Done when:` heading, bullets under it, a `Constraints:` line. Here a
 *  bullet is a line's dressing, a label leads a line and says what it is, a heading with nothing after it opens a
 *  section the lines under it belong to, and an unlabelled line outside any section is task. */
const BULLET = /^\s*(?:[-*•]|\d+[.)])\s+/u;
const LABEL_LINE = /^(done (?:when|means)|accept(?:ance)?(?: criteria)?|constraints?|goal|tasks?|objective)(?:\s*:\s*|\s*$)/iu;
const kindOfLabel = (label: string): Clause['kind'] => (/^(?:done|accept)/iu.test(label) ? 'done' : /^constraint/iu.test(label) ? 'constraint' : 'task');
const tasksLabel = (line: string): boolean => LABEL_LINE.exec(line)?.[1]?.toLowerCase() === 'tasks';
const briefText = (line: string): string => line.replace(BULLET, '').trim().replace(/^#{1,6}\s+/u, '');

const byLines = (text: string): readonly Clause[] => {
  const out: Clause[] = [];
  let section: Clause['kind'] | null = null;
  let taskList = false;
  for (const raw of text.split('\n')) {
    const line = briefText(raw);
    if (line === '') continue;
    const label = LABEL_LINE.exec(line);
    const body = label === null ? line : line.slice(label[0].length).trim();
    const kind: Clause['kind'] | null = label === null ? section : kindOfLabel(label[1] ?? '');
    if (label !== null) { section = kind; taskList = tasksLabel(line); }
    if (body === '') continue;
    out.push({ text: clean(body), kind: kind ?? 'task', source: raw, section, taskList });
  }
  return out;
};

const askTitle = (line: string): string => briefText(line).replace(LABEL, '').replace(/[.!?]$/u, '').toLowerCase();
const sectionOpening = (line: string): boolean => BULLET.test(line) || LABEL_LINE.test(briefText(line)) || line.trim().startsWith('#') || line.trimEnd().endsWith(':');
const separateQuestion = (line: string): boolean => !BULLET.test(line) && line.trimEnd().endsWith('?');
const scopedBoundary = (line: string, previous: string, section: Clause['kind'] | null): boolean =>
  LABEL.test(briefText(line)) || separateQuestion(line) || (section !== 'done' && line.trim() !== '' && previous.trim() === '' && !sectionOpening(line));

/** Recover only the original brief whose opening ask matches this filing. Sibling goals and separate chat
 *  paragraphs or questions bound it; acceptance sections keep blank-separated checks and their layout. An explicit multiline
 *  task already supplies its scope. If the chat paraphrased the opening beyond a match, its fields are the brief. */
export const scopedBrief = (input: string, owner: string): string => {
  if (input.includes('\n')) return input;
  const lines = owner.split('\n');
  const start = lines.findIndex((line) => askTitle(line) === askTitle(input));
  if (start < 0) return input;
  let end = start + 1;
  let section: Clause['kind'] | null = null;
  for (; end < lines.length; end += 1) {
    const line = lines[end] ?? '';
    const label = LABEL_LINE.exec(briefText(line));
    if (label !== null) section = kindOfLabel(label[1] ?? '');
    if (scopedBoundary(line, lines[end - 1] ?? '', section)) break;
  }
  return lines.slice(start, end).join('\n').trimEnd();
};

/** The clauses that say something. The first is the task whatever its words; each later one is read by its kind. */
const saidOf = (clauses: readonly Clause[]): readonly Clause[] => clauses.filter((c) => c.text !== '');
const after = (said: readonly Clause[], kind: Clause['kind']): string[] => said.slice(1).filter((c) => c.kind === kind).map((c) => c.text);
/** The pieces of work: the first clause and every later one that is task. */
const piecesIn = (said: readonly Clause[]): readonly string[] => [said[0]?.text ?? '', ...after(said, 'task')];

/** The intent from its clauses: the task is every task clause joined; a done-when nobody gave stays empty. */
const assemble = (clauses: readonly Clause[], mode: Mode, more: { readonly constraints: readonly string[]; readonly doneWhen: readonly string[] }): Intent => {
  const said = saidOf(clauses);
  return { task: piecesIn(said).join(TASK_JOIN), constraints: [...after(said, 'constraint'), ...more.constraints], doneWhen: [...after(said, 'done'), ...more.doneWhen], mode };
};

const NOTHING_MORE = { constraints: [], doneWhen: [] };
const DELEGATE = /^delegate:\s*/iu;
/** **"One task." said first is the filer's own word for how many pieces of work a line is** (the owner, 2026-10-27):
 *  said, never guessed, as the front's own `goal` field is (`delegated.ts`). */
const ONE_TASK = /^\s*one task\s*[.,:;]/iu;
export const saysOneTask = (raw: string): boolean => ONE_TASK.test(raw.replace(DELEGATE, ''));
/** `raw` with the filer's own `One task.` taken off, as a title reads it (`ui/work-title.ts`). */
export const withoutOneTask = (raw: string): string => raw.replace(ONE_TASK, '').trimStart();

/** A line's clauses: by its labelled lines when it has several, else the line itself, whole, as the task. */
const classified = (line: string): readonly Clause[] => (line.includes('\n') ? byLines(line) : [{ text: line.trim(), kind: 'task', source: line }]);

/** `mode` is the filer's word; none said is `implement`. */
export const compileIntent = (raw: string, forced?: Mode): Intent => {
  const line = raw.replace(DELEGATE, '');
  return assemble(classified(line), forced ?? 'implement', NOTHING_MORE);
};

/** The filing guard counts separate PRs or an explicit Tasks list, never numbered steps alone (cf817570). */
const NUMBERED = /(?:^|[\s(])\(?(\d{1,2})[.)]\s/gu;
const APART = /\bseparate\s+(?:pull\s+requests|prs)\b|\bone\s+(?:pr|pull\s+request)\s+(?:per|each|for\s+each)\b|\bone\s+per\s+feature\b/iu;
const APART_AT_LEAST = 2;

/** **How many pieces of work a line is**, as `compileIntent` reads it (goal detection). The delegate guard asks only
 *  for explicit pieces; the same section reader keeps its numbered acceptance checks out too. Source lines retain lists
 *  the compiler strips, so listed work counts even when it sits under a label. A brief that says it is one task stays one. */
export const piecesOf = (raw: string, o: { readonly numberedOnly?: boolean } = {}): number => {
  if (saysOneTask(raw)) return o.numberedOnly === true ? 0 : 1;
  const said = saidOf(classified(raw.replace(DELEGATE, '')));
  const outside = said.filter((c) => c.section !== 'done' && c.section !== 'constraint');
  const work = outside.map((c) => c.source ?? c.text).join('\n');
  const numbers = new Set([...work.matchAll(NUMBERED)].map((m) => Number(m[1])));
  let n = 0;
  while (numbers.has(n + 1)) n += 1;
  const apart = APART.test(work);
  const explicit = apart ? Math.max(n, APART_AT_LEAST) : n;
  const tasks = outside.some((c) => c.taskList === true || tasksLabel(c.source ?? ''));
  const listed = outside.filter((c) => BULLET.test(c.source ?? '')).length;
  return o.numberedOnly === true ? (apart || tasks ? explicit : 0) : Math.max(explicit, listed, piecesIn(said).length);
};

/** **The structured brief** (row 4): the front's delegate says the task, its constraints and its done-when as
 *  fields, and nothing is ever re-split. A one-line task is the ask, whole — never cut at its commas; a task of
 *  several lines is read by its lines, so a model that wrote a markdown brief into the task field anyway still
 *  files a task and not a `Done when: Done when:`. The fields come after what the text said. */
export const structuredIntent = (o: { readonly task: string; readonly constraints: readonly string[]; readonly doneWhen: readonly string[]; readonly mode?: Mode | undefined }): Intent => {
  const tidy = (items: readonly string[]): readonly string[] => items.map((i) => i.replace(BULLET, '').trim()).filter((i) => i !== '');
  const clauses = o.task.includes('\n') ? byLines(o.task) : [{ text: o.task.replace(LABEL, '').trim(), kind: 'task' as const }];
  return assemble(clauses, o.mode ?? 'implement', { constraints: tidy(o.constraints), doneWhen: tidy(o.doneWhen) });
};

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
