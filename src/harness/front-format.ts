// Command answers as markdown, because the client already draws markdown well — aligned tables, headings,
// fenced code — and a command that joins its fields with `·` throws every one of those away.
//
// `/trace` was the clearest case (R27 session: "a lot of text that is of no use"). It printed one row per raw
// event: wall-clock stamps nobody reads, `worker.tool command` eight times in a row, a streamed reply broken
// into `worker.text I` and `worker.text 'll start by`, and a checkpoint's JSON verbatim — complaint 7 through a
// third door. What a reader wants is the story: how far into the run, what happened, and what it said.
import { fields } from '../core/json.js';
import { parsed } from '../core/json.js';
import { joinSaid } from '../core/sentences.js';
import type { Stamped } from '../core/events.js';

const MS_PER_S = 1000;
const SECONDS = 60;
const K = 1000;
const M = 1_000_000;
const DETAIL_CHARS = 160;
const ELLIPSIS = '\u2026';
const TENTH = 1;
const CLOCK_DIGITS = 2;

/** `300849` is a number to decode; `301k` is a number to read. */
export const humanTokens = (n: number): string => (n >= M ? `${(n / M).toFixed(TENTH)}M` : n >= K ? `${String(Math.round(n / K))}k` : String(n));

/** Time the way a reader thinks about it while watching a run: how far in, not what the wall clock said. */
export const sinceStart = (at: number, start: number): string => {
  const s = Math.max(0, Math.round((at - start) / MS_PER_S));
  return `${String(Math.floor(s / SECONDS))}:${String(s % SECONDS).padStart(CLOCK_DIGITS, '0')}`;
};

/** One line, and one that says when it is not the whole of it. The cap is generous because the pane does the
 *  real narrowing — and it narrows at a word, with an ellipsis. A silent cut mid-word reads as a bug in the
 *  thing being reported rather than as a line that did not fit (R27 session). */
const flat = (s: string): string => {
  const one = s.replace(/\s+/gu, ' ').trim();
  return one.length <= DETAIL_CHARS ? one : `${one.slice(0, DETAIL_CHARS)}${ELLIPSIS}`;
};

/** The first field of these that carries text, in the order a reader would want them. */
const firstText = (o: Record<string, unknown>, keys: readonly string[]): string => {
  const hit = keys.map((k) => o[k]).find((v) => typeof v === 'string' && v !== '');
  return typeof hit === 'string' ? hit : '';
};

/** A worker's checkpoint arrives as JSON. The reader wants the sentence inside it, never the braces. */
const said = (text: string): string => {
  const inside = firstText(fields(parsed(text)), ['summary', 'text', 'message']);
  return flat(inside === '' ? text : inside);
};

/** The one string argument that says what a tool was pointed at: `Bash(npm test)` beats `Bash`. */
const target = (input: unknown): string => {
  const v = Object.values(fields(input)).find((x) => typeof x === 'string' && x !== '');
  return typeof v === 'string' ? flat(v) : '';
};

type Row = { readonly at: number; readonly what: string; readonly detail: string };

const NOISE: ReadonlySet<string> = new Set(['worker.usage', 'turn.delta', 'wip.changed']);

/** Every event as a row, or null where the row would carry nothing a reader wants. */
const DETAIL_KEYS = ['detail', 'summary', 'message', 'reason', 'answer', 'adapter', 'branch', 'text'];

const rowOf = (e: Stamped): Row | null => {
  const o = fields(e);
  if (NOISE.has(e.type)) return null;
  if (e.type === 'worker.text') return { at: e.at, what: 'says', detail: said(firstText(o, ['text'])) };
  if (e.type === 'worker.tool') return { at: e.at, what: `tool ${firstText(o, ['name'])}`, detail: target(o['input']) };
  if (e.type === 'permission.request') return { at: e.at, what: 'asks', detail: flat(firstText(o, ['what'])) };
  return { at: e.at, what: e.type.replace(/^(task|turn|worker|goal)\./u, ''), detail: flat(firstText(o, DETAIL_KEYS)) };
};

/** A streamed reply arrives in fragments; the fragments are one thing said. */
const glue = (rows: readonly Row[]): Row[] =>
  rows.reduce<Row[]>((out, r) => {
    const last = out.at(-1);
    if (last?.what === 'says' && r.what === 'says') return [...out.slice(0, -1), { ...last, detail: flat(joinSaid(last.detail, r.detail)) }];
    return [...out, r];
  }, []);

/** Eight identical rows are one row and a count: repetition is the noise, the repeat is the signal. */
const runs = (rows: readonly Row[]): (Row & { readonly times: number })[] =>
  rows.reduce<(Row & { readonly times: number })[]>((out, r) => {
    const last = out.at(-1);
    if (last?.what === r.what && last.detail === r.detail) return [...out.slice(0, -1), { ...last, times: last.times + 1 }];
    return [...out, { ...r, times: 1 }];
  }, []);

/** What a task did, as a table: when, what, and what it said. */
export const traceMarkdown = (id: string, events: readonly Stamped[]): string => {
  const rows = runs(glue(events.map(rowOf).filter((r): r is Row => r !== null)));
  if (rows.length === 0) return `no events for task #${id}`;
  const start = rows[0]?.at ?? 0;
  const span = sinceStart(rows.at(-1)?.at ?? start, start);
  return [
    `### task #${id} · ${String(events.length)} events over ${span}`,
    '',
    '| at | what | said |',
    '| --- | --- | --- |',
    ...rows.map((r) => `| ${sinceStart(r.at, start)} | ${r.what}${r.times > 1 ? ` ×${String(r.times)}` : ''} | ${r.detail.replace(/\|/gu, '/')} |`),
  ].join('\n');
};

