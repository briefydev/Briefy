// The day's summary, pushed by the Mac (the owner, 2026-11-23: "A phone cannot wake itself at a set time to read your
// Mac. A true summary has to be sent by the Mac"). The phone names a time of day (`push.summary`); at that time the
// daemon counts what the last day's events say — nothing a model wrote — seals it as it seals a card
// (`relay-push.ts`) and sends it to each phone that registered. A day on which nothing happened sends nothing.
import { basename } from 'node:path';
import { readConfig } from '../core/config.js';
import type { Stamped } from '../core/events.js';
import { err, ok, type Result } from '../core/result.js';
import { isObject } from '../core/schema.js';
import type { Store } from '../memory/store.js';
import { seal, sealContext } from '../core/seal.js';
import { lastDue } from './every.js';
import { changeRelay, pushTo, type Rests } from './relay-push.js';
import type { Route } from './serve.js';

const CLOCK = /^([01]\d|2[0-3]):([0-5]\d)$/u;
const MINUTES = 60;
const DAY_MS = 86_400_000;
const EVERY_MS = 60_000;
/** APNs takes a collapse id of at most 64 bytes. */
const COLLAPSE_CHARS = 64;
/** The events a summary counts. */
const SUMMARY_EVENTS: readonly string[] = ['task.merged', 'goal.merged', 'goal.landed', 'task.failed', 'question.asked', 'question.answered'];
/** How many projects a summary names: a Lock Screen shows a few lines, and the box is small (`BOX_MAX` at the gateway). */
const REPOS_SHOWN = 4;
const NAME_CHARS = 40;

type Summary = { readonly headline: string; readonly lines: readonly string[] };

const plural = (n: number, one: string, many = `${one}s`): string => `${String(n)} ${n === 1 ? one : many}`;

/** How many landed in each project, tasks and goals alike, the most first: `shop: 2 landed`. */
const byProject = (landed: readonly Stamped[]): readonly string[] => {
  const by = new Map<string, number>();
  for (const e of landed) if (e.repo !== undefined && e.repo !== '') by.set(e.repo, (by.get(e.repo) ?? 0) + 1);
  return [...by].sort((a, b) => b[1] - a[1]).slice(0, REPOS_SHOWN).map(([repo, n]) => `${basename(repo).slice(0, NAME_CHARS)}: ${String(n)} landed`);
};

/** What these events say happened: tasks landed, whole goals landed, tasks failed, and cards still unanswered; null where none did. */
export const summaryOf = (events: readonly Stamped[]): Summary | null => {
  const answered = new Set(events.flatMap((e) => (e.type === 'question.answered' ? [e.questionId] : [])));
  const landed = events.filter((e) => e.type === 'task.merged'), goals = events.filter((e) => e.type === 'goal.merged');
  const tasksOf = (type: 'task.failed' | 'goal.landed') => new Set(events.flatMap((e) => (e.type === type && (e.type !== 'goal.landed' || e.outcome === 'landed') ? [`${e.repo ?? ''}#${e.taskId}`] : []))).size;
  const waiting = new Set(events.flatMap((e) => (e.type === 'question.asked' && !answered.has(e.questionId) ? [e.questionId] : [])));
  const said = [[landed.length, `${String(landed.length)} landed`], [goals.length, `${plural(goals.length, 'goal')} landed`], [tasksOf('goal.landed'), `${String(tasksOf('goal.landed'))} landed on a goal’s branch`], [tasksOf('task.failed'), `${String(tasksOf('task.failed'))} failed`], [waiting.size, `${plural(waiting.size, 'card')} waiting on you`]] as const;
  const words = said.filter(([n]) => n > 0).map(([, word]) => word);
  return words.length === 0 ? null : { headline: `Today: ${words.join(' · ')}`, lines: byProject([...landed, ...goals]) };
};

/** A day's events for a summary, every project's: the newest of them, a busy day's with room to spare. */
const SUMMARY_READ = 5000;
export const summaryEvents = (store: Pick<Store, 'recent'>) => (from: number): readonly Stamped[] => {
  const read = store.recent(SUMMARY_EVENTS, SUMMARY_READ, undefined, { at: from });
  return read.ok ? read.value : [];
};

/** `push.summary` from a phone: the time of day it wants the summary at, or '' for none. The clock starts now, so
 *  the first one comes at that time next, never at once for a time already past today. */
export const summaryAt = async (path: string, params: unknown, now = Date.now()): Promise<Result<unknown, string>> => {
  const at = isObject(params) && typeof params['at'] === 'string' ? params['at'] : null;
  if (at === null || (at !== '' && !CLOCK.test(at))) return err('push.summary needs {at: "HH:MM", or "" for none}');
  const written = await changeRelay(path, () => ({ summaryAt: at, summarySent: now }));
  return written.ok ? ok(at === '' ? 'no daily summary' : `daily summary at ${at}`) : written;
};

/** The daemon's router, for a phone: `push.summary` is the daemon's own, every other call goes on. */
export const summaryRoute = (route: Route, path: string): Route => (method, params) => (method === 'push.summary' ? (p) => summaryAt(path, p) : route(method, params));

type Summaries = Parameters<typeof pushTo>[0] & {
  readonly id: string; readonly sealKey: string; readonly path: string;
  /** The events of `SUMMARY_EVENTS` since `from`, every project's. */
  readonly events: (from: number) => readonly Stamped[];
  readonly now?: () => number; readonly everyMs?: number;
};

/** One look: a summary is due when its time of day has come since the last one was weighed. The day is marked
 *  before anything is sent, so a send that fails is said once in the log and never tried every minute. */
export const summaryTick = async (o: Summaries, rests: Rests): Promise<void> => {
  const now = o.now?.() ?? Date.now();
  const { relay } = await readConfig(o.path);
  const clock = CLOCK.exec(relay.summaryAt);
  if (clock === null || relay.pushTickets.length === 0) return;
  const due = lastDue({ kind: 'day', at: Number(clock[1]) * MINUTES + Number(clock[2]) }, now);
  if (due <= relay.summarySent) return;
  const marked = await changeRelay(o.path, () => ({ summarySent: now }));
  if (!marked.ok) { o.log(`summary: not sent — the day could not be marked: ${marked.error}`); return; }
  const summary = summaryOf(o.events(due - DAY_MS));
  if (summary === null) return;
  // In a card's own shape (`relay-push.ts alertOf`), with no answers: the phone app that shows a pushed card today
  // shows this headline on the Lock Screen unchanged; `summary` and `lines` are there for an app that draws more.
  const box = await seal(o.sealKey, sealContext.event(o.id), { repo: '', question: `summary-${String(due)}`, headline: summary.headline, options: [], summary: true, lines: summary.lines });
  await pushTo(o, rests, { box, category: 'open', collapse: `summary-${String(due)}@${o.id}`.slice(0, COLLAPSE_CHARS) });
};

/** Looks once a minute while the relay is dialed; the stop. */
export const startSummaries = (o: Summaries): (() => void) => {
  const rests: Rests = new Map();
  const timer = setInterval(() => { void summaryTick(o, rests).catch((cause: unknown) => { o.log(`summary: not sent — ${cause instanceof Error ? cause.message : 'failed'}`); }); }, o.everyMs ?? EVERY_MS);
  timer.unref();
  return () => { clearInterval(timer); };
};
