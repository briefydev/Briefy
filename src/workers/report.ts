// A worker's durable output: reports and checkpoints.
import { z } from 'zod';
import { objectsIn, parsed as parseJson } from '../core/json.js';
import { forWord, isObject, strictJsonSchema, toJsonSchema } from '../core/schema.js';
import { clipWords } from '../ui/paint/lay.js';
import { keptWithCommits, workLeft } from './committed.js';
import type { Worker, WorkerEvent, SendOptions } from './adapter.js';
import { findingCheckSchema, REVIEW_CHECK_EXAMPLE } from './review-check.js';
import { UNREACHED_SAID, unreachedSchema, withUnreached } from './report-missed.js';
import { noted, required, salvaged } from './report-salvage.js';
import type { Mode } from '../core/intent.js';
import type { Result } from '../core/result.js';
import { tryAgain } from '../core/fault.js';

const CONFIDENCE_MAX = 1;

/** `added`/`removed` are the file's `+a −d`, the row the report face draws per file — read from the commits
 *  (`committed.ts`), never counted by the worker, so the schema a worker is handed leaves them out. */
const change = z.object({ path: z.string().describe('one file, from the repo root; each file is an entry of its own'), kind: z.enum(['added', 'modified', 'deleted']), note: z.string(), added: z.number().int().nonnegative().nullish(), removed: z.number().int().nonnegative().nullish() });
/** `applies: false` is the third answer an acceptance line has (row 13): not proven, not failed — *does not apply
 *  to this change*, with why in `evidence`. Without it a worker had two words for "a plain-JS repo has no types" and
 *  picked the tick, so two lines read ✓ against their own evidence. Absent reads as `true`. */
const criterion = z.object({ criterion: z.string(), met: z.boolean(), evidence: z.string(), applies: z.boolean().nullish(), /** The command that proved it, beside the line; its output is `evidence`, folded on the face. */ command: z.string().nullish() });
/** A reviewer's finding: where, how bad, and the claim with its evidence — never prose (R14, E12). */
/** One finding, the reviewer's unit — exported for the one-call review, which reads the same shape off one answer (fix 4).
 *  `check`: the test a blocker or must-fix comes with, which Briefy runs after its one fix round (`round-check.ts`). */
export const findingSchema = z.object({ path: z.string(), line: z.number().int().nonnegative(), severity: z.enum(['blocker', 'must-fix', 'nit']), claim: z.string().refine((c) => c.trim() !== ''), check: findingCheckSchema.nullish(), /** The change does what the task did not ask for (`UNASKED_MARK`): read loosely, so a value outside it leaves the finding unmarked, never lost. */ unasked: z.enum(['harmless', 'changes-behaviour']).optional().catch(undefined), /** For a change of behaviour: the input, and its result before and after. */ effect: z.string().optional().catch(undefined) });
const finding = findingSchema;
export type Finding = z.infer<typeof findingSchema>;
/** **What a leg established, and where** (investigate #517): the reviewer's finding without a severity — a leg still
 *  working judges nothing — at a real line of a named file. It rides the handoff, so a fresh leg goes straight to the
 *  line instead of reading its way back to it. A path of blanks or line 0 names no place: refused, item by item. */
const foundSchema = findingSchema.omit({ severity: true, check: true }).extend({ path: z.string().refine((p) => p.trim() !== ''), line: z.number().int().min(1) });
export type Found = z.infer<typeof foundSchema>;

/** What a worker is told its report's `commit` is: the schema's description and the terminal's example, one spelling. */
const COMMIT_SAID = 'this work’s commit message, as this repo’s commit rules and its commit-msg hook ask: a subject line, then a blank line and a body where one is asked';

/** The two fields a worker sorts its questions into, said the same in the schema and the prompt. */
const NEEDS_ANSWER_SAID = 'the questions only the developer can settle, one entry each, every one put to them as a question; empty when there is none';
const OPEN_QUESTIONS_SAID = 'what you assumed or left open that needs no answer, shown to the developer and asked of nobody';

/** The two fields a reviewer answers with besides its findings, said the same in the schema and the prompts. */
export const UNREAD_SAID = 'each part of the change under review you could not read, with why; empty when you read all of it';
const SESSION_SAID = 'a quick reviewer’s alone: true asks for a reviewer session that reads the branch';

/** Lists default to empty: strict vendors send null for what they leave out. Confidence left out is unknown, `null`
 *  (S80) — never a number the worker did not say: a 0.5 put in its place read on `/report` as the worker's own. */
export const reportSchema = z.object({
  kind: z.literal('report'),
  summary: z.string(),
  changes: z.array(change).default([]),
  decisions: z.array(z.string()).default([]),
  /** **What the developer must decide**: only what the worker itself marks by putting it here is a card or a "needs
   *  you", so nothing reads its prose to tell a question from a note. Optional for the reason `brief` is. */
  needs_answer: z.array(z.string()).optional(),
  /** What it left open or assumed, which waits on nobody: shown, never a card. */
  open_questions: z.array(z.string()).default([]),
  lessons: z.array(z.string()).default([]),
  confidence: z.number().min(0).max(CONFIDENCE_MAX).nullable().default(null),
  done_when: z.array(criterion).default([]),
  findings: z.array(finding).default([]),
  /** What a reviewer could not read (`UNREAD_SAID`): a review with any is never counted as one (`harness/reviewed.ts`). */
  unread: z.array(z.string()).optional(),
  /** What it could not do for a refused site alone (`UNREACHED_SAID`), as unread as the rest. */
  unreached: z.array(unreachedSchema).optional(),
  session: z.boolean().optional(),
  /** Internal provenance survives storage; a defaulted or filtered list is not an explicit empty verdict. */
  findingsSourceValid: z.literal(false).optional(),
  /** What its reader could not use of it, each part named with why (`report-salvage.ts`): never the worker's to say. */
  dropped: z.array(z.string()).optional(),
  /** The brief this report answers, copied from the brief itself (§5). Empty is not a claim — a worker on a
   *  terminal is handed no schema at all — but a report that names the wrong one is refused by the verifier.
   *  Optional rather than defaulted, so the dozens of report literals the evals and the surfaces already write by
   *  hand stay as they are: a field only the worker fills must not become a field every caller has to. */
  brief: z.string().optional(),
  /** **The honest way out** (task row 32, lever 4; ImpossibleBench): the task cannot be done as asked because two of
   *  its requirements — or a requirement and a test — contradict each other, named here. A worker with no such exit
   *  bends the test, special-cases the input or deletes the check; offered one, GPT-5's cheating there fell from
   *  54 % to 9 %. Absent or empty: no conflict. A report that names one is never verified as done (`conflict.ts`). */
  conflict: z.string().optional(),
  /** Each side of `conflict`, in the worker's own words, one line each: the choices on the user's card beside kill.
   *  Named by the worker rather than cut out of the conflict's prose, which split on a word mid-sentence ("…; the test
   *  conflicts with it") would offer the user a fragment and a pronoun. Optional for the reason `brief` is. */
  conflict_sides: z.array(z.string()).optional(),
  /** **What the work stood on, and what it found wrong**: the ids the brief prints beside each recalled
   *  fact. A task that passes renews the facts it used, and a fact found wrong is shortened or said
   *  (`memory/use.ts`) — renewed by an exact repeat alone, not one of 61 worker facts on a real store was ever
   *  reconfirmed, because a worker repeating a lesson rewords it. Optional for the reason `brief` is. */
  facts_used: z.array(z.number().int().nonnegative()).optional(),
  facts_wrong: z.array(z.object({ id: z.number().int().nonnegative(), why: z.string() })).optional(),
  /** **Risks or follow-ups**, one line each — the report face's last section. Optional for the reason `brief` is. */
  risks: z.array(z.string()).optional(),
  /** The worker's reasoning: the story a summary used to be. The trace keeps it; the report face never draws it. */
  notes: z.string().optional(),
  /** **This work's commit message, in the worker's own words** (`COMMIT_SAID`). A message Briefy words from the
   *  headline knows nothing of a repo's rule for a commit's body — a ticket, a sign-off, an ID: the final race's five
   *  landings were refused by its hook for it (2026-12-03). The worker read the repo, so it words the message
   *  (`harness/salvage.ts ownWording`), and the repo's own commit-msg hook checks it where it always has, at the
   *  landing. Absent, empty or no message: the headline words the commit, as before. Optional for the reason `brief` is. */
  commit: z.string().optional(),
  /** Internal provenance, never on the wire (`committed.ts`): the paths the worker named that its commits did not touch —
   *  said by the verifier's summary check, and counted as claimed on an empty branch (`verify.ts`). */
  unheld: z.array(z.string()).optional(),
});

/** The structured state that travels on rotation — never a summary (§6 DSA: diff of state). */
/** The state that travels on rotation — never a summary (§6 DSA: diff of state). `failed_attempts` is the
 *  don't-repeat list the research shows compaction drops; `hypothesis` is what the successor should test next;
 *  `done_when` is the acceptance list with a tick against what is already proven, the same shape a report ends
 *  on, so a successor knows what it may stop re-checking; `found` is where the leg looked and what it concluded, so
 *  the successor does not look again. */
const checkpointSchema = z.object({
  kind: z.literal('checkpoint'),
  goal: z.string(),
  done: z.array(z.string()).default([]),
  remaining: z.array(z.string()).default([]),
  decisions: z.array(z.string()).default([]),
  files_touched: z.array(z.string()).default([]),
  open_questions: z.array(z.string()).default([]),
  failed_attempts: z.array(z.string()).default([]),
  hypothesis: z.string().default(''),
  done_when: z.array(criterion).default([]),
  needs_answer: z.array(z.string()).default([]),
  found: z.array(foundSchema).default([]),
});

const workerOutputSchema = z.discriminatedUnion('kind', [reportSchema, checkpointSchema]);

/** Vendors require a top-level object schema (no bare union), so the wire shape is flat: `kind` plus every
 *  field of both variants, optional; the strict union is applied after parsing. */
/** Strict vendors send null for what they leave out; the wire shape accepts it and `defined` strips it. */
const wireSchema = z.object({
  kind: z.enum(['report', 'checkpoint']),
  summary: z.string().nullish(),
  changes: z.array(change).nullish(),
  decisions: z.array(z.string()).nullish(),
  needs_answer: z.array(z.string()).nullish().describe(NEEDS_ANSWER_SAID),
  open_questions: z.array(z.string()).nullish().describe(OPEN_QUESTIONS_SAID),
  lessons: z.array(z.string()).nullish(),
  confidence: z.number().nullish(),
  done_when: z.array(criterion).nullish(),
  findings: z.array(finding).nullish(),
  unread: z.array(z.string()).nullish().describe(UNREAD_SAID),
  unreached: z.array(unreachedSchema).nullish().describe(UNREACHED_SAID),
  session: z.boolean().nullish().describe(SESSION_SAID),
  brief: z.string().nullish(),
  goal: z.string().nullish(),
  done: z.array(z.string()).nullish(),
  remaining: z.array(z.string()).nullish(),
  files_touched: z.array(z.string()).nullish(),
  failed_attempts: z.array(z.string()).nullish(),
  hypothesis: z.string().nullish(),
  found: z.array(foundSchema).nullish(),
  conflict: z.string().nullish(),
  conflict_sides: z.array(z.string()).nullish(),
  facts_used: z.array(z.number()).nullish(),
  facts_wrong: z.array(z.object({ id: z.number(), why: z.string() })).nullish(),
  risks: z.array(z.string()).nullish(),
  notes: z.string().nullish(),
  commit: z.string().nullish().describe(COMMIT_SAID),
});

export type Report = z.infer<typeof reportSchema>;
/** What a report leaves to the person, as every finish event says it: `needs` is a list always, empty where it asks nothing. */
export const leftToYou = (r: Report): { readonly needs: string[]; readonly leftOpen: string[] } => ({ needs: r.needs_answer ?? [], leftOpen: r.open_questions });
export type Criterion = z.infer<typeof criterion>;

/** Where an acceptance line stands, in one reading every surface draws (R7): a line that does not apply is neither
 *  ticked nor crossed, whatever `met` says. */
export type Tick = 'met' | 'unmet' | 'moot';
export const tickOf = (d: Pick<Criterion, 'met' | 'applies'>): Tick => (d.applies === false ? 'moot' : d.met ? 'met' : 'unmet');
/** A report's confidence as every surface says it (R7): `unknown` where the worker left it out (S80), else `shown`. */
export const confidenceOf = (c: Report['confidence'], shown: (n: number) => string = String): string => (c === null ? 'unknown' : shown(c));
/** **A report's summary is its headline**. A schema that says "one or two sentences" does not hold it: one ran to
 *  16,013 characters, and the report screen and the done line print it whole. One line, under this, saying what
 *  changed; the reasoning goes in `notes`. */
export const HEADLINE_CHARS = 90;

const HASH = /^[0-9a-f]{7,40}$/u;
/** A commit hash: seven to forty hex characters with a digit and a letter among them — `deadbeef` is a word. */
const isHash = (token: string): boolean => HASH.test(token) && /\d/u.test(token) && /[a-f]/u.test(token);
const hashIn = (text: string): boolean => text.toLowerCase().split(/[^0-9a-z]+/u).some(isHash);
const SENTENCE_END = /[.!?]\s+\S/u;
/** The narrator's opening — `I started by…`, `We first…` — is a story, whatever its length. */
const NARRATED = /^(?:I|We)\s/u;

/** Why a summary is not a headline — '' when it is: too long, more than one line or sentence, told as a story, or
 *  narrating commit hashes. What the runner sends back once for a rewrite (`harness/dispute.ts`). */
export const headlineFault = (summary: string): string => {
  const s = summary.trim();
  if (s.length > HEADLINE_CHARS) return `the summary is ${String(s.length)} characters, over ${String(HEADLINE_CHARS)}`;
  if (s.includes('\n') || SENTENCE_END.test(s)) return 'the summary is more than one line';
  if (NARRATED.test(s)) return 'the summary is told as a story';
  return hashIn(s) ? 'the summary narrates a commit hash' : '';
};

/** The words that bring a hash in — `in 3f9a2c1d`, `(see 3f9a2c1d)`, `commits 3f9a2c1 and 4e5f6a7` — taken out with
 *  it, so no `Added the retry in` is left behind. Each hex word is still held to `isHash`: `in deadbeef` stays. */
const HASH_WORDS: ReadonlySet<string> = new Set(['in', 'at', 'on', 'as', 'of', 'from', 'via', 'by', 'see', 'with', 'commit', 'commits', 'sha', 'and', '&']);
/** What a sentence ends on, kept where its hash went; what a taken-out phrase leaves open at either end of the rest. */
const STOPS = '.!?';
const OPEN = ',;:—–- ';
/** What a summary that named only commits comes to: never an empty headline, never the hash. */
export const NO_HEADLINE = 'no headline: the summary named only commits';

/** What a phrase is trimmed of at its ends: one of `chars`, or whatever is not a letter or a digit. */
type Wraps = (c: string) => boolean;
const among = (chars: string): Wraps => (c) => chars.includes(c);
const notWord: Wraps = (c) => !/[\p{L}\p{N}]/u.test(c);

const trimEnd = (text: string, wraps: Wraps): string => {
  let to = text.length;
  while (to > 0 && wraps(text.charAt(to - 1))) to -= 1;
  return text.slice(0, to);
};
const trimBoth = (text: string, wraps: Wraps): string => {
  let from = 0;
  while (from < text.length && wraps(text.charAt(from))) from += 1;
  return trimEnd(text.slice(from), wraps);
};
/** A token without whatever wraps it — brackets, quotes, Markdown's `**` and `_`, the punctuation after it — so
 *  `**3f9a2c1d**.` is held to `isHash` as `3f9a2c1d`; a token of nothing but punctuation, `&`, is itself. */
const bare = (token: string): string => {
  const word = trimBoth(token, notWord).toLowerCase();
  return word === '' ? token : word;
};

const stopOf = (text: string): string => (STOPS.includes(text.slice(-1)) ? text.slice(-1) : '');

/** A hash left out of `kept`, and the words before it that brought it in; the stop it ended on moves to what is left. */
const dropHash = (kept: string[], hash: string): void => {
  while (kept.length > 0 && HASH_WORDS.has(bare(kept.at(-1) ?? ''))) kept.pop();
  const stop = stopOf(hash);
  const last = kept.pop();
  if (last !== undefined) kept.push(stop === '' ? last : `${trimEnd(last, among(OPEN + STOPS))}${stop}`);
};

/** A sentence with its hashes taken out, each with the words that brought it in; the stop it ended on is kept. */
const unhashed = (text: string): string => {
  const kept: string[] = [];
  for (const token of text.split(/\s/u).filter((t) => t !== '')) {
    if (isHash(bare(token))) dropHash(kept, token);
    else kept.push(token);
  }
  const said = kept.join(' ');
  const stop = stopOf(said);
  return `${trimBoth(stop === '' ? said : said.slice(0, -1), among(OPEN))}${stop}`;
};

/** The headline a summary comes to when its worker would not write one: its first line and sentence, no hashes nor
 *  the words that named them, cut at a word under the limit. The face's and the done line's one reading of a summary (R7). */
export const headlineOf = (summary: string): string => {
  const line = summary.trim().split('\n')[0] ?? '';
  const end = line.search(SENTENCE_END);
  const first = end < 0 ? line : line.slice(0, end + 1);
  const said = unhashed(first);
  return said === '' && first.trim() !== '' ? NO_HEADLINE : clipWords(said, HEADLINE_CHARS);
};

/** **The bound's last answer**: a summary that is still not a headline — a worker's second story, or a room's CLI,
 *  which nothing sends back to — becomes its headline, the whole of it kept in `notes` for the trace. One reading for
 *  `harness/dispute.ts` and `harness/room-done.ts` alike. */
export const cutToHeadline = (report: Report): Report =>
  headlineFault(report.summary) === '' ? report : { ...report, summary: headlineOf(report.summary), notes: [report.notes ?? '', report.summary].filter((n) => n !== '').join('\n\n') };

export type Checkpoint = z.infer<typeof checkpointSchema>;
export type WorkerOutput = z.infer<typeof workerOutputSchema>;

/** What a worker is handed: the wire without the counts its commits supply. A stored report keeps them, so parsing
 *  still reads them. */
export const workerOutputJsonSchema = toJsonSchema(wireSchema.extend({ changes: z.array(change.omit({ added: true, removed: true })).nullish() }));

/** The same shape, closed and null-tolerant, for vendors that enforce strict schemas (Codex/OpenAI). */
export const workerOutputStrictSchema = strictJsonSchema(workerOutputJsonSchema);

const defined = (o: Record<string, unknown>): Record<string, unknown> => Object.fromEntries(Object.entries(o).filter(([, v]) => v !== undefined && v !== null));

/** A worker with no schema enforced on it (a CLI on a terminal, M17 17.2) reaches for the nearest word: the ones
 *  the first drives reached for are read as what they mean before the schema judges, so a report is not lost to
 *  a synonym. The wire schema itself stays the enum — it is what the strict vendors are handed. */
const KIND_SYNONYMS: Readonly<Record<string, string>> = { created: 'added', new: 'added', changed: 'modified', updated: 'modified', edited: 'modified', removed: 'deleted' };
const withKinds = (value: unknown): unknown => {
  if (!isObject(value) || !Array.isArray(value['changes'])) return value;
  return { ...value, changes: value['changes'].map((c: unknown) => (isObject(c) && typeof c['kind'] === 'string' ? { ...c, kind: forWord(KIND_SYNONYMS, c['kind'], c['kind']) } : c)) };
};

/** The same forgiveness for the reviewer's list, and for the same reason. `findings` is a *review's* shape, and the
 *  contract a non-review worker is given never mentions it; workers still filled it with the nearest meaning of the
 *  English word: sentences, or `{severity: 'info', …}`. The strict item shape then rejected the array, `parseWorkerOutput`
 *  returned null for the *whole* report, and three finished tasks were announced as "worker returned no report
 *  or checkpoint" — each with a complete, correct report on disk, which `readReport` then deleted unread
 *  (2026-09-04, #39 #41 #42; the cause was only visible in the vendor's own transcript). What is a finding is
 *  kept, what is not is dropped: a review keeps everything it found, and no worker loses a report to a field it
 *  was never asked to fill. A checkpoint's `found` is held the same way: a place it cannot use is dropped, never the
 *  checkpoint a successor needs. */
const kept = (value: Record<string, unknown>, key: string, schema: z.ZodType): Record<string, unknown> => {
  const list = value[key];
  return Array.isArray(list) ? { ...value, [key]: list.filter((f: unknown) => schema.safeParse(f).success) } : value;
};
/** **A finding is its severity and its claim.** A file or a line that is missing or cannot be read is left empty, and the
 *  finding is about the whole file or the whole change (`hunks.ts placeOf`): "it does not do what was asked" has no line. */
export const placeRead = (f: unknown): unknown => (isObject(f) ? { ...f, path: z.string().trim().catch('').parse(f['path']), line: z.coerce.number().int().nonnegative().catch(0).parse(f['line']) } : f);
/** A must-fix whose check cannot be read keeps its place and loses only the check — a note then, never a lost finding. */
const checkRead = (f: unknown): unknown => isObject(f) && f['check'] !== undefined && f['check'] !== null && !findingCheckSchema.safeParse(f['check']).success ? { ...f, check: null } : f;
const withChecks = (value: unknown): unknown => (isObject(value) && Array.isArray(value['findings']) ? { ...value, findings: value['findings'].map((f: unknown) => checkRead(placeRead(f))) } : value);
const withFindings = (value: unknown): unknown => (isObject(value) ? kept(kept(value, 'findings', finding), 'found', foundSchema) : value);

/** A fact's id as a worker writes it back: `N`, or `#N` as the brief prints it. Anything else names no fact. */
const factId = (v: unknown): number | null => {
  const n = typeof v === 'string' && /^#?\d+$/u.test(v.trim()) ? Number(v.trim().replace('#', '')) : v;
  return typeof n === 'number' && Number.isSafeInteger(n) && n >= 0 ? n : null;
};
const disputed = (v: unknown): readonly { readonly id: number; readonly why: string }[] => {
  const id = isObject(v) ? factId(v['id']) : null;
  return id === null || !isObject(v) ? [] : [{ id, why: typeof v['why'] === 'string' ? v['why'] : '' }];
};

/** The same forgiveness for the facts a report cites (row 52): an id it cannot read is dropped, never the report. */
const withFacts = (value: unknown): unknown => {
  if (!isObject(value)) return value;
  const used = value['facts_used'];
  const wrong = value['facts_wrong'];
  return { ...value, facts_used: Array.isArray(used) ? used.flatMap((v) => factId(v) ?? []) : null, facts_wrong: Array.isArray(wrong) ? wrong.flatMap(disputed) : null };
};

/** A prose-final report context, never inferred from a worker's words or an earlier lease; no runner path supplies one since the lean loop was removed. */
export type ReportContext = { readonly brief: string; readonly checkpoint?: boolean };

const REPORT_REFUSED = 'worker report did not match the current task identity or schema';
/** Both the shared boundary and raw report-tool adapters refuse report mechanics before judging the work. */
export const reportRefused = (error: string | null): boolean =>
  error?.startsWith(REPORT_REFUSED) === true || error === 'report did not match the schema';

/** Words that answer, as opposed to a structured report that failed its schema. */
const isProse = (text: string): boolean => text !== '' && text !== 'null' && !['{', '[', '```'].some((start) => text.startsWith(start));

/** An object that says which output it is. */
const named = (value: unknown): value is Record<string, unknown> => isObject(value) && typeof value['kind'] === 'string';

/** **What a final message may hold, in the order it is read**: the whole of it as JSON; else each object in it wherever
 *  it starts — a report after "Here is my report:" was read as no report; else, where a report context lets a worker
 *  finish in prose and it wrote no report object, its words. The kind is decided here: only a message that is its
 *  object (whole, or opening with it) may leave the kind to the context. An object inside prose without a kind is
 *  something the answer quotes — a config, an example — and was taken as the report, its words lost. */
function* finalSources(raw: unknown, context: ReportContext | undefined): Generator {
  if (typeof raw !== 'string') { yield raw; return; }
  const text = raw.trim();
  const json = parseJson(text);
  if (json !== null) { yield json; return; }
  const prose = isProse(text);
  let found = false;
  for (const value of objectsIn(text)) if (!prose || named(value)) { found = true; yield value; }
  if (!found && context !== undefined && context.checkpoint !== true && prose) yield { kind: 'report', summary: headlineOf(text), notes: text };
}

const answersContext = (source: Record<string, unknown>, context: ReportContext): boolean => {
  const brief = source['brief'];
  if (brief === undefined || brief === null) return true;
  return typeof brief === 'string' && (brief.trim() === '' || brief.trim() === context.brief);
};

const contextualSource = (source: unknown, context: ReportContext | undefined): unknown => {
  if (context === undefined || !isObject(source)) return source;
  if (!answersContext(source, context)) return null;
  if (context.checkpoint === true && source['kind'] !== 'checkpoint') return null;
  return source['kind'] === undefined ? { ...source, kind: 'report' } : source;
};

const contextualOutput = (output: WorkerOutput, context: ReportContext | undefined): WorkerOutput | null => {
  if (context === undefined || output.kind === 'checkpoint') return output;
  return { ...output, brief: context.brief };
};

/** A stored report's `unheld` survives being read again, as `findingsSourceValid` does: a re-check holds an empty
 *  branch to the files its report named. What a worker writes there itself is read over by `committed.ts`. */
const unheldIn = (source: unknown): { readonly unheld?: string[] } => {
  const list = isObject(source) ? source['unheld'] : undefined;
  const paths = Array.isArray(list) ? list.filter((p): p is string => typeof p === 'string') : [];
  return paths.length === 0 ? {} : { unheld: paths };
};

/** One source read against the schema: its output, or null where it does not fit. */
const outputOf = (raw: unknown, context: ReportContext | undefined): WorkerOutput | null => {
  const source = withChecks(contextualSource(raw, context));
  const findingsValid = isObject(source) && Array.isArray(source['findings'])
    && source['findings'].every((item: unknown) => findingSchema.safeParse(item).success)
    && source['findingsSourceValid'] !== false;
  const value: unknown = withFacts(withUnreached(withFindings(withKinds(source))));
  // The kind is decided before the schema salvages a field: only the context may supply it, never a dropped field.
  const wire = named(value) ? salvaged(wireSchema, value) : null;
  if (wire === null) return null;
  const said = required(defined(wire.data), wire.data.kind);
  const parsed = salvaged(workerOutputSchema, { ...said.value, ...(wire.data.kind === 'report' && !findingsValid ? { findingsSourceValid: false } : {}), ...unheldIn(source) });
  return parsed === null ? null : contextualOutput(noted(parsed.data, [...wire.dropped, ...said.dropped, ...parsed.dropped]), context);
};
/** Structured SDK output keeps its schema. Only a report context lets a worker finish with prose; no runner path supplies
 *  one since the lean loop was removed. The first of a final message's sources that fits the schema is its output. */
export const parseWorkerOutput = (raw: unknown, context?: ReportContext): WorkerOutput | null => {
  for (const source of finalSources(raw, context)) {
    const output = outputOf(source, context);
    if (output !== null) return output;
  }
  return null;
};

// The worker owns its words; the daemon supplies the committed file list (`committed.ts`).
type Tree = { readonly path: string; readonly base: string };

/** What a leg's output comes to at the one boundary every worker passes: the worker's own words, and the files its
 *  report names read from its commits (`committed.ts`). */
type ReportSave = { readonly beforeReport?: (report: Report) => Promise<Result<unknown, string>> };

/** **A leg whose answer is its whole product**: a review, an investigation, a run or browse task, and an answer session
 *  need leave nothing in git to judge, so a report written from their words stands without it. */
export const answersOnly = (o: { readonly mode: Mode; readonly answer?: true | undefined }): boolean => o.mode !== 'implement' || o.answer === true;

/** `answersOnly`: set for a leg whose words stand as its report with no work left in git. `forkedAt`: where the task's
 *  branch left the one it lands on, read as the report comes, '' where git could not say. A resume's `tree` starts at the
 *  tip it took up, so read from there, work taken back out would be files the report never claimed. */
type Normalize = { readonly tree: Tree; readonly answersOnly?: boolean; readonly forkedAt?: () => Promise<string> } & ReportSave;
const normalized = async (event: Extract<WorkerEvent, { type: 'output' }>, o: Normalize): Promise<WorkerEvent> => {
  if (event.source === 'prose' && o.answersOnly !== true && !await workLeft(o.tree)) return NO_REPORT_ERROR;
  const kept = event.output.kind === 'report' ? await o.beforeReport?.(event.output) : undefined;
  if (kept !== undefined && !kept.ok) return { type: 'error', message: `reported work was not committed: ${kept.error}` };
  return { ...event, output: await keptWithCommits(event.output, { path: o.tree.path, base: (await o.forkedAt?.()) ?? o.tree.base }) };
};

/** One boundary for PTY, raw and SDK workers; legacy events pass through unchanged. */
const sending = (o: { readonly salvage?: boolean; readonly nativeUsage?: SendOptions['nativeUsage']; readonly nativeRequest?: SendOptions['nativeRequest']; readonly invocation?: SendOptions['invocation']; readonly callRoom?: SendOptions['callRoom'] }): SendOptions | undefined => {
  const settings: SendOptions = {
    ...(o.invocation === undefined ? {} : { invocation: o.invocation }),
    ...(o.callRoom === undefined ? {} : { callRoom: o.callRoom }),
    ...(o.nativeUsage === undefined ? {} : { nativeUsage: o.nativeUsage }),
    ...(o.nativeRequest === undefined ? {} : { nativeRequest: o.nativeRequest }),
    ...(o.salvage === true ? { noReport: 'defer' as const } : {}),
  };
  return Object.keys(settings).length === 0 ? undefined : settings;
};
export async function* reportingEvents(worker: Pick<Worker, 'send'>, input: string, o: Normalize & { readonly signal: AbortSignal; readonly salvage?: boolean; readonly nativeUsage?: import('../core/native-usage.js').NativeUsageSink; readonly nativeRequest?: SendOptions['nativeRequest']; readonly invocation?: SendOptions['invocation']; readonly callRoom?: SendOptions['callRoom'] }): AsyncIterable<WorkerEvent> {
  for await (const event of worker.send(input, o.signal, undefined, sending(o))) {
    yield event.type === 'output' ? await normalized(event, o) : event;
  }
}

/** A task row's stored report, where it holds one (`TaskRow.report`): what its worker said it did, in its own words. */
export const reportIn = (stored: string | null): Report | null => {
  const output = stored === null ? null : parseWorkerOutput(stored);
  return output?.kind === 'report' ? output : null;
};

/** **What a worker hands back, and nothing about how it works.** Each field is asked for what reads it: `summary` the
 *  board, the done line and a pull request's title; `changes` the report's file rows and the verifier's claimed-files
 *  check (`committed.ts`); `commit` the commit Briefy makes (`harness/salvage.ts`); `brief` the verifier's identity
 *  check; `done_when`, `needs_answer`, `open_questions` and `risks` the report face; `decisions` what a dependent task is handed
 *  (`harness/goal-waits.ts`); `notes` an answer's text and the trace; `conflict` the user's card
 *  (`harness/conflict.ts`). The push sentence is the publishing gate's, and a checkpoint is how unfinished work is
 *  handed over (`harness/rotation.ts`). */
export const REPORT_PROMPT =
  `Work until done, then output kind "report": summary, one line saying what changed; changes, a few words for each file you changed; commit, ${COMMIT_SAID}; and brief, the brief id you were given, copied exactly. Briefy commits your uncommitted work with that message when you report and reads the files from your commits, so you do not need to run git add or git commit. Do not push or open a pull request yourself, even where the task asks for one: Briefy pushes the branch and opens the pull request after its review, so report instead. Where they apply, also give done_when, the acceptance lines you did not meet or that do not apply, each with why in evidence; needs_answer, ${NEEDS_ANSWER_SAID}; open_questions, ${OPEN_QUESTIONS_SAID}; risks, follow-ups worth knowing; decisions, the choices your change made; and notes, your reasoning. If the task cannot be done as asked because two of its requirements, or a requirement and a test, contradict each other, do not edit, weaken or special-case a test to get past it: stop and output kind "report" with conflict naming exactly what contradicts what, and conflict_sides holding each side of it, one line each. If you have to stop before the task is done, output kind "checkpoint" instead (goal, done, remaining, decisions, files_touched, needs_answer, open_questions, failed_attempts — approaches that did not work, so nobody retries them — hypothesis, done_when with a tick against each criterion you have actually proved, and found — {path, line, claim} for each thing you established at a file:line, so the next leg goes straight there); the next leg continues from what you write there, not from your memory.`;

/** Asked only of a brief that prints a fact with its #id: the report's two lists are what renews the facts it used
 *  and corrects the ones it found wrong (`memory/use.ts`). */
export const FACTS_PROMPT = 'The facts in this brief carry #ids: facts_used lists the ids your work relied on, and facts_wrong lists {id, why} for each one you found to be wrong.';

/** **A turn the runner cut short is nobody's refusal** (row 41). The CLI ends the call it cut in the user's name —
 *  "The user doesn't want to proceed with this tool use. The tool use was rejected (eg. if it was a file edit, the
 *  new_string was NOT written to the file). STOP what you are doing and wait for the user to tell you how to proceed.",
 *  then "[Request interrupted by user for tool use]" (live on a private home, SDK 0.3.282, 2026-10-01) — and the
 *  checkpoint written next kept it as a failed attempt, which nobody retries, and as an open question, whose card the
 *  run then waited ten minutes on. Said in the checkpoint ask, and again to the run that goes on (`harness/legs.ts`). */
export const CUT_SHORT = 'A turn cut short here was Briefy taking a checkpoint, not anyone refusing: a call it cut off — even one reported as rejected by the user — is not a failed attempt or a question for anyone, and runs again if it is still needed.';

/** What the runner asks for when it stops a leg itself — a `/switch`, a `/pause`, a message, or a context at its
 *  ceiling. The same schema, asked for in the session that still has room to write it (§7, R15). */
export const CHECKPOINT_PROMPT = `Stop now and output kind "checkpoint" with everything done, remaining, decisions, files_touched, needs_answer (${NEEDS_ANSWER_SAID}), open_questions (${OPEN_QUESTIONS_SAID}), failed_attempts, hypothesis, done_when — the acceptance list with a tick against each criterion you have actually proved — and found: {path, line, claim} for each thing you established at a file:line. Someone else finishes this task from what you write here. ${CUT_SHORT}`;

/** Where a finding goes, said here for both reviews: a change that solved the wrong task has no line of its own. */
export const FINDING_PLACED = 'Give each finding its file and line wherever one exists. Where the change does not do what the task asked, that is a finding too, at the changed line nearest to it. Only a finding no line fits has path "" and line 0: it is about the whole change.';

/** **What a reviewer says of a change nobody asked for**, for both reviews: marked, never made to block. */
export const UNASKED_MARK = 'Where the change does something the task did not ask for, mark that finding "unasked": "changes-behaviour" where it changes what the code does for some input, with that input and its result before and after in "effect", such as "round_money(2.675): 2.67 before, 2.68 after"; "harmless" where nothing behaves differently. A finding about what was asked has no "unasked", and the mark changes no severity.';

export const REVIEW_PROMPT =
  `You are reviewing, not fixing: change nothing. Read the diff against the base branch and the files it touches; output kind "report" whose findings list every defect as {path, line, severity: blocker|must-fix|nit, claim, check, unasked, effect} with the evidence in the claim, and each blocker or must-fix with its check {file, content, run}. ${FINDING_PLACED} ${UNASKED_MARK} unread lists ${UNREAD_SAID}; unreached lists ${UNREACHED_SAID}: work nobody could read is said as not reviewed, never as clean. Summary is one sentence.`;

/** A checkpoint with nothing in it, and a report with nothing in it: the shapes callers fill one or two fields
 *  of (R7 — each literal had been written out by hand in the evals and the tests, so every new field on a
 *  schema meant editing all of them; `done_when` on the checkpoint was the field that proved it). */
export const emptyCheckpoint = (over: Partial<Checkpoint> = {}): Checkpoint => ({ kind: 'checkpoint', goal: '', done: [], remaining: [], decisions: [], files_touched: [], needs_answer: [], open_questions: [], failed_attempts: [], hypothesis: '', done_when: [], found: [], ...over });

/** What every adapter says when a session ended without a report or a checkpoint (R7: one spelling, read by the
 *  runner's salvage, `harness/salvage.ts`). */
export const NO_REPORT = 'worker returned no report or checkpoint';
/** …as that session's last event, with the fault its card says it in (`core/fault.ts`). */
export const NO_REPORT_ERROR: Extract<WorkerEvent, { type: 'error' }> = { type: 'error', message: NO_REPORT, fault: tryAgain('The agent stopped without a report', 'It never said what it did, so its work could not be checked.') };

export const emptyReport = (over: Partial<Report> = {}): Report => ({ kind: 'report', summary: '', changes: [], decisions: [], open_questions: [], lessons: [], confidence: 1, done_when: [], findings: [], ...over });

const PROSE_NOTE = 'Briefy read this report from the worker’s answer in prose: it gave none in the report schema.';
/** **A worker's last words in prose, as its report**: a model that answers without the schema, even when asked again,
 *  may still have done the work. The words are kept whole in notes; at the report boundary it stands on work left to
 *  judge, or as the answer of a leg whose answer is its product (`answersOnly`), and its files are read from its commits
 *  (`committed.ts`). Confidence 0, as a report written from git has: the repo's checks judge it, and a review given in
 *  prose never passes as a clean one (`harness/reviewed.ts`). Null where none of it is prose. */
export const proseReport = (said: readonly string[]): Report | null => {
  const texts = said.map((t) => t.trim()).filter((t) => t !== '');
  const prose = texts.find(isProse);
  return prose === undefined ? null : emptyReport({ summary: headlineOf(prose), notes: [...texts, PROSE_NOTE].join('\n\n'), confidence: 0 });
};

/** The two shapes, written out for a worker that has no schema enforced on it — a CLI on a terminal (M17 17.2):
 *  the first real drive wrote `changes` as sentences and the turn ended with no report. Typed, so the example
 *  cannot drift from the schema; `parseWorkerOutput` accepts both, which a test holds. */
const REPORT_EXAMPLE: z.input<typeof reportSchema> = { kind: 'report', summary: 'one line saying what changed', changes: [{ path: 'src/a.ts', kind: 'modified', note: 'a few words' }], commit: COMMIT_SAID, brief: 'the brief id you were given', done_when: [{ criterion: '…', met: false, evidence: 'why it does not apply', applies: false }], needs_answer: [], open_questions: [], risks: [], decisions: ['…'], notes: 'your reasoning, for the trace', conflict: '', conflict_sides: [] };
const CHECKPOINT_EXAMPLE: Checkpoint = { kind: 'checkpoint', goal: '…', done: ['…'], remaining: ['…'], decisions: [], files_touched: ['src/a.ts'], needs_answer: [], open_questions: [], failed_attempts: ['what did not work'], hypothesis: 'what to try next', done_when: [{ criterion: '…', met: false, evidence: '' }], found: [{ path: 'src/a.ts', line: 42, claim: 'what you established there' }] };
export const outputShapesFor = (mode: Mode): string => `A report is ${JSON.stringify(mode === 'review' ? { ...REPORT_EXAMPLE, findings: [{ path: 'src/a.ts', line: 12, severity: 'must-fix', claim: 'what is wrong, with the evidence', check: REVIEW_CHECK_EXAMPLE }], unread: [], unreached: [] } : REPORT_EXAMPLE)}; a field your task names beyond these goes beside them; a checkpoint is exactly ${JSON.stringify(CHECKPOINT_EXAMPLE)} — in these types; a change's kind is one of added, modified, deleted; a done_when line that does not apply to this change is applies: false and met: false with why in evidence — never a tick${mode === 'review' ? '; each blocker or must-fix carries check: source {file, content, run} for Briefy to execute after its one fix round, a test that fails while the defect is there' : ''}.`;
