// **The report as the chat reads it** (`results.ts reportOf`, the front's `act report`). A report is a schema, and a schema
// is not a thing to read: it is rendered here, where its shape is known, and the raw text stays in the store. Since
// 2026-11-29 it says what the checks said and what the task made: asked to open the film the board showed kept, the chat
// read a report with neither, searched the disk — Briefy's store is hidden from its shell — and said the film was never
// kept. What a task made is the record's (`core/made.ts`), in the record's words.
import { CHECK_MARK, checkStatus } from '../core/check-mark.js';
import type { RowReview } from '../core/board-row.js';
import type { Stamped } from '../core/events.js';
import type { Finding } from '../core/hunks.js';
import { keptOnCheck, madeLines } from '../core/made.js';
import { madeOf } from './made-of.js';
import type { Store } from '../memory/store.js';
import { confidenceOf, tickOf, type Report, type Tick } from '../workers/report.js';
import { nameSaid } from './checks.js';
import { foundLines } from './findings.js';
import { newestVerdict } from './nothing-ran.js';
import { REVIEW_UNREAD } from './reviewed.js';

/** How much of a check's own words a line keeps: its first line, cut. */
const EVIDENCE_CHARS = 120;

const section = (name: string, items: readonly string[]): readonly string[] => (items.length === 0 ? [] : ['', `${name}:`, ...items.map((i) => `  ${i}`)]);

type Row = Extract<Stamped, { type: 'task.verified' }>['checks'][number];
/** One check: its mark, its name on one line, and what it kept or its first words. */
const checkLine = (c: Row): string => {
  const kept = keptOnCheck(c), said = c.evidence.trim().split('\n')[0] ?? '';
  return `${CHECK_MARK[checkStatus(c)]} ${nameSaid(c.name)}${kept !== '' ? ` ${kept}` : said === '' ? '' : ` — ${said.slice(0, EVIDENCE_CHARS)}`}`;
};
/** Each check of the newest verdict, the project's (`checks`) — and, apart under their own name, the ones the task's own
 *  `.briefy.json` added (`own`, `verify.ts Verification`): `✓ render-short` among the project's read as one of them. */
const checkLines = (store: Pick<Store, 'events'>, id: string): { readonly project: readonly string[]; readonly own: readonly string[] } => {
  const v = newestVerdict(store, id);
  const red = (v?.checks ?? []).some((c) => !c.ok);
  // The chat's own shell has the internet: a test green there and red here was given a wrong cause.
  return { project: [...(v?.checks ?? []).map(checkLine), ...(red ? ['they ran with localhost only, no internet'] : [])], own: (v?.own ?? []).map(checkLine) };
};

/** `reviewed`: what the
 *  *review* found, which `/report` never printed — a task with four `must-fix` against it read as a clean report (T57 row
 *  2). `usage`: the task's tokens, tool calls and cache hits (S158). `time`: where the task's time went, part by part, a
 *  goal's none. `checks` and `made` are read here, off the task's own record. */
/** Briefy's own word on the pull request the work asked for, where origin is no GitHub (`lands-on.ts sayPublished`): said
 *  under the worker's headline, whatever that said of one. */
const publishedOf = (store: Pick<Store, 'events'>, id: string): readonly string[] => {
  const read = store.events(id, 1, ['task.landing']), said = read.ok ? read.value[0] : undefined;
  return said?.type === 'task.landing' && said.published !== undefined ? [said.published] : [];
};
export const reportText = (store: Pick<Store, 'events' | 'tasks'>, row: { readonly id: string; readonly label: string; readonly review?: RowReview | undefined }, r: Report, o: { readonly reviewed: readonly Finding[]; readonly usage: readonly string[]; /** Where the work came from (`memory/work-origin.ts originLine`). */ readonly filed?: readonly string[]; readonly time: readonly string[] }): string => {
  const checks = checkLines(store, row.id);
  return [
    `${row.label} · confidence ${confidenceOf(r.confidence, (n) => n.toFixed(1))}`,
    r.summary,
    ...section('pull request', publishedOf(store, row.id)),
    ...section('review', row.review?.state === 'failed' ? [REVIEW_UNREAD] : []),
    ...section('the review found', foundLines(o.reviewed)),
    ...section('checks', checks.project),
    ...section('the task’s own checks', checks.own),
    ...section('made', madeLines(madeOf(store, row.id))),
    ...section('changed', r.changes.map((c) => `${c.kind} ${c.path}${c.note === '' ? '' : ` — ${c.note}`}`)),
    ...section('decided', [...r.decisions]),
    ...section('found', foundLines(r.findings)),
    ...section('learned', [...r.lessons]),
    ...section('needs your answer', r.needs_answer ?? []),
    ...section('still open', [...r.open_questions]),
    // A line that does not apply (`tickOf` → `moot`) is neither ticked nor crossed.
    ...section('done when', r.done_when.map((d) => `${({ met: '✓', unmet: '✗', moot: '–' } satisfies Record<Tick, string>)[tickOf(d)]} ${d.criterion}${d.evidence === '' ? '' : ` — ${d.evidence}`}`)),
    // The result first, what it used last (walk 3, 2026-11-28, the owner: "same for reports we dont need to show history").
    ...section('filed', o.filed ?? []), ...section('time', o.time), ...section('usage', o.usage),
  ].join('\n');
};
