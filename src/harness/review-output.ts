import { z } from 'zod';
import { parsed } from '../core/json.js'; import { placeOf } from '../core/hunks.js';
import type { Store, TaskRow } from '../memory/store.js';
import { findingSchema, placeRead, reportIn, type Finding, type Report } from '../workers/report.js'; import { missedForSites } from '../workers/report-missed.js';
import { attempt, err, ok, type Result } from '../core/result.js';
import { noAnswer, notRead, reviewRan, unreadIn } from './reviewed.js';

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

const legacyFindings = z.object({ findings: z.array(z.preprocess(placeRead, findingSchema)) });
const heldIn = (findings: readonly Finding[]): readonly string[] => findings.map((f) => `${f.severity} ${placeOf(f)} — ${f.claim}`);
/** **A list that lost an item is no verdict, and its words say what it did hold.** The list
 *  clears nothing and files nothing. `unranked`: what its items with no severity it knows said, where that is known. */
export const lostItemWhy = (whose: string, kept: readonly Finding[], unranked: readonly string[] = []): string => {
  const held = [...unranked.map((said) => `unranked ${said}`), ...heldIn(kept)];
  return `${whose} list is no verdict: a finding in it had no claim or no known severity${held.length === 0 ? '' : ` — it held: ${held.join(' · ')}`}`;
};
/** A list that lost an item (`report.ts withFindings`) is no answer in every review: the rest is never filed as the
 *  verdict, and the row says what it held. Each must-fix carries its own check (`findingSchema`). */
export const reviewFindings = (report: Report): Result<readonly Finding[], string> => {
  if (report.findingsSourceValid !== false) return ok(report.findings);
  const legacy = reviewJson([report.notes ?? '', report.summary].join('\n'), legacyFindings);
  if (legacy !== null) return ok(legacy.findings);
  if (report.findings.length === 0 && unreadIn(report) !== '') return ok([]);
  return err(report.findings.length > 0 ? lostItemWhy("the reviewer's", report.findings) : 'the reviewer left no valid findings answer');
};

/** What a full review answered: its findings, what it could not read, and the sites it says that was for; or why it is no answer. */
export const answerIn = (report: Report | null): Result<{ readonly findings: readonly Finding[]; readonly confidence: number | null; readonly unread?: string; readonly sites: readonly string[] }, string> => {
  const why = noAnswer(report);
  if (report === null || why !== null) return err(why ?? '');
  const read = reviewFindings(report), unread = unreadIn(report);
  return read.ok ? ok({ findings: read.value, confidence: report.confidence, sites: missedForSites(report), ...(unread === '' ? {} : { unread }) }) : read;
};
/** Whether the reviewer asked for a session: the report's own field, or the JSON answer an older one left in notes. */
const asksSession = (report: Report): boolean => report.session ?? reviewJson(report.notes ?? '', z.object({ session: z.literal(true) })) !== null;
/** Whether this finished review of commit `head` asked for a full one: it wanted a session, or named what it could not read. */
export const askedInFull = (row: TaskRow, head: string): boolean => { const said = row.state === 'done' && (row.inputState?.head ?? row.base ?? '') === head ? reportOf(row) : null; return said !== null && (asksSession(said) || unreadIn(said) !== ''); };

export const notesOf = (store: Store, row: TaskRow, answer: 'notes' | 'findings'): Result<string, string> => {
  const report = reportOf(row);
  if (report === null) return err('the reviewer left no JSON answer in report.notes');
  const why = answer === 'findings' ? noAnswer(report) : reviewRan(report) ? null : notRead(report);
  if (why !== null) return err(`the reviewer gave no usable answer — ${why}`);
  if (answer === 'findings') {
    const read = reviewFindings(report);
    return read.ok ? ok(JSON.stringify({ findings: read.value, session: asksSession(report), unread: unreadIn(report) })) : read;
  }
  const text = attempt(() => reviewAnswerText(store, row, report));
  if (!text.ok) return err(text.error.message);
  return text.value.trim() !== '' ? ok(text.value) : err('the reviewer left no JSON answer in report.notes');
};
/** Preserve each direct caller's permissive empty result; worker failures and invalid payloads are visible. */
export const reviewerOutput = <T>(said: ReviewAnswer, schema: z.ZodType<T>, o: { readonly strict: boolean; readonly invalid: string; readonly failedPrefix?: string }): T | null => {
  const read = said.ok ? reviewJson(said.value.text, schema) : null;
  if (read === null && o.strict) throw new Error(said.ok ? o.invalid : `${o.failedPrefix ?? ''}${said.error}`);
  return read;
};

/** New worker failures become caller-visible results; off retains the original rejected promise. */
export const reviewerResult = async <T>(work: Promise<T>, o: { readonly strict: boolean }): Promise<Result<T, string>> => {
  try { return ok(await work); }
  catch (error) {
    if (!o.strict) throw error;
    return err(error instanceof Error ? error.message : String(error));
  }
};
/** What a reviewer on the writer's model, or one that cannot be named, said: never a verdict, and never thrown away. */
export const dependentWhy = (row: TaskRow, said = reportOf(row)): string => {
  const read = said === null ? null : reviewFindings(said), held = heldIn(read?.ok === true ? read.value : said?.findings ?? []).join(' · ');
  return `the reviewer did not run on an independent model, so what it said is a note and no verdict: ${held || (said?.summary ?? 'it left no report')} (/report ${row.id})`;
};
