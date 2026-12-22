// A worker's durable output: reports and checkpoints.
import { z } from 'zod';
import { objectIn, parsed as parseJson } from '../core/json.js';
import { isObject, strictJsonSchema, toJsonSchema } from '../core/schema.js';
import { clipWords } from '../ui/paint/lay.js';
import { keptWithCommits, workLeft } from './committed.js';
import type { Worker, WorkerEvent, SendOptions } from './adapter.js';
import { findingCheckSchema, REVIEW_CHECK_EXAMPLE } from './review-check.js';
import type { Mode } from '../core/intent.js';
import type { Result } from '../core/result.js';
import { tryAgain } from '../core/fault.js';
import { DECISION_SHAPE } from '../memory/kinds.js';

const CONFIDENCE_MAX = 1;

/** `added`/`removed` are the file's `+a −d`, the row the report face draws per file — read from the commits
 *  (`committed.ts`), never counted by the worker, so the schema a worker is handed leaves them out. */
const change = z.object({ path: z.string(), kind: z.enum(['added', 'modified', 'deleted']), note: z.string(), added: z.number().int().nonnegative().nullish(), removed: z.number().int().nonnegative().nullish() });
/** `applies: false` is the third answer an acceptance line has (row 13): not proven, not failed — *does not apply
 *  to this change*, with why in `evidence`. Without it a worker had two words for "a plain-JS repo has no types" and
 *  picked the tick, so two lines read ✓ against their own evidence. Absent reads as `true`. */
const criterion = z.object({ criterion: z.string(), met: z.boolean(), evidence: z.string(), applies: z.boolean().nullish(), /** The command that proved it, beside the line; its output is `evidence`, folded on the face. */ command: z.string().nullish() });
/** A reviewer's finding: where, how bad, and the claim with its evidence — never prose (R14, E12). */
/** One finding, the reviewer's unit — exported for the one-call review, which reads the same shape off one answer (fix 4).
 *  `check`: the test a blocker or must-fix comes with, which Briefy runs after its one fix round (`round-check.ts`). */
export const findingSchema = z.object({ path: z.string(), line: z.number().int().nonnegative(), severity: z.enum(['blocker', 'must-fix', 'nit']), claim: z.string(), check: findingCheckSchema.nullish() });
const finding = findingSchema;
export type Finding = z.infer<typeof findingSchema>;
/** **What a leg established, and where** (investigate #517): the reviewer's finding without a severity — a leg still
 *  working judges nothing — at a real line of a named file. It rides the handoff, so a fresh leg goes straight to the
 *  line instead of reading its way back to it. A path of blanks or line 0 names no place: refused, item by item. */
const foundSchema = findingSchema.omit({ severity: true, check: true }).extend({ path: z.string().refine((p) => p.trim() !== ''), line: z.number().int().min(1) });
export type Found = z.infer<typeof foundSchema>;

/** What a worker is told its report's `commit` is: the schema's description and the terminal's example, one spelling. */
const COMMIT_SAID = 'this work’s commit message, as this repo’s commit rules and its commit-msg hook ask: a subject line, then a blank line and a body where one is asked';

/** Lists default to empty: strict vendors send null for what they leave out. Confidence left out is unknown, `null`
 *  (S80) — never a number the worker did not say: a 0.5 put in its place read on `/report` as the worker's own. */
export const reportSchema = z.object({
  kind: z.literal('report'),
  summary: z.string(),
  changes: z.array(change).default([]),
  decisions: z.array(z.string()).default([]),
  open_questions: z.array(z.string()).default([]),
  lessons: z.array(z.string()).default([]),
  confidence: z.number().min(0).max(CONFIDENCE_MAX).nullable().default(null),
  done_when: z.array(criterion).default([]),
  findings: z.array(finding).default([]),
  /** Internal provenance survives storage; a defaulted or filtered list is not an explicit empty verdict. */
  findingsSourceValid: z.literal(false).optional(),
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
  /** Each side of `conflict`, in the worker's own words, one line each: the choices on the owner's card beside kill
   *  (S56). Named by the worker rather than cut out of the conflict's prose, which split on a word mid-sentence
   *  ("…; the test conflicts with it") offered the owner a fragment and a pronoun. Optional for the reason `brief` is. */
  conflict_sides: z.array(z.string()).optional(),
  /** **What the work stood on, and what it found wrong** (row 52): the ids the brief prints beside each recalled
   *  fact. A task that passes renews the facts it used, and a fact found wrong is shortened or said
   *  (`memory/use.ts`) — on the owner's store not one of 61 worker facts had ever been reconfirmed (2026-10-03),
   *  because a worker repeating a lesson rewords it and only an exact repeat renewed one. Optional for the reason
   *  `brief` is. */
  facts_used: z.array(z.number().int().nonnegative()).optional(),
  facts_wrong: z.array(z.object({ id: z.number().int().nonnegative(), why: z.string() })).optional(),
  /** **Risks or follow-ups**, one line each — the report face's last section (the owner, 2026-10-15). Optional for
   *  the reason `brief` is. */
  risks: z.array(z.string()).optional(),
  /** The worker's reasoning: the story a summary used to be. The trace keeps it; the report face never draws it. */
  notes: z.string().optional(),
  /** **This work's commit message, in the worker's own words** (`COMMIT_SAID`). A message Briefy words from the
   *  headline knows nothing of a repo's rule for a commit's body — a ticket, a sign-off, an ID: the final race's five
   *  landings were refused by its hook for it (2026-12-03). The worker read the repo, so it words the message
   *  (`harness/salvage.ts ownWording`), and the repo's own commit-msg hook checks it where it always has, at the
   *  landing. Absent, empty or no message: the headline words the commit, as before. Optional for the reason `brief` is. */
  commit: z.string().optional(),
  /** Internal provenance, never on the wire (`committed.ts`): the paths the worker named that its commits do not hold —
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
  open_questions: z.array(z.string()).nullish(),
  lessons: z.array(z.string()).nullish(),
  confidence: z.number().nullish(),
  done_when: z.array(criterion).nullish(),
  findings: z.array(finding).nullish(),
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
export type Criterion = z.infer<typeof criterion>;

/** Where an acceptance line stands, in one reading every surface draws (R7): a line that does not apply is neither
 *  ticked nor crossed, whatever `met` says. */
export type Tick = 'met' | 'unmet' | 'moot';
export const tickOf = (d: Pick<Criterion, 'met' | 'applies'>): Tick => (d.applies === false ? 'moot' : d.met ? 'met' : 'unmet');
/** A report's confidence as every surface says it (R7): `unknown` where the worker left it out (S80), else `shown`. */
export const confidenceOf = (c: Report['confidence'], shown: (n: number) => string = String): string => (c === null ? 'unknown' : shown(c));
/** **A report's summary is its headline** (the owner, 2026-10-15: reports read as raw-text stories). The schema said
 *  "one or two sentences" and nothing held it: #286's ran to 16,013 characters, and the report screen and the done
 *  line printed it whole. One line, under this, saying what changed; the reasoning goes in `notes`. */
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

/** **The bound's last answer** (the owner, 2026-10-15): a summary that is still not a headline — a worker's second
 *  story, or a room's CLI, which nothing sends back to — becomes its headline, the whole of it kept in `notes` for the
 *  trace. One reading for `harness/dispute.ts` and `harness/room-done.ts` alike (R7). */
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
  return { ...value, changes: value['changes'].map((c: unknown) => (isObject(c) && typeof c['kind'] === 'string' ? { ...c, kind: KIND_SYNONYMS[c['kind']] ?? c['kind'] } : c)) };
};

/** The same forgiveness for the reviewer's list, and for the same reason. `findings` is a *review's* shape, but
 *  `outputShapesFor` shows it to every worker and ends "every field, these types, no others" — while the contract
 *  a non-review worker is given never mentions it. So workers filled it with the nearest meaning of the English
 *  word: sentences, or `{severity: 'info', …}`. The strict item shape then rejected the array, `parseWorkerOutput`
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
/** A must-fix whose check cannot be read keeps its place and loses only the check — a note then, never a lost finding. */
const checkRead = (f: unknown): unknown => isObject(f) && f['check'] !== undefined && f['check'] !== null && !findingCheckSchema.safeParse(f['check']).success ? { ...f, check: null } : f;
const withChecks = (value: unknown): unknown => (isObject(value) && Array.isArray(value['findings']) ? { ...value, findings: value['findings'].map(checkRead) } : value);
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

const finalSource = (raw: unknown, context: ReportContext | undefined): unknown => {
  if (typeof raw !== 'string') return raw;
  const text = raw.trim();
  const json = parseJson(text);
  if (json !== null) return json;
  if (text.startsWith('```')) return objectIn(text);
  if (context === undefined) return null;
  if (context.checkpoint === true) return objectIn(text);
  return isProse(text) ? { kind: 'report', summary: headlineOf(text), notes: text } : null;
};

const answersContext = (source: Record<string, unknown>, context: ReportContext): boolean => {
  const brief = source['brief'];
  if (brief === undefined || brief === null) return true;
  return typeof brief === 'string' && (brief.trim() === '' || brief.trim() === context.brief);
};

const contextualSource = (raw: unknown, context: ReportContext | undefined): unknown => {
  const source = finalSource(raw, context);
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

/** The value without each part an issue names: the item of a list an issue is inside, else the whole field. `kind`
 *  is never dropped: without it nothing says what the output is. */
const without = (value: Record<string, unknown>, issues: readonly z.core.$ZodIssue[]): Record<string, unknown> => {
  const items = new Set(issues.flatMap(({ path: [key, at] }) => (typeof key === 'string' && typeof at === 'number' && Array.isArray(value[key]) ? [`${key}:${String(at)}`] : [])));
  const fields = new Set(issues.flatMap(({ path: [key, at] }) => (typeof key === 'string' && key !== 'kind' && !(typeof at === 'number' && Array.isArray(value[key])) ? [key] : [])));
  return Object.fromEntries(Object.entries(value).filter(([key]) => !fields.has(key)).map(([key, v]) => [key, Array.isArray(v) ? v.filter((_, i) => !items.has(`${key}:${String(i)}`)) : v]));
};
/** **One bad field is not the whole report**: a confidence of 85, a change without its note or a list given as text
 *  was refused with everything else the worker said. Each part the schema refuses is dropped and named, the rest kept;
 *  null only where nothing is left to drop. */
const salvaged = <T>(schema: z.ZodType<T>, value: Record<string, unknown>): { readonly data: T; readonly dropped: readonly string[] } | null => {
  const dropped: string[] = [];
  for (let current = value; ;) {
    const read = schema.safeParse(current);
    if (read.success) return { data: read.data, dropped };
    const next = without(current, read.error.issues);
    if (JSON.stringify(next) === JSON.stringify(current)) return null;
    dropped.push(...read.error.issues.map((issue) => `${issue.path.join('.')}: ${issue.message}`));
    current = next;
  }
};
/** What was dropped, kept in the report's notes, so the trace says why a field the worker wrote is not there. */
const noted = (output: WorkerOutput, dropped: readonly string[]): WorkerOutput =>
  dropped.length === 0 || output.kind !== 'report' ? output : { ...output, notes: [output.notes ?? '', `Briefy dropped what the report schema refused — ${dropped.join('; ')}`].filter((n) => n !== '').join('\n\n') };

/** What stands for the one field a kind cannot be read without, where its worker left it out. */
export const NO_SUMMARY = 'no headline: the report had no summary';
const REQUIRED: Readonly<Record<WorkerOutput['kind'], readonly [field: string, standIn: string]>> = { report: ['summary', NO_SUMMARY], checkpoint: ['goal', ''] };

/** **The one required field left out is not the whole output**: everything else the worker said is kept, the field
 *  stood in for and named. An output that said nothing else is left to be refused: there is nothing to keep. */
const required = (said: Record<string, unknown>, kind: WorkerOutput['kind']): { readonly value: Record<string, unknown>; readonly dropped: readonly string[] } => {
  const [field, standIn] = REQUIRED[kind];
  const alone = Object.keys(said).every((key) => key === 'kind' || key === 'brief' || key === field);
  return typeof said[field] === 'string' || alone ? { value: said, dropped: [] } : { value: { ...said, [field]: standIn }, dropped: [`${field}: left out`] };
};

/** Structured SDK output keeps its schema. Only a report context lets a worker finish with prose; no runner path supplies one since the lean loop was removed. */
export const parseWorkerOutput = (raw: unknown, context?: ReportContext): WorkerOutput | null => {
  const source = withChecks(contextualSource(raw, context));
  const findingsValid = isObject(source) && Array.isArray(source['findings'])
    && source['findings'].every((item: unknown) => findingSchema.safeParse(item).success)
    && source['findingsSourceValid'] !== false;
  const value: unknown = withFacts(withFindings(withKinds(source)));
  const wire = isObject(value) ? salvaged(wireSchema, value) : null;
  if (wire === null) return null;
  const said = required(defined(wire.data), wire.data.kind);
  const parsed = salvaged(workerOutputSchema, { ...said.value, ...(wire.data.kind === 'report' && !findingsValid ? { findingsSourceValid: false } : {}), ...unheldIn(source) });
  return parsed === null ? null : contextualOutput(noted(parsed.data, [...wire.dropped, ...said.dropped, ...parsed.dropped]), context);
};

// The worker owns its words; the daemon supplies the committed file list (`committed.ts`).
type Tree = { readonly path: string; readonly base: string };

/** What a leg's output comes to at the one boundary every worker passes: the worker's own words, and the files its
 *  report names read from its commits (`committed.ts`). */
type ReportSave = { readonly beforeReport?: (report: Report) => Promise<Result<unknown, string>> };
const normalized = async (event: Extract<WorkerEvent, { type: 'output' }>, o: { readonly tree: Tree } & ReportSave): Promise<WorkerEvent> => {
  if (event.source === 'prose' && !await workLeft(o.tree)) return NO_REPORT_ERROR;
  const kept = event.output.kind === 'report' ? await o.beforeReport?.(event.output) : undefined;
  if (kept !== undefined && !kept.ok) return { type: 'error', message: `reported work was not committed: ${kept.error}` };
  return { ...event, output: await keptWithCommits(event.output, o.tree) };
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
export async function* reportingEvents(worker: Pick<Worker, 'send'>, input: string, o: { readonly signal: AbortSignal; readonly tree: Tree; readonly salvage?: boolean; readonly nativeUsage?: import('../core/native-usage.js').NativeUsageSink; readonly nativeRequest?: SendOptions['nativeRequest']; readonly invocation?: SendOptions['invocation']; readonly callRoom?: SendOptions['callRoom'] } & ReportSave): AsyncIterable<WorkerEvent> {
  for await (const event of worker.send(input, o.signal, undefined, sending(o))) {
    yield event.type === 'output' ? await normalized(event, o) : event;
  }
}

/** A task row's stored report, where it holds one (`TaskRow.report`): what its worker said it did, in its own words. */
export const reportIn = (stored: string | null): Report | null => {
  const output = stored === null ? null : parseWorkerOutput(stored);
  return output?.kind === 'report' ? output : null;
};

/** A lesson's one shape, in the words a worker is asked for it: the report shows it (`report-text.ts`), and a PR fix's
 *  `check <name>: <command>` is read off it (`pr-fix.ts`). Kept in memory until 2026-12-13. */
const LESSON_SHAPE = 'when: <the situation>; cause: <why it happens>; fix: <what to do>; check: <how to see it worked>';

/** What `changes` holds (task row 114), said here once for every worker: a few words a file. Which files, their kinds and
 *  counts are read from the commits (`committed.ts`), so a worker no longer reads its own commit back to count them. */
export const REPORT_PROMPT =
  `Work until done, then output kind "report" (summary, changes, decisions, open_questions, risks, notes, commit, lessons, confidence, done_when, facts_used, facts_wrong, and brief — the brief id you were given, copied exactly). summary is one headline line under ${String(HEADLINE_CHARS)} characters saying what changed — no story, no commit hashes; your reasoning goes in notes. changes gives a few words for each file you changed, and says so on a file where you removed, moved or replaced tests; Briefy reads the files, their kinds and their line counts from your commits, so do not count them. done_when lists only the acceptance lines you did not meet or that do not apply, each with why in evidence; a line you met needs no entry, and no command or output is copied: run the checks your change needs, and Briefy runs the repo's checks again and keeps their output. open_questions holds only what the developer must decide, one line each; risks holds follow-ups, one line each. decisions holds the choices your change made, one line each; one written as ${DECISION_SHAPE}, its because carrying the numbers that decided it, is kept for this repo's later tasks, so what you did not do, did as told or assumed goes in notes. facts_used lists the #ids of the facts in your brief that your work relied on, and facts_wrong lists {id, why} for each of them you found to be wrong. Each lesson is one line, ${LESSON_SHAPE}, and only what the next task here could not already know: a fact your brief shows goes in facts_used, never in lessons again. If the task cannot be done as asked because two of its requirements, or a requirement and a test, contradict each other, do not edit, weaken or special-case a test to get past it: stop and output kind "report" with conflict naming exactly what contradicts what, and conflict_sides holding each side of it, one line each. Keep your work on disk as you go: whatever the task asks you to write into the repo, write each finished part of it, never all of it at the end. Briefy commits your uncommitted work when you report, with commit as its message — ${COMMIT_SAID} — so you do not need to run git add or git commit; a hand-over keeps your files and your checkpoint, not your memory. Do not push or open a pull request yourself, even where the task asks for one: Briefy pushes the branch and opens the pull request after its review, so report instead. If the task is large, stop after a coherent chunk and output kind "checkpoint" (goal, done, remaining, decisions, files_touched, open_questions, failed_attempts — approaches that did not work, so nobody retries them — hypothesis, done_when with a tick against each criterion you have actually proved, and found — {path, line, claim} for each thing you established at a file:line, so the next leg goes straight there); you will be asked to continue.`;

/** **A turn the runner cut short is nobody's refusal** (row 41). The CLI ends the call it cut in the user's name —
 *  "The user doesn't want to proceed with this tool use. The tool use was rejected (eg. if it was a file edit, the
 *  new_string was NOT written to the file). STOP what you are doing and wait for the user to tell you how to proceed.",
 *  then "[Request interrupted by user for tool use]" (live on a private home, SDK 0.3.282, 2026-10-01) — and the
 *  checkpoint written next kept it as a failed attempt, which nobody retries, and as an open question, whose card the
 *  run then waited ten minutes on. Said in the checkpoint ask, and again to the run that goes on (`harness/legs.ts`). */
export const CUT_SHORT = 'A turn cut short here was Briefy taking a checkpoint, not anyone refusing: a call it cut off — even one reported as rejected by the user — is not a failed attempt or a question for anyone, and runs again if it is still needed.';

/** What the runner asks for when it stops a leg itself — a `/switch`, a `/pause`, a message, or a context at its
 *  ceiling. The same schema, asked for in the session that still has room to write it (§7, R15). */
export const CHECKPOINT_PROMPT = `Stop now and output kind "checkpoint" with everything done, remaining, decisions, files_touched, open_questions, failed_attempts, hypothesis, done_when — the acceptance list with a tick against each criterion you have actually proved — and found: {path, line, claim} for each thing you established at a file:line. Someone else finishes this task from what you write here. ${CUT_SHORT}`;

/** Every finding names a line — and "it does not do what was asked" is a finding too: "No finding without a line" alone
 *  left a reviewer no place to put a change that solved the wrong task, so it has one, said here for both reviews. */
export const FINDING_PLACED = 'No finding without a line: where the change does not do what the task asked, that is a finding too — report it against the changed line nearest to it.';

export const REVIEW_PROMPT =
  `You are reviewing, not fixing: change nothing. Read the diff against the base branch and the files it touches; output kind "report" whose findings list every defect as {path, line, severity: blocker|must-fix|nit, claim, check} with the evidence in the claim, and each blocker or must-fix with its check {file, content, run}. ${FINDING_PLACED} Summary is one sentence.`;

/** A checkpoint with nothing in it, and a report with nothing in it: the shapes callers fill one or two fields
 *  of (R7 — each literal had been written out by hand in the evals and the tests, so every new field on a
 *  schema meant editing all of them; `done_when` on the checkpoint was the field that proved it). */
export const emptyCheckpoint = (over: Partial<Checkpoint> = {}): Checkpoint => ({ kind: 'checkpoint', goal: '', done: [], remaining: [], decisions: [], files_touched: [], open_questions: [], failed_attempts: [], hypothesis: '', done_when: [], found: [], ...over });

/** What every adapter says when a session ended without a report or a checkpoint (R7: one spelling, read by the
 *  runner's salvage, `harness/salvage.ts`). */
export const NO_REPORT = 'worker returned no report or checkpoint';
/** …as that session's last event, with the fault its card says it in (`core/fault.ts`). */
export const NO_REPORT_ERROR: Extract<WorkerEvent, { type: 'error' }> = { type: 'error', message: NO_REPORT, fault: tryAgain('The agent stopped without a report', 'It never said what it did, so its work could not be checked.') };

export const emptyReport = (over: Partial<Report> = {}): Report => ({ kind: 'report', summary: '', changes: [], decisions: [], open_questions: [], lessons: [], confidence: 1, done_when: [], findings: [], ...over });

const PROSE_NOTE = 'Briefy read this report from the worker’s answer in prose: it gave none in the report schema.';
/** **A worker's last words in prose, as its report**: a model that answers without the schema, even when asked again,
 *  may still have done the work. The words are kept whole in notes; at the report boundary it stands only on work left
 *  to judge, and its files are read from its commits (`committed.ts`). Confidence 0, as a report written from git has: the repo's checks judge it, and a review given in
 *  prose never passes as a clean one (`harness/reviewed.ts`). Null where none of it is prose. */
export const proseReport = (said: readonly string[]): Report | null => {
  const texts = said.map((t) => t.trim()).filter((t) => t !== '');
  const prose = texts.find(isProse);
  return prose === undefined ? null : emptyReport({ summary: headlineOf(prose), notes: [...texts, PROSE_NOTE].join('\n\n'), confidence: 0 });
};

/** The two shapes, written out for a worker that has no schema enforced on it — a CLI on a terminal (M17 17.2):
 *  the first real drive wrote `changes` as sentences and the turn ended with no report. Typed, so the example
 *  cannot drift from the schema; `parseWorkerOutput` accepts both, which a test holds. */
const REPORT_EXAMPLE: Report = { kind: 'report', summary: `one headline line, under ${String(HEADLINE_CHARS)} characters, saying what changed`, changes: [{ path: 'src/a.ts', kind: 'modified', note: 'a few words' }], decisions: ['…'], open_questions: [], risks: [], notes: 'your reasoning, for the trace', commit: COMMIT_SAID, lessons: [], confidence: 0.9, done_when: [{ criterion: '…', met: false, evidence: 'why it does not apply', applies: false }], findings: [], brief: 'the brief id you were given', conflict: '', conflict_sides: [], facts_used: [], facts_wrong: [] };
const CHECKPOINT_EXAMPLE: Checkpoint = { kind: 'checkpoint', goal: '…', done: ['…'], remaining: ['…'], decisions: [], files_touched: ['src/a.ts'], open_questions: [], failed_attempts: ['what did not work'], hypothesis: 'what to try next', done_when: [{ criterion: '…', met: false, evidence: '' }], found: [{ path: 'src/a.ts', line: 42, claim: 'what you established there' }] };
export const outputShapesFor = (mode: Mode): string => `A report is exactly ${JSON.stringify(mode === 'review' ? { ...REPORT_EXAMPLE, findings: [{ path: 'src/a.ts', line: 12, severity: 'must-fix', claim: 'what is wrong, with the evidence', check: REVIEW_CHECK_EXAMPLE }] } : REPORT_EXAMPLE)}; a checkpoint is exactly ${JSON.stringify(CHECKPOINT_EXAMPLE)} — every field, these types, no others; summary is one headline line saying what changed, never a story or a commit hash, and your reasoning goes in notes; a change's kind is one of added, modified, deleted, and its line counts are read from your commits; a done_when line that does not apply to this change is applies: false and met: false with why in evidence — never a tick; ${mode === 'review' ? 'each blocker or must-fix carries check: source {file, content, run} for Briefy to execute after its one fix round, a test that fails while the defect is there; ' : ''}findings is a review's list of defects and stays empty unless you were asked to review; facts_used is the #ids of the facts in your brief your work relied on, and facts_wrong is {"id": 12, "why": "what is true instead"} for each of them you found to be wrong; each lessons entry is one line, ${LESSON_SHAPE}.`;
