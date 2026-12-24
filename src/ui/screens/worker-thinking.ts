// A worker's thought on its pane (the owner, 2026-10-21: the reference CLIs' way, never Codex's): while it thinks, the
// status row's word; once the stretch ends, one quiet line saying how long and what about — `Thought for 6s · the
// budget mismatch`. Timed by the one thinking clock the chat's front row reads (`ui/thinking.ts`), never a second.
import type { Stamped } from '../../core/events.js';
import { clipWords } from '../paint/lay.js';
import { shortClock } from '../paint/units.js';
import { THOUGHT_SHOWN_MS, thought, type Thinking } from '../thinking.js';
import type { Seen } from './live-worker.js';

/** Each task's stretch of thought open now, with what it was last said to be about ('' while nothing has said). */
export type Thoughts = Readonly<Record<string, Thinking & { readonly subject: string }>>;

/** The verb a thought's row is kept under: a row of the timeline, never a call. */
const THOUGHT = 'thought';


/** A call the worker made — not its words (`verb ''`), its thought, or output shown plainly (`live-shown.ts`): none of
 *  those is ever answered, so read as a call it would stand as the one waited on for the rest of the task. */
export const isCall = (s: Seen): boolean => s.verb !== '' && s.verb !== THOUGHT && s.plain === undefined;

/** A call the worker is still waiting on: no answer yet, and not one it sent to the background and went on from. */
export const waitedOn = (s: Seen): boolean => isCall(s) && s.gave === undefined && s.launched === undefined;

/** The words of what a thought was about, on a line that already says how long it took. */
const ABOUT = 48;

/** Said once on a pane read back from the store, where its worker thought and nothing kept it. */
const NOT_KEPT = 'Reasoning is shown live and not kept';

/** A thought's row as the pane draws it: a quiet note, `Thought for 6s · <what about>`, or that it was not kept, under the
 *  same mark. The call itself, otherwise. */
export const spoken = (s: Seen): Seen => {
  if (s.thought === undefined) return s.verb === THOUGHT ? { ...s, verb: '', thought: 0 } : s;
  const about = clipWords(s.subject.replace(/\s+/gu, ' ').trim(), ABOUT);
  return { ...s, verb: '', subject: `Thought for ${shortClock(s.thought)}${about === '' ? '' : ` · ${about}`}` };
};

/** What a stretch that ended at `at` leaves on the timeline: its row from where it began, or none under a second. */
const lineOf = (was: Thoughts[string], at: number, subject: string): Seen | null => {
  if (was.since === null) return null;
  const ms = thought(was, { key: was.key, at, tokens: 0, ended: true }).ms - was.ms;
  return ms < THOUGHT_SHOWN_MS ? null : { at: was.since, verb: THOUGHT, subject, thought: ms, fact: { kind: 'none' }, ink: 't4' };
};

/** Where the tasks' thinking stands after an event, and the row a stretch it ended leaves on `taskId`'s timeline. */
type After = { readonly thinking: Thoughts; readonly row: Seen | null; readonly taskId: string };

const closed = (had: Thoughts, taskId: string, end: { readonly at: number; readonly subject: string }): After | null => {
  const was = had[taskId];
  if (was === undefined) return null;
  return { thinking: Object.fromEntries(Object.entries(had).filter(([k]) => k !== taskId)), row: lineOf(was, end.at, end.subject === '' ? was.subject : end.subject), taskId };
};

/** A stretch opening or carrying on, with the latest thing said of it — a new worker's says nothing of the last one's. */
const opened = (had: Thoughts, e: Extract<Stamped, { type: 'worker.thinking' }>): After => {
  const was = had[e.taskId];
  const subject = e.subject !== '' ? e.subject : was?.key === e.workerId ? was.subject : '';
  return { thinking: { ...had, [e.taskId]: { ...thought(was ?? null, { key: e.workerId, at: e.at, tokens: e.tokens, ended: false }), subject } }, row: null, taskId: e.taskId };
};

/** What `e` does to the tasks' stretches of thought. A stretch ends on its own end, on its worker doing or saying
 *  something — a call it begins to write too — or on `o.ends` — its task ending, its worker rotating — so a vendor that never says its end leaves no
 *  clock running. Null where `e` touches no stretch. */
export const thoughtAfter = (had: Thoughts, e: Stamped, o: { readonly ends: boolean }): After | null => {
  if (e.type === 'worker.thinking') return e.ended ? closed(had, e.taskId, e) : opened(had, e);
  const acts = o.ends || e.type === 'worker.tool' || e.type === 'worker.text' || e.type === 'worker.delta' || e.type === 'worker.calling';
  return acts && 'taskId' in e && typeof e.taskId === 'string' ? closed(had, e.taskId, { at: e.at, subject: '' }) : null;
};

/** The thoughts `had` held, put back among the rows a read-back rebuilt from the store (`withHistory`), which keeps
 *  none — they are live only, like the chat's — each before the first row that came after it began. Null where `had`
 *  held none, so the read-back stands as it is. */
export const rethought = (had: readonly Seen[], read: readonly Seen[]): readonly Seen[] | null => {
  const thoughts = had.filter((s) => s.thought !== undefined);
  if (thoughts.length === 0) return null;
  const out: Seen[] = [];
  let next = 0;
  for (const s of read) {
    for (let t = thoughts[next]; t !== undefined && t.at < s.at; t = thoughts[next]) {
      out.push(t);
      next += 1;
    }
    out.push(s);
  }
  return [...out, ...thoughts.slice(next)];
};

/** `rows` read back from `events`, with the note over the newest thing its worker did after a thought this client did not
 *  see: scrolling up from the end meets it first. `had`: the rows held before the read. One it saw has its row there,
 *  begun between what the worker kept before it and what it kept after. */
export const unkept = (rows: readonly Seen[], events: readonly Stamped[], had: readonly Seen[] = []): readonly Seen[] => {
  const kept = events.filter((e) => e.type === 'worker.tool' || e.type === 'worker.text');
  const seen = (from: number, to: number): boolean => had.some((s) => s.thought !== undefined && s.at >= from && s.at <= to);
  const last = kept.findLast((e, i) => e.thought === true && !seen(kept[i - 1]?.at ?? 0, e.at));
  if (last === undefined) return rows;
  const next = rows.findIndex((s) => s.at >= last.at), at = next < 0 ? rows.length : next;
  return [...rows.slice(0, at), { at: last.at, verb: THOUGHT, subject: NOT_KEPT, fact: { kind: 'none' }, ink: 't4' }, ...rows.slice(at)];
};
