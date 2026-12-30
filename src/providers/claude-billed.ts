// What a chat turn on a Claude login cost, judged as its workers' turns are: nothing on a plan, the CLI's own dollars on
// an API account and while a plan draws its extra usage.
import type { SDKMessage } from '@anthropic-ai/claude-agent-sdk';
import { log } from '../core/log.js';
import { attempt } from '../core/result.js';
import type { Marks } from '../workers/claude-stream.js';
import { billingOf, cutShort, paid, priced, usageEvent } from '../workers/claude-usage.js';
import { addUsage, EMPTY_USAGE, failedUsage, type ModelTotals, type StreamEvent, type Usage } from './types.js';

const counted = (who: string): string => `${who}: this chat’s turns are billed and count toward the day’s limit, which \`/budget day <usd>\` changes.`;
const ON_API = counted('Claude Code is signed in with an API account'), ON_EXTRA = counted('Your Claude plan is drawing its paid extra usage');

/** What the chat of a folder was told of who pays, shared with the browser goals held for it: neither repeats the other. */
const TOLD = new Map<string, Set<string>>();
/** For a chat that begins. */
export const toldAnew = (cwd: string): Set<string> => {
  const told = new Set<string>();
  TOLD.set(cwd, told);
  return told;
};
export const toldIn = (cwd: string): Set<string> => TOLD.get(cwd) ?? toldAnew(cwd);

/** What a turn that ended is billed: `usage` for one cut off before its result, `totals` with that booked, `saved` the
 *  id the CLI saves the conversation under, or '' before a message said it. */
type Billed = { readonly usd: number; readonly usage: Usage; readonly totals: ModelTotals | undefined; readonly saved: string };
export type Bill = {
  /** The turn about to be sent, with the CLI's running totals already booked. */
  readonly begins: (totals: ModelTotals | undefined) => void;
  readonly hears: (m: SDKMessage) => void;
  /** What is billed since the last turn ended, or null where nothing is or the CLI did not say who pays. */
  readonly taken: (id: string) => Billed | null;
  /** What the turn spent since the last one ended, whoever pays: its tokens on a plan too. `billed`: what `taken` gives. */
  readonly spent: (id: string) => Billed & { readonly billed: boolean };
  /** Who is billed, in the chat's words. */
  readonly said: () => string;
  /** The same as a line, once in the chat. */
  readonly line: () => readonly StreamEvent[];
};

/** `told`: what the chat was told, shared by its sessions. */
export const claudeBill = ({ resumed, told }: { readonly resumed: boolean; readonly told: Set<string> }): Bill => {
  const s: Marks = { costSoFar: 0, sessionId: '', context: null, ...(resumed ? { resumed: true } : {}) };
  let usd = 0, usage = EMPTY_USAGE;
  const said = (): string => (s.key === true ? ON_API : ON_EXTRA);
  const add = (e: { readonly type: string; readonly costUsd?: number; readonly usage?: Usage }): void => { usd += e.costUsd ?? 0; usage = addUsage(usage, e.usage ?? EMPTY_USAGE); };
  const spent = (id: string): Billed & { readonly billed: boolean } => {
    // Nothing is left to cut where the turn's result came.
    for (const e of cutShort(s, id)) if (e.type === 'usage') add(e);
    const turn = { usd, usage, totals: s.modelTotals, saved: s.sessionId }, named = s.key !== undefined || s.credits === true;
    usd = 0; usage = EMPTY_USAGE;
    return { ...turn, billed: named && turn.usd > 0 };
  };
  const heard = (m: SDKMessage): void => {
    if ('session_id' in m && typeof m.session_id === 'string') s.sessionId = m.session_id;
    // A start that names no key source says nothing of who pays.
    if (m.type !== 'system' || m.subtype !== 'init' || 'apiKeySource' in m) billingOf(m, s);
    if (m.type === 'assistant') priced(m, s);
    if (m.type === 'result') add(usageEvent(m, s));
  };
  return {
    said,
    begins: (totals) => { if (totals !== undefined) s.modelTotals = totals; },
    // A message whose counts cannot be read costs its price here, never the answer it came with.
    hears: (m) => {
      const read = attempt(() => { heard(m); });
      if (!read.ok) log(`a chat turn's cost could not be read, so it is not booked: ${read.error.message}`);
    },
    taken: (id) => { const turn = spent(id); return turn.billed ? turn : null; },
    spent,
    line: () => {
      const text = said();
      if (!paid(s) || told.has(text)) return [];
      told.add(text);
      return [{ type: 'unmodeled', kind: 'setup', text }];
    },
  };
};

/** A turn's end with what it is billed. One cut off before its result says its tokens too, and `books` hears the totals
 *  that hold them, so the next turn does not count them again. */
export const billedEnd = (bill: Bill, out: StreamEvent, cut?: { readonly id: string; readonly books: (totals: ModelTotals, saved: string) => void }): readonly StreamEvent[] => {
  if (out.type !== 'done' && out.type !== 'error') return [out];
  const billed = bill.taken(cut?.id ?? '');
  if (billed === null) return [out];
  if (cut !== undefined && billed.totals !== undefined) cut.books(billed.totals, billed.saved);
  return [...bill.line(), { ...out, billedUsd: billed.usd, billedSaid: bill.said(), ...(cut === undefined ? {} : { usageObservation: failedUsage(billed.usage) }) }];
};
