// What the three command surfaces accept off the wire, and the views they become (R25: a client parses, it does
// not invent). Each is one call and one shape; a malformed answer is an empty surface with a sentence on it,
// never a crash and never a guess.
//
// The board chooses a task and supplies its metadata. Its canonical saved report is read separately by id,
// so the modal and worker panes share one body lookup and later board slimming cannot break either.
import { z } from 'zod';
import { err, ok, type Result } from '../core/result.js';
import { namedTask } from '../core/task-name.js';
import { boardResult, boardReportResult, grantsResult } from '../core/rpc.js';
import { taskUsageLines, usageShort } from '../harness/spend-usage.js';
import { lockSaid } from '../core/changes.js';
import { costResult, findingsResult } from './review-wire.js';
import { usd } from './paint/units.js';
import { KEY } from './keys.js';
import type { Ask, Opened } from './screens/opened.js';
import type { Report } from './screens/report.js';
import type { Hint } from './screens/parts.js';
import type { Client } from './client.js';
import { CHECK_EVENTS, CHECK_MARK, redMergeSaid, verificationRead, type VerifiedCheck } from './verification.js';
import { madeBy, madeLines, MADE_TYPES } from '../core/made.js';
import { stampedSchema } from '../core/events.js';
import { eachOf } from '../core/schema.js';
import { NO_BLOCKERS, verdictSaid } from './forms.js';
import { blockingIn, blockingOf, settledSaid, unfixedIn } from '../harness/severity.js';
import { carrierIn, waitsOnMerge } from './offer.js';
import { notReadLines } from '../memory/view.js';
import { shortOfIdentity } from '../providers/models.js';

/** All three need is one verb. Asking for the whole client would let this file attach or close a socket it has
 *  no business touching, and would make a test build one to prove a parser (R25). */
type Asking = Pick<Client, 'call'>;

/** The report as a worker writes it (`workers/report.ts`), as much of it as a screen draws. Everything is
 *  defaulted: a vendor that omits a list sends nothing, not an empty one, and a modal is not the place to find
 *  that out. */
const reportJson = z.object({
  summary: z.string().default(''),
  changes: z.array(z.object({ path: z.string(), kind: z.string(), note: z.string().default(''), added: z.number().nullish(), removed: z.number().nullish() })).default([]),
  needs_answer: z.array(z.string()).default([]),
  decisions: z.array(z.string()).default([]),
  lessons: z.array(z.string()).default([]),
  open_questions: z.array(z.string()).default([]),
  risks: z.array(z.string()).default([]),
  done_when: z.array(z.object({ criterion: z.string(), met: z.boolean(), evidence: z.string().default(''), applies: z.boolean().nullish(), command: z.string().nullish() })).default([]),
  findings: findingsResult.default([]),
});

const REPORT_KEYS: readonly Hint[] = [{ key: KEY.diff, label: 'its diff', strong: true }, { key: KEY.merge, label: 'merge it' }, { key: 'esc', label: 'back' }];
const MEMORY_KEYS: readonly Hint[] = [{ key: '↑↓', label: 'walk' }, { key: KEY.forget, label: 'forget · revoke' }, { key: KEY.why, label: 'why' }, { key: 'esc', label: 'back' }];

const parsed = <T>(r: { readonly ok: boolean; readonly value?: unknown }, schema: z.ZodType<T>): T | null => {
  const shaped = r.ok ? schema.safeParse(r.value) : null;
  return shaped?.success === true ? shaped.data : null;
};

/** A report as the row stored it. `JSON.parse` can throw on anything, and a row is written by a vendor's worker
 *  through a schema that has been wrong before — so it is attempted, then parsed, and a failure is an empty
 *  report with the row's own summary on it rather than a client that falls over reading its own board. */
const bodyOf = (text: string | null): z.infer<typeof reportJson> | null => {
  if (text === null) return null;
  const attempted = ((): unknown => {
    try {
      return JSON.parse(text);
    } catch {
      return null;
    }
  })();
  const shaped = reportJson.safeParse(attempted);
  return shaped.success ? shaped.data : null;
};

/** Nothing priced, so nothing said — a `$0.00` for a plan login is the lie `units.ts` refuses everywhere else. */
const NO_COST = { total: '', split: '', reviews: [], usage: [], short: '' } as const;

const EMPTY = { changes: [], doneWhen: [], decisions: [], lessons: [], needsAnswer: [], openQuestions: [], risks: [], findings: [], cost: NO_COST } as const;
const BACK: readonly Hint[] = [{ key: 'esc', label: 'back' }];


/** **What the task cost, all of it** (the 2026-09-22 drive, rows 6 and 9). The board row's own `costUsd` is the
 *  task's total already, so this door is asked for the one thing the row cannot carry — whose the money was — and
 *  the total is taken from the same answer so the two can never disagree. A daemon too old to know the door
 *  answers nothing, and the modal draws no cost line rather than a wrong one. The usage lines are said even where
 *  nothing is priced: a plan login's tokens are real though its dollars are not knowable. */
const costFor = async (client: Asking, id: string): Promise<Report['cost']> => {
  const read = parsed(await client.call('task.cost', { taskId: id }), costResult);
  if (read === null) return NO_COST;
  const usage = read.usage === undefined ? [] : taskUsageLines(read.usage);
  const short = read.usage === undefined ? '' : usageShort(read.usage);
  if (read.costUsd <= 0) return { ...NO_COST, usage, short };
  const named = read.shares.filter((s) => s.costUsd > 0);
  return {
    total: usd(read.costUsd),
    split: named.length > 1 ? named.map((s) => `${s.role} ${usd(s.costUsd)}`).join(' · ') : '',
    reviews: read.reviews.filter((r) => r.costUsd > 0).map((r) => `reviewed by #${r.taskId} ${usd(r.costUsd)}`),
    usage,
    short,
  };
};

/** Git's list of the change, as the pane, the board and the offer count it (`branch-diff.ts`, off `core/changes.ts
 *  numstatOf`): a rename is one file with its own counts, and the lock files are left out with their one line. */
const paneFiles = z.object({ files: z.array(z.object({ file: z.string(), added: z.number(), removed: z.number() })).optional(), quiet: z.array(z.object({ file: z.string() })).optional() });

/** **Changed counts the change the way the offer does** (walk 3, 2026-11-28: a TypeScript conversion's report listed
 *  twelve rows — "+ src/store.ts +73 −0 renamed from .js" beside "− src/store.js +0 −54" — under an offer of "7 files ·
 *  +82 −24"): the rows are git's, each with the worker's own word for that path where it gave one. The worker's list
 *  stands only where git cannot answer — a daemon too old, a branch gone. */
const changesFor = async (client: Asking, id: string, own: Report['changes']): Promise<{ readonly changes: Report['changes']; readonly lock: string }> => {
  const read = parsed(await client.call('task.hunks', { taskId: id }), paneFiles);
  if (read?.files === undefined || read.files.length === 0) return { changes: own, lock: '' };
  const changes = read.files.map((f) => {
    const said = own.find((k) => k.path === f.file);
    return { path: f.file, kind: said?.kind ?? 'modified', note: said?.note ?? '', added: f.added, removed: f.removed };
  });
  return { changes, lock: lockSaid(read.quiet ?? []) };
};

/** The task the ask names, or — where it names none — the last one that finished, which is what `/report` with
 *  no argument can only sensibly mean. A board with nothing finished on it answers with nothing. */
/** The row the ask names, or — where it names none — the last one that has a report, which is what `/report`
 *  with no argument can only sensibly mean. */
type Board = z.infer<typeof boardResult>;

const rowFor = (rows: Board, arg: string): Board[number] | undefined =>
  arg === '' ? [...rows].reverse().find((r) => r.reported ?? (r.report !== null && r.report !== '')) : rows.find((r) => r.id === (namedTask(rows, arg) ?? arg.replace('#', '')));

const reportText = async (client: Asking, id: string): Promise<Result<string | null, string>> => {
  const answered = await client.call('board.report', { id });
  if (!answered.ok) return answered;
  const shaped = boardReportResult.safeParse(answered.value);
  return shaped.success ? ok(shaped.data) : err('the background service answered in a shape this briefy cannot read');
};

/** What the modal says where there is no report to draw: why it could not be read, or the row's own summary. */
const noReport = (row: Board[number], text: Result<string | null, string>): string => {
  if (!text.ok) return `#${row.id}'s report could not be read: ${text.error}`;
  return row.summary === '' ? `#${row.id} is ${row.state} — nothing reported yet` : row.summary;
};

/** The view of a task with no report to draw. One that wrote none is told by the daemon, its first line the title and
 *  its branch among the rest; a daemon that cannot leaves the row's own words. */
const withoutReport = async (client: Asking, row: Board[number], text: Result<string | null, string>): Promise<Pick<Report, 'summary' | 'unreported'> & { readonly branch?: string }> => {
  const said = text.ok && (text.value ?? '') === '' ? parsed(await client.call('task.report', { taskId: row.id }), z.string()) : null;
  const [first = '', ...rest] = (said ?? '').split('\n');
  return first === '' ? { summary: noReport(row, text) } : { summary: first, unreported: rest, branch: '' };
};

/** **What the review found is not on the board row.** The row's `report` column is the *worker's own* report, so
 *  a modal built from it alone drew 13 green ticks and no findings section at all while three `must-fix` stood
 *  against the branch (2026-09-22 drive, row 2). `task.findings` is the review's list, off the daemon's one
 *  reader; the worker's own `found` list stands only where no review has spoken, which is how a task nobody
 *  reviewed still shows what its builder flagged. */
const findingsFor = async (client: Asking, id: string, own: z.infer<typeof reportJson> | null): Promise<z.infer<typeof findingsResult>> => {
  const reviewed = parsed(await client.call('task.findings', { taskId: id }), findingsResult) ?? [];
  return reviewed.length > 0 ? reviewed : (own?.findings ?? []);
};

const checksFor = async (client: Asking, id: string): Promise<{ readonly checks: readonly VerifiedCheck[]; readonly redMerge: string }> => {
  const history = await client.call('task.events', { taskId: id, types: [...CHECK_EVENTS] });
  const verification = history.ok ? verificationRead(undefined, id, history.value) : null;
  return verification?.ok === true ? { checks: verification.value.verdict?.checks ?? [], redMerge: redMergeSaid(verification.value) } : { checks: [], redMerge: '' };
};

/** A task's events as asked for by type: made once, so each read replaces the count of what it could not read. */
const taskEvents = eachOf(stampedSchema);

/** What settled a verdict's must-fix, once none of them is open or was left with nothing showing it fixed; else ''. */
const allSettled = (findings: Report['findings']): string => {
  const settled = [...blockingIn(findings), ...unfixedIn(findings)].length === 0 ? settledSaid(findings) : [];
  return settled.length === 0 ? '' : ['every must-fix settled', ...settled].join(' · ');
};

/** **What the reviewer itself said of this task** (walk 2, 2026-11-28: a clean task's `/report` said nothing of its
 *  review, while the board said `no must-fix · 1 note`): its newest `task.reviewed`, in the review row's own words
 *  (`forms.ts verdictSaid`) and by the model that read it — never the worker's claim. '' where no review has spoken.
 *  Once none of its must-fix is open the event is history: `findings`, the store's list, says what settled them. */
const reviewFor = async (client: Asking, id: string, findings: Report['findings']): Promise<string> => {
  const said = parsed(await client.call('task.events', { taskId: id, types: ['task.reviewed'] }), taskEvents) ?? [];
  const last = said.findLast((e) => e.type === 'task.reviewed' && e.taskId === id);
  if (last?.type !== 'task.reviewed') return '';
  const settled = blockingOf(last) > 0 && last.unread === undefined ? allSettled(findings) : '', verdict = settled === '' ? verdictSaid(last) : settled;
  return `${settled !== '' || verdict.startsWith(NO_BLOCKERS) ? CHECK_MARK.ok : CHECK_MARK.fail} ${verdict}${last.adapter === '' ? '' : ` — read by ${shortOfIdentity(last.adapter)}`}`;
};

/** The footer of a task's report: `m merge it` only while a merge is its next move, by the chat chip's own rule
 *  (`offer.ts waitsOnMerge`) — the report of a merged task said "m merge it" (the fifth walk, 2026-11-29). */
const reportKeys = (row: Board[number], o: { readonly red: boolean; readonly carried: boolean }): readonly Hint[] =>
  waitsOnMerge({ state: row.state, goal: row.goalId ?? '', mode: row.mode, ...(row.change === undefined ? {} : { change: row.change }), unchanged: row.unchanged, reviewing: row.reviewing === true, ...(o.carried ? { carrier: { id: '', done: false } } : {}) }) ? REPORT_KEYS.map((k) => (o.red && k.key === KEY.merge ? { ...k, label: 'merge it again' } : k)) : REPORT_KEYS.filter((k) => k.key !== KEY.merge);
/** **What the task made** (`core/made.ts`), off its own record: the report's Kept says it in the record's own lines. */
const madeFor = async (client: Asking, id: string): Promise<readonly string[]> =>
  madeLines(madeBy(parsed(await client.call('task.events', { taskId: id, types: [...MADE_TYPES] }), taskEvents) ?? [], id));

const reportOf = async (client: Asking, arg: string): Promise<Opened> => {
  const answered = await client.call('board.list');
  const rows = parsed(answered, boardResult) ?? [];
  const named = rowFor(rows, arg);
  const id = named?.id ?? arg.replace('#', '');
  if (named === undefined) return { kind: 'report', report: { id, summary: id === '' ? 'nothing has finished in this repo yet' : `no task #${id} on this board`, branch: '', worktree: '', ...EMPTY, keys: BACK } };
  const text = await reportText(client, id);
  const body = text.ok ? bodyOf(text.value) : null;
  const { checks, redMerge } = await checksFor(client, id);
  // Asked for even where the report cannot be read: a review's findings are the reviewer's, and they stand
  // whether or not the worker wrote a report a schema recognises.
  const findings = await findingsFor(client, id, body);
  const head = { id, branch: named.branch ?? '', worktree: named.worktree ?? '', checks, redMerge, made: await madeFor(client, id), review: await reviewFor(client, id, findings), cost: await costFor(client, id) };
  if (body === null) return { kind: 'report', report: { ...head, ...(await withoutReport(client, named, text)), ...EMPTY, cost: head.cost, findings, keys: BACK } };
  const changed = await changesFor(client, id, body.changes);
  return { kind: 'report', report: { ...head, summary: body.summary, ...changed, doneWhen: body.done_when, decisions: body.decisions, lessons: body.lessons, needsAnswer: body.needs_answer, openQuestions: body.open_questions, risks: body.risks, findings, keys: reportKeys(named, { red: redMerge !== '', carried: carrierIn(Object.fromEntries(rows.map((r) => [r.id, r])), id) !== undefined }) } };
};

/** What a memory row carries that the list draws: the fact, its kind, where it came from and how long it holds. */
const memoryJson = z.array(z.object({ id: z.number(), kind: z.string(), text: z.string(), source: z.string(), provenance: z.string().default(''), repo: z.string().nullable().optional(), expiresAt: z.number().nullable().default(null), owner: z.literal(true).optional() }));

const DAY_MS = 86_400_000;
const heldFor = (expiresAt: number | null, now: number): string => (expiresAt === null ? 'kept' : `expires in ${String(Math.max(0, Math.round((expiresAt - now) / DAY_MS)))}d`);

const memoryOf = async (client: Asking, arg: string, now: number): Promise<Opened> => {
  const kept = parsed(await client.call('memory.list', { kind: arg }), memoryJson) ?? [];
  const grants = parsed(await client.call('grants.list'), grantsResult) ?? [];
  return {
    kind: 'memory',
    memory: {
      kind: arg,
      kept: kept.map((m) => ({ id: m.id, kind: m.kind, text: m.text, source: `${m.source} (${m.provenance})`, note: `${heldFor(m.expiresAt, now)} · ${m.repo === undefined ? 'scope not reported' : (m.repo ?? '') || 'every repo'}` })),
      notRead: notReadLines(kept),
      grants: [...grants],
      at: 0,
      keys: MEMORY_KEYS,
    },
  };
};

/** The view an ask resolves to, or null when the answer could not be read at all. */
export const openedView = (client: Asking, ask: Ask, at: () => { readonly now: number }): Promise<Opened | null> => {
  if (ask.kind === 'report') return reportOf(client, ask.arg);
  return memoryOf(client, ask.arg, at().now);
};
