// The intent compiler (R14, pain 14): one line in → task · constraints · done-when · mode. Deterministic, so the
// ack is instant and the original never travels; a model only sees the compiled brief.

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
/** Does this line reach past the machine — a page, a host, a browser? `modeOf` reads it to file a browse task;
 *  the light placement reads it to refuse one, because a worker running inside the daemon has no network of its
 *  own (`harness/light.ts`). One owner of what "outward" means, so the two readings cannot drift (R7). */
export const reachesOutward = (line: string): boolean => URL.test(line);
/** A label a brief leads with before its verb: the front writes "Goal: …", a plan document "Task: …". */
const LABEL = /^\s*(?:please\s+)?(?:goal|task|objective)\s*:\s*/iu;
/** The verbs that ask for something to be made. `test`, `lint`, `compile` are RUN's (§13 complaint 10) and
 *  `open` belongs to a page, so neither is here; `make sure` is a criterion, not a build. `build` is RUN's too —
 *  except in the shapes RUN itself excludes, which is the whole of what "build me an app" means. Driven by hand
 *  and caught there: "build me a hello world next.js app and open it in the browser" is a build, and without
 *  this clause the page at the end of it still won (2026-09-03). */
const BUILD = /^(?:please\s+)?(?:add|create|write|make(?!\s+sure)|implement|scaffold|generate|set up|wire|hook up|fix|repair|refactor|rewrite|rename|migrate|update|remove|delete|(?:re)?build\s+(?:me|a|an|out)\b)\b/iu;
const REVIEW = /^review\b|\breview (pr|pull|the|this|my|our|it)\b|\bpr\s*#?\d+\b|\bpull request\b|\baudit\b/iu;
const INVESTIGATE = /^(check|verify|investigate|find out|why|what|how|where|is|are|does|do|tell me|explain|describe|show|list|look at|see if|status)\b/iu;
/** "Investigate only" is the filer's own word for the kind, where "only" ends its sentence: past that it names a subject. */
const INVESTIGATE_ONLY = /^[\s;]*(?:please\s+)?investigate only\s*(?:[.,;:]|\n|$)/iu;
/** A change asked for, past the sentence that says it only investigates: a verb that changes things opening a sentence
 *  anywhere or a clause of the ask, or joined on as "and fix it". "fix nothing" and "change no files" ask for none. */
const CHANGES = String.raw`(?:add|create|write|make(?!\s+sure)|implement|scaffold|generate|set up|wire|hook up|fix|refactor|rewrite|rename|migrate|update|remove|delete|(?:re)?build|repair|change|edit|apply|commit|push|merge|replace|correct|patch|move|revert|undo|land|ship|extend|improve)`;
const SOMETHING = String.raw`(?:\s*(?:[.!;]|$)|\s+(?!(?:nothing|none|no|not|or|and)\b|\d))`;
const LED = String.raw`(?:(?:please|then|now|also|next|finally|and|but|you|should|must|can|may|need|to)\s+)*`;
const ASKS_SENTENCE = new RegExp(String.raw`(?:^|[.!?:;]\s)[ \t*•-]*(?:\d+[.)]\s+)?${LED}${CHANGES}${SOMETHING}`, 'imu');
const ASKS_CLAUSE = new RegExp(String.raw`(?:,\s*|\b(?:and|then|but|you)\s+)${LED}${CHANGES}${SOMETHING}`, 'imu');
const ASKS_JOINED = new RegExp(String.raw`\b(?:and|then)\s+${CHANGES}\s+(?:it|them|this|that|the)\b`, 'iu');
/** A line with its own finish line is judged by that, so what it asks for is not read off its opening alone. */
const OWN_FINISH = /\b(?:done (?:when|means)|acceptance criteria)\b/iu;
/** Asking for a command to be run is not asking for a commit: "run the app", "test it", "build the site" say
 *  execute and report, and used to arrive as an implement task that committed nothing (§13, complaint 10).
 *  "build me an app" is still work: the exclusion keeps the ambiguous verbs on the implement side. */
const RUN = /^(?:run|start|serve|launch|exec|execute)\b|^(?:re)?(?:build|test|lint|typecheck|compile)\b(?!\s+(?:me\b|a\b|an\b|out\b|coverage for\b))/iu;
/** …unless it asks for the commit itself (row 41): "run ./hello.sh and write its output to out.txt, then commit
 *  out.txt" opened with `run`, went as a run task, which commits nothing, and stopped on "the task contradicts itself". */
const COMMITS = /\bcommit\b/iu;

/** Clauses that constrain how, not what: they become constraints the worker must respect. */
const CONSTRAINT = /\b(but|without|don'?t|do not|never|only|must|keep|no |avoid|carefully|not )/iu;
/** Clauses that say when it is done: they become checkable done-when criteria. */
/** `done when` is the product's own vocabulary — it is the prefix every brief uses and the words every ack
 *  prints — and it was the one phrasing the compiler did not recognise, so a developer echoing Briefy back at
 *  Briefy had their criterion filed as more task text (found by E69). */
const DONE_WHEN = /^(so that|until|make sure|then verify|test|verify|check|confirm|when done|done (?:when|means)|once)\b|\b(so that|until)\b/iu;

/** A period only ends a clause at a boundary: `src/index.js` and `a.txt` are one word, not three clauses.
 *
 *  A run of spaces is read from its first space only, and each separator takes it once: tried again from inside
 *  the run, with three quantifiers sharing it, a split cost the cube of the run — a line of 4,000 spaces, 30 s
 *  (2026-10-01). The clauses are the same ones. */
const SPLIT = /(?!(?<=\s)\s)(?:\s*(?:;|\.(?=\s|$)|,\s+(?=(?:but|without|don'?t|do not|never|only|then|and (?:test|verify|make sure)|so that|until|make sure|no|keep|avoid|must)\b))\s*|\s+(?=but\s)|\s+[-—]\s+)/giu;

/** **The person's code is never cut** (row 41). A goal's plan said "returns a - b" and the task it filed said
 *  "returns a; b": every spaced dash was a pause, so the brief rewrote the code it was handed. A span in backticks,
 *  a quotation, and a dash with an operand beside it are blanked before the line is cut, so no separator is found
 *  inside them and each clause keeps them as typed. Either side of a dash, an operand is a number, a lone letter, a
 *  bracket or a backtick; after it, also a call, a member, a snake_case or camelCase name, or the line's last word,
 *  which no clause follows: `a - b`, `n - 1`, `x — y`, `len(xs) - 1`, `end - start`. Two plain words with more after
 *  them are prose, and still two clauses: "fix the login - it crashes on submit". */
const CODE = /`[^`]*`|"[^"]*"|“[^“”]*”|(?<![\p{L}\p{N}])['‘][^'‘’]*['’](?![\p{L}\p{N}])|(?<=\d|[)\]`]|(?<![\p{L}\p{N}_])\p{L})\s+[-—]\s+|(?<!\s)\s+[-—]\s+(?=[-+]?\.?\d|[(\[`]|\p{L}(?![\p{L}\p{N}_])|[\p{L}_$][\p{L}\p{N}_$]*(?:[_$(\[]|\.\p{L}|(?<=\p{Ll})\p{Lu})|\S+$)/gu;
/** **…and neither is a bracket's inside, or an abbreviation's stop** (row 41): "add input checks (e.g. reject empty
 *  names)" was filed as "(e.g; reject empty names)". A bracket is blanked whole — twice, so one nested in another is
 *  too: read as one pattern, the nesting cost the square of a bracket left open (91 ms at 320,000 chars). One never
 *  closed is a typo or a smiley, and blanks nothing. An abbreviation's stop ends no clause: initials dotted letter by
 *  letter (e.g., i.e., a.m., p.m.), the words always cut short (etc., vs., approx., incl.), and No. before its number. */
const BRACKETED = /\([^()]*\)|\[[^[\]]*\]|\{[^{}]*\}/gu;
const ABBREVIATION = /\b(?:[a-z]\.){2,}|\b(?:etc|vs|approx|incl)\.|\bno\.(?=\s*\d)/giu;
/** What code is blanked to: a character no separator is made of, so a cut can only be found outside it. */
const BLANK = '_';
const blanked = (kept: string): string => BLANK.repeat(kept.length);

/** The line cut at every separator outside its code, its brackets and its abbreviations, each clause exactly as typed. */
const clausesOf = (line: string): readonly { readonly text: string; readonly source: string }[] => {
  const clauses: { readonly text: string; readonly source: string }[] = [];
  let from = 0;
  const kept = line.replace(CODE, blanked).replace(BRACKETED, blanked).replace(BRACKETED, blanked).replace(ABBREVIATION, blanked);
  for (const cut of kept.matchAll(SPLIT)) {
    clauses.push({ text: line.slice(from, cut.index), source: line.slice(from, cut.index + cut[0].length) });
    from = cut.index + cut[0].length;
  }
  return [...clauses, { text: line.slice(from), source: line.slice(from) }];
};

/** Task clauses are joined by this into the one line a worker reads. Never searched for: a `; ` the person wrote
 *  inside their own code is the same two characters (`piecesOf` counts the clauses instead). */
const TASK_JOIN = '; ';

/** One spelling of the brief's grammar, so the writer and the reader can never drift apart. */
const CONSTRAINT_PREFIX = 'Constraint: ';
const DONE_PREFIX = 'Done when: ';
/** The generated spec ends the task's own clauses; shared with its writer in harness/spec.ts. */
export const SPEC_HEAD = 'Spec:';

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

/** Exported so nothing has to keep a second copy of what a mode assumes when the developer says nothing (R7). */
export const DEFAULT_DONE: Readonly<Record<Mode, readonly string[]>> = {
  implement: ['the change is committed on the task branch', 'existing tests still pass'],
  investigate: ['a report answers the question with file paths as evidence'],
  review: ['findings listed by severity with file:line, nothing else'],
  browse: ['the page state after the action is reported, with what was clicked or typed'],
  run: ['the command ran and its output and exit status are reported; nothing is committed'],
};

/** A mode that arrives as text — a board row, a plan — narrowed to the union; anything unknown implements. */
export const asMode = (mode: string): Mode => MODES.find((m) => m === mode) ?? 'implement';

/** The ask itself: the brief's opening paragraph, its label stripped — never the context and the acceptance
 *  criteria underneath it. One of those named a browser, which is how "scaffold a Next.js app … open it in a
 *  browser at localhost:3000" was filed as a browse task and then refused every write it made (the owner,
 *  2026-09-03, task #40). A heading line above the ask is part of the same paragraph and does not hide it. */
const askOf = (line: string): readonly string[] =>
  line
    .split(/\n\s*\n/u)[0]
    ?.split('\n')
    .flatMap((l) => l.replace(LABEL, '').split(/[,;]\s*/u))
    .map((clause) => clause.trim()) ?? [];

const builds = (line: string): boolean => askOf(line).some((clause) => BUILD.test(clause));

/** An explicit request to produce a report stays read-only even when its verb also builds things. */
const REPORT = /^(?:please\s+)?(?:write|create|generate|make)\s+(?:(?:an?|the)\s+)?(review|audit|investigation)\b/iu;

/** A verb that claims the line wins; a page mention decides only what no verb claimed. The leading-verb modes go
 *  first: `review PR #12, update the changelog` is a review whose second clause happens to name a build, and
 *  filing it `implement` would hand a review worker the code it judges (R20 review).
 *  Only a refused goal's fallback prioritizes a leading build over incidental review references. */
const wordsMode = (line: string): Mode => {
  if (REVIEW.test(askOf(line)[0] ?? '')) return 'review';
  if (RUN.test(line) && !COMMITS.test(line)) return 'run';
  if (builds(line)) return 'implement';
  if (reachesOutward(line)) return 'browse';
  if (INVESTIGATE.test(line)) return 'investigate';
  return 'implement';
};

/** A refused goal still asks for its leading action, with later PR references kept as context. */
const fallbackMode = (line: string): Mode => {
  const first = askOf(line)[0] ?? '';
  const report = REPORT.exec(first)?.[1]?.toLowerCase();
  if (report === 'investigation' || INVESTIGATE.test(first.replace(/^please\s+/iu, ''))) return 'investigate';
  if (report !== undefined) return 'review';
  return BUILD.test(first) ? 'implement' : wordsMode(line);
};

/** A first clause that opens by asking for a change ("fix nothing" asks for none), or with a build that makes something. */
const OPENS_CHANGE = new RegExp(String.raw`^${LED}${CHANGES}${SOMETHING}`, 'iu');
const BUILDS_UPON = /^(?:please\s+)?(?:re)?build\s+(?:on|one)\b/iu;
const KIND_ASSUMED = { review: 'a review that changes no code, since the line names a pull request or an audit', run: 'a run that commits nothing, since the line opens with build' } as const;
/** **The kind a line was read as, where its opening asks for something else** (#4002, "Fix the two tests switched off on
 *  main since PR #8": filed a review, ended done with neither fixed; #3933, "Build on the existing switch …": a run,
 *  which commits nothing). Which was meant cannot be read off words: a rule that let the opening verb win made writers
 *  of lines that only read, twice. So the kind stays as read, and this is what was assumed — for the filing to ask or
 *  to say on the row (`harness/openings.ts`). Null where the line reads one way. */
export const kindAssumed = (line: string, mode: Mode): string | null => {
  const first = withoutOneTask(askOf(withoutOneTask(line))[0] ?? '');
  if (mode === 'review') return OPENS_CHANGE.test(first) && !REPORT.test(first) ? KIND_ASSUMED.review : null;
  return mode === 'run' && BUILDS_UPON.test(first) ? KIND_ASSUMED.run : null;
};

const opensInvestigateOnly = (line: string): boolean => saysOneTask(line) && INVESTIGATE_ONLY.test(withoutOneTask(line));
const asksAChange = (line: string): boolean => {
  const said = withoutOneTask(line).replace(INVESTIGATE_ONLY, '. ').replace(BRACKETED, blanked);
  return OWN_FINISH.test(said) || ASKS_SENTENCE.test(said) || ASKS_CLAUSE.test(said.split(/\n\s*\n/u)[0] ?? '') || ASKS_JOINED.test(said);
};

/** **`One task.` hides no "Investigate only"** (2026-11-08, #4481 and #4483): a line that opens with both and asks for no
 *  change is filed to read. It moves a writer alone — any other answer stands — and a moved task holds no page the
 *  writer would not have (`harness/browsers.ts`). */
export const modeOf = (line: string, o: { readonly goalFallback?: boolean } = {}): Mode => {
  if (o.goalFallback === true) return fallbackMode(line);
  const mode = wordsMode(line);
  return mode === 'implement' && opensInvestigateOnly(line) && !asksAChange(line) ? 'investigate' : mode;
};

type Clause = { readonly text: string; readonly kind: 'task' | 'constraint' | 'done'; readonly source?: string; readonly section?: 'task' | 'constraint' | 'done' | null; readonly taskList?: boolean };
const LEAD_BUT = /^\s*but\s/iu;

/** A clause led by "but" is a constraint by construction; otherwise the words decide. */
const classify = (raw: string): Clause => {
  const text = clean(raw);
  if (DONE_WHEN.test(text)) return { text, kind: 'done' };
  if (LEAD_BUT.test(raw) || CONSTRAINT.test(text)) return { text, kind: 'constraint' };
  return { text, kind: 'task' };
};

/** **A brief of several lines is read by its lines, never by its commas** (tasks 2026-09-17 row 4). The front's
 *  delegate wrote a markdown brief — a goal, a `Done when:` heading, bullets under it, a `Constraints:` line — and
 *  the one-line compiler split it on every comma and semicolon and kept the bullets: `Done when: Done when:`,
 *  `Constraint: keep dependencies to the minimum needed)`. Here a bullet is a line's dressing, a label leads a
 *  line and says what it is, a heading with nothing after it opens a section the lines under it belong to, and
 *  an unlabelled line outside any section is classified by its words as one clause — whole. */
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
    out.push({ ...(kind === null ? classify(body) : { text: clean(body), kind }), source: raw, section, taskList });
  }
  return out;
};

const askTitle = (line: string): string => briefText(line).replace(LABEL, '').replace(/[.!?]$/u, '').toLowerCase();
const sectionOpening = (line: string): boolean => BULLET.test(line) || LABEL_LINE.test(briefText(line)) || line.trim().startsWith('#') || line.trimEnd().endsWith(':');
const separateQuestion = (line: string): boolean => !BULLET.test(line) && line.trimEnd().endsWith('?') && askOf(line).some((clause) => INVESTIGATE.test(clause));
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
/** The pieces of work: the first clause and every later one that reads as work. */
const piecesIn = (said: readonly Clause[]): readonly string[] => [said[0]?.text ?? '', ...after(said, 'task')];

/** The intent from its clauses: the task is every task clause joined, and an empty done-when is the mode's own. */
const assemble = (clauses: readonly Clause[], mode: Mode, more: { readonly constraints: readonly string[]; readonly doneWhen: readonly string[] }): Intent => {
  const said = saidOf(clauses);
  const doneWhen = [...after(said, 'done'), ...more.doneWhen];
  return { task: piecesIn(said).join(TASK_JOIN), constraints: [...after(said, 'constraint'), ...more.constraints], doneWhen: doneWhen.length > 0 ? doneWhen : DEFAULT_DONE[mode], mode };
};

const NOTHING_MORE = { constraints: [], doneWhen: [] };
const DELEGATE = /^delegate:\s*/iu;
/** **"One task." said first is the filer's own word for how many pieces of work a line is** (the owner, 2026-10-27).
 *  Read as prose, every sentence after it — the evidence, the file:line, the fix, the test — was one more piece: all 15
 *  briefs filed that way that day were planned as goals (g168–g182), each with a planner pass, a goal check and a
 *  person's `/merge`, and sized at four legs a sentence (`estimate.ts`). Said, never guessed, as the front's own `goal`
 *  field is (`delegated.ts`); `;` is how `compileIntent` joins it to the rest, so the compiled brief says it too. */
const ONE_TASK = /^\s*one task\s*[.,:;]/iu;
export const saysOneTask = (raw: string): boolean => ONE_TASK.test(raw.replace(DELEGATE, ''));
/** `raw` with the filer's own `One task.` taken off, as a title reads it (`ui/work-title.ts`). */
export const withoutOneTask = (raw: string): string => raw.replace(ONE_TASK, '').trimStart();

/** A line's clauses, classified, read the one way: by its lines when it has several, at its separators when it has one. */
const classified = (line: string): readonly Clause[] => (line.includes('\n') ? byLines(line) : clausesOf(line).map((c) => ({ ...classify(c.text), source: c.source })));

/** `mode` overrides what the words suggest: a planner that says "review" gets the review contract, not the guess. */
export const compileIntent = (raw: string, forced?: Mode): Intent => {
  const line = raw.replace(DELEGATE, '');
  return assemble(classified(line), forced ?? modeOf(line), NOTHING_MORE);
};

/** The filing guard counts separate PRs or an explicit Tasks list, never numbered steps alone (cf817570). */
const NUMBERED = /(?:^|[\s(])\(?(\d{1,2})[.)]\s/gu;
const APART = /\bseparate\s+(?:pull\s+requests|prs)\b|\bone\s+(?:pr|pull\s+request)\s+(?:per|each|for\s+each)\b|\bone\s+per\s+feature\b/iu;
const APART_AT_LEAST = 2;

/** **How many pieces of work a line is**, as `compileIntent` reads it (goal detection and estimation). The delegate
 *  guard asks only for explicit pieces; the same section reader keeps its numbered acceptance checks out too.
 *  Source lines retain lists the compiler strips, so listed work counts even when its words read as checks or constraints.
 *  A brief that says it is one task stays one for routing, sizing and the filing guard. */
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
  return assemble(clauses, o.mode ?? wordsMode(o.task), { constraints: tidy(o.constraints), doneWhen: tidy(o.doneWhen) });
};

/** The ack the user sees instead of the paragraph they typed (R14): mode · id · constraints · done-when — and
 *  the compiled task only when the compiler changed it. Echoing back the sentence I just typed, under the
 *  sentence I just typed, is the third copy of it on the screen and tells me nothing (R27 session). */
export const ackOf = (i: Intent, o: { readonly said: string; readonly id: string }): string => {
  const rewritten = i.task.trim() !== o.said.trim();
  const head = `→ ${i.mode} #${o.id}${rewritten ? `: ${i.task}` : ''}`;
  const rest = [...(i.constraints.length > 0 ? [`constraints: ${i.constraints.join(' · ')}`] : []), `done when: ${i.doneWhen.join(' · ')}`];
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
    if (prefixOf(line) !== null || line === SPEC_HEAD) break;
    body.push(line);
  }
  const clauses = rest.slice(body.length);
  const after = (prefix: string): string[] => clauses.filter((line) => line.startsWith(prefix)).map((line) => line.slice(prefix.length));
  return { task: [first, ...body].join('\n').trimEnd(), constraints: after(CONSTRAINT_PREFIX), doneWhen: after(DONE_PREFIX) };
};

/** A brief compiled from such a line: its marker leads the task, and the compiler may keep "Investigate only" as a limit. */
export const briefInvestigatesOnly = (brief: string): boolean => {
  const { task, constraints, doneWhen } = parseBriefLine(brief);
  const marked = `${task}.`;
  return saysOneTask(marked) && [withoutOneTask(marked), ...constraints, ...doneWhen].some((said) => INVESTIGATE_ONLY.test(said));
};

/** The task segment of the brief: the compiled intent, never the original line. */
export const briefLine = (i: Intent): string =>
  [i.task, ...i.constraints.map((c) => `${CONSTRAINT_PREFIX}${c}`), ...i.doneWhen.map((d) => `${DONE_PREFIX}${d}`)].map(frameBriefLine).join('\n');
