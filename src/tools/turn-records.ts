// B7: one turn's submissions, not another store. The existing subscribers validate and publish them at turn.done.
import type { EventBus } from '../core/events.js';
import { err, ok, type Result } from '../core/result.js';
import type { ToolContext } from './types.js';
import type { Registry } from './registry.js';
import type { Turn } from '../harness/front-session.js';
import type { TurnResult } from '../harness/turn.js';
import { AFTER_RECORDING, TURN_RECORDING } from '../harness/prefix-segments.js';
import { openLedger } from '../harness/ledger-read.js';
import { folderKey } from '../core/same-path.js';

type Bus = Pick<EventBus, 'emit'>;
type Recording = { readonly id: string; readonly signal: AbortSignal; ledger?: unknown; failure?: string };
const turns = new WeakMap<Bus, Recording>();

/** Only the front opens this seam, after choosing a transport carrying the shared registry. */
export const recordDuringTurn = (bus: Bus, id: string, signal: AbortSignal): (() => void) => {
  const turn: Recording = { id, signal };
  turns.set(bus, turn);
  return () => { if (turns.get(bus) === turn) turns.delete(bus); };
};

export const recordingTurn = (bus: Bus, id: string): Recording | null => {
  const turn = turns.get(bus);
  return turn?.id === id ? turn : null;
};

/** How many of the turn's newest pieces are read for a word of the reply: a reply's last pieces are words. */
const REPLY_ROWS = 50;
/** What a recording call is answered when it comes before any word of the reply: kept, and told to answer now. */
export const REPLY_FIRST = 'No word of your reply is on the user’s screen yet: nothing you only thought is shown to them. Write your reply to their line now, in full, and do not record again.';

/** **Whether the turn has put a word of its reply on the screen since its last piece of work** — an order of events, read
 *  off the turn's own rows as the ledger reads what was said (`harness/ledger-read.ts saidAfter`), never a guess from
 *  words. Words said before a tool that was not a recording call were progress ("I am now fixing one thing"), not the
 *  reply to what that work found: on the owner's walk (2026-12-04) two turns said such a line, worked on, called
 *  `suggest_next`, were told their answer was already on the screen, and ended with no closing word. A store that cannot
 *  be read holds nothing back. */
const replied = (ctx: ToolContext): boolean => {
  const rows = ctx.store.recent(['turn.delta', 'tool.called'], REPLY_ROWS, undefined, { turns: [ctx.turnId] });
  if (!rows.ok) return true;
  const worked = rows.value.findLastIndex((e) => e.type === 'tool.called' && e.record !== true);
  return rows.value.slice(worked + 1).some((e) => e.type === 'turn.delta' && e.text.trim() !== '');
};

/** A recording turn, and the words its call ends on: "already on the screen" only once a word of the reply is. */
export type Recorded = { readonly turn: Recording; readonly after: string };

/** The recording turn a call belongs to, or why there is none (recording is off). **A call before the reply is kept,
 *  not refused** (2026-12-03): on the hard questions (2026-11-29) the chat read the files, called record_ledger with no
 *  word of a reply shown, was answered "Your answer is already on the owner's screen, so write nothing more", and wrote
 *  only "The plan is above" — so the call was refused, and on Opus 5.5 that refusal and the second call it forced cost a
 *  round trip on 6 of 17 matrix jobs (run 7: bsort, binv, devjson, esgif, reel, devfix). The answer now tells the truth
 *  instead: nothing is on the screen yet, write the reply now. A path whose rounds are Briefy's never shows a recording
 *  call its answer (`turn.ts endsOn`); a CLI's own loop goes on to the reply. */
export const recordingFor = (ctx: ToolContext, name: string): Result<Recorded, string> => {
  const turn = recordingTurn(ctx.bus, ctx.turnId);
  if (!ctx.tasks.ownCalls() || turn === null || turn.signal.aborted || ctx.signal?.aborted === true) return err(`${name} is not enabled for this turn`);
  return ok({ turn, after: replied(ctx) ? AFTER_RECORDING : REPLY_FIRST });
};

/** Enabled + shared tools: the same mark on every transport; otherwise keep the turn untouched.
 *
 *  **The turn carries a mark and its data, never the instruction.** What to do on a recording turn is a standing
 *  instruction in the chat's prompt (`prefix-segments.ts RECORDING`). The turn opens with the one-line mark that
 *  recording is on and the open ledger items, then its state, then the line: the owner's line is the last thing the
 *  model reads. The whole instruction rode here until 2026-11-29. Put after the line, the chat did the bookkeeping
 *  instead of answering ("how do you manage artifacts ?" was answered "I've closed the two open items in the ledger",
 *  and nothing else); put in front of it, the chat on Opus 5.5 still answered a hard question with only "I have nothing
 *  to record from this turn", in 3 of 6 tries. */
export const recordedTurn = async (o: Pick<ToolContext, 'bus' | 'store' | 'cwd' | 'repo'> & { readonly registry: Registry; readonly enabled: boolean; readonly tooled: boolean }, turn: Turn, run: (t: Turn, mode: { readonly recording: boolean }) => Promise<Result<TurnResult, string>>): Promise<Result<TurnResult, string>> => {
  if (!o.enabled || !o.tooled || o.registry.get('suggest_next') === undefined || o.registry.get('record_ledger') === undefined) return run(turn, { recording: false });
  const finish = recordDuringTurn(o.bus, turn.turnId, turn.signal);
  try {
    const ledger = openLedger(o.store, folderKey(o.cwd, o.repo));
    const result = await run({ ...turn, content: `${TURN_RECORDING}${ledger === '' ? '' : `\n\n${ledger}`}\n\n${turn.content ?? turn.input}` }, { recording: true });
    const failure = recordingTurn(o.bus, turn.turnId)?.failure;
    if (failure === undefined) return result;
    o.bus.emit({ type: 'turn.error', turnId: turn.turnId, message: failure });
    return err(failure);
  } finally { finish(); }
};
