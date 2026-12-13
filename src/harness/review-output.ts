import { z } from 'zod';
import { parsed } from '../core/json.js';
import type { Store, TaskRow } from '../memory/store.js';
import { findingSchema, reportIn, type Finding, type Report } from '../workers/report.js';
import { attempt, err, ok, type Result } from '../core/result.js';
import { notRead, reviewRan } from './reviewed.js';

/** Read balanced JSON objects, including several answers or braces inside a test's quoted source. */
const objectsIn = (text: string): readonly string[] => {
  const starts: number[] = [], objects: { start: number; text: string }[] = [];
  for (const token of text.matchAll(/"(?:[^"\\]|\\.)*"|[{}]/gu)) {
    const char = token[0], at = token.index;
    if (char === '{') starts.push(at);
    if (char !== '}') continue;
    const start = starts.pop();
    if (start !== undefined) objects.push({ start, text: text.slice(start, at + 1) });
  }
  return objects.sort((a, b) => a.start - b.start).map((o) => o.text);
};

/** A wrong-shaped object before the answer must not hide a later valid one. */
export const reviewJson = <T>(text: string, schema: z.ZodType<T>): T | null => {
  for (const source of objectsIn(text)) {
    const read = schema.safeParse(parsed(source));
    if (read.success) return read.data;
  }
  return null;
};

/** Only this reviewer's text is evidence. Tool output and other tasks never supply an answer. */
const sessionText = (store: Store, row: TaskRow): string => {
  const pages: string[] = [];
  const pageSize = 200;
  let before = Number.MAX_SAFE_INTEGER;
  for (;;) {
    const read = store.events(row.id, pageSize, ['worker.text'], before);
    if (!read.ok) throw read.error;
    const events = [...read.value].sort((a, b) => a.seq - b.seq);
    pages.unshift(events.map((e) => e.type === 'worker.text' ? e.text : '').join(''));
    const first = events[0];
    if (events.length < pageSize || first === undefined) return pages.join('');
    before = first.seq;
  }
};

/** Bench 17 November: valid JSON was in summary or an earlier answer, while notes held prose. */
const reviewAnswerText = (store: Store, row: TaskRow, report: Report): string => {
  const other = [report.summary, sessionText(store, row)].flatMap(objectsIn);
  return [report.notes ?? '', ...other].filter((s) => s.trim() !== '').join('\n');
};

export type ReviewAnswer = Result<{ readonly text: string; readonly by: string }, string>;
export const reportOf = (row: TaskRow): Report | null => reportIn(row.report);

const legacyFindings = z.object({ findings: z.array(findingSchema) });
/** **A list that lost an item is no verdict, and its words say what it did hold.** The row read "left no valid findings
 *  answer" over a re-check that had placed a must-fix: untrue, and the one finding it could have shown went unseen.
 *  The list still clears nothing and files nothing. `unplaced`: what the items with no place said, where that is known. */
export const lostItemWhy = (whose: string, kept: readonly Finding[], unplaced: readonly string[] = []): string => {
  const held = [...unplaced.map((said) => `unplaced ${said}`), ...kept.map((f) => `${f.severity} ${f.path}:${String(f.line)} — ${f.claim}`)];
  return `${whose} list is no verdict: a finding in it had no path, line or known severity${held.length === 0 ? '' : ` — it held: ${held.join(' · ')}`}`;
};
/** `whole`: a bounded job's answer is its caller's whole verdict, so a list that lost an item (`report.ts withFindings`)
 *  is no answer — the caller falls back as it does for any invalid one, never files the rest as the review. Both full and
 *  short reviews turn a failed read into a refusal on the row; each must-fix carries its own check (`findingSchema`). */
export const reviewFindings = (report: Report, o: { readonly whole: boolean } = { whole: false }): Result<readonly Finding[], string> => {
  if (report.findingsSourceValid !== false || (!o.whole && report.findings.length > 0)) return ok(report.findings);
  const legacy = reviewJson([report.notes ?? '', report.summary].join('\n'), legacyFindings);
  if (legacy !== null) return ok(legacy.findings);
  return err(report.findings.length > 0 ? lostItemWhy("the reviewer's", report.findings) : 'the reviewer left no valid findings answer');
};

export const notesOf = (store: Store, row: TaskRow, answer: 'notes' | 'findings'): Result<string, string> => {
  const report = reportOf(row);
  if (report === null) return err('the reviewer left no JSON answer in report.notes');
  if (!reviewRan(report)) return err(`the reviewer did not read the change — ${notRead(report)}`);
  if (answer === 'findings') {
    const read = reviewFindings(report, { whole: true });
    return read.ok ? ok(JSON.stringify({ findings: read.value })) : read;
  }
  const text = attempt(() => reviewAnswerText(store, row, report));
  if (!text.ok) return err(text.error.message);
  return text.value.trim() !== ''
    ? ok(text.value)
    : err('the reviewer left no JSON answer in report.notes');
};
/** Preserve each direct caller's permissive empty result; worker failures and invalid payloads are visible. */
export const reviewerOutput = <T>(said: ReviewAnswer, schema: z.ZodType<T>, o: { readonly strict: boolean; readonly invalid: string; readonly failedPrefix?: string }): T | null => {
  if (!said.ok) {
    if (o.strict) throw new Error(`${o.failedPrefix ?? ''}${said.error}`);
    return null;
  }
  const read = reviewJson(said.value.text, schema);
  if (read !== null) return read;
  if (o.strict) throw new Error(o.invalid);
  return null;
};

/** New worker failures become caller-visible results; off retains the original rejected promise. */
export const reviewerResult = async <T>(work: Promise<T>, o: { readonly strict: boolean }): Promise<Result<T, string>> => {
  try { return ok(await work); }
  catch (error) {
    if (!o.strict) throw error;
    return err(error instanceof Error ? error.message : String(error));
  }
};

