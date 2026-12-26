// What a codex thread says during a turn (`codex app-server`, CLI 0.160), read into Briefy's stream (task row 81).
// The server streams each message word by word and marks what kind it is: `commentary` for a preamble ("I'll check
// the board for anything marked as failing or blocked." — measured on gpt-6-sol before every tool call) and
// `final_answer` for the answer. A preamble is the status row's, never the reply's: on `codex exec` it was glued to
// the answer ("I’ll check the board’s current items.The board has one running task"). A message the server does not
// mark is an answer, as every message was before.
import { isObject } from '../core/schema.js';
import { withCause, type Cause } from '../core/fault.js';
import { spentOn } from './keys.js';
import { causedBy, codexCause, codexCut, codexUnclassed } from './cause.js';
import { codexRetry } from './retry.js';
import { failedEvent } from './stream.js';
import { EMPTY_USAGE, type Reading, type StreamEvent, type Usage } from './types.js';
import { GONE, type Notice } from './codex-app.js';
import { headingOf } from '../core/sentences.js';

/** The server's usage, per request and summed over the thread (`TokenUsageBreakdown`). */
export type Breakdown = { readonly inputTokens: number; readonly cachedInputTokens: number; readonly cacheWriteInputTokens: number; readonly outputTokens: number; /** The server sent no cached count (`Usage.cacheKnown`). */ readonly cacheKnown?: false };
type ThreadUsage = { readonly total: Breakdown; readonly last: Breakdown; readonly window: number | null };
export const NO_TOKENS: Breakdown = { inputTokens: 0, cachedInputTokens: 0, cacheWriteInputTokens: 0, outputTokens: 0 };

/** A turn given up on after Esc: the server did not end it within the drain (`codex-thread.ts`). */
export const ABANDONED = 'briefy/abandoned';

export type Heard = {
  /** Each message's part, by item id: a preamble is said on the status row, an answer in the reply. */
  readonly phases: Readonly<Record<string, 'commentary' | 'answer'>>;
  /** What each message has said so far. */
  readonly said: Readonly<Record<string, string>>;
  /** Whether the reply has words yet: a second answer in one turn opens a paragraph of its own. */
  readonly answered: boolean;
  readonly usage: ThreadUsage | null;
  /** What the server's last try failed on, until the turn moves again. */
  readonly trying?: Cause | undefined;
  /** The model the server said it moved the turn to (`model/rerouted`), the one notice that names what served it: a
   *  thread's own `model` is its setting, never what one turn ran on. */
  readonly served: string | null;
  /** The turn's own line has come back as its first message: every later one is a line steered in. */
  readonly asked: boolean;
  /** Each reasoning item open now: its summary part so far and the heading it last said (`thinkingStep`). */
  readonly thoughts?: Readonly<Record<string, { readonly part: number; readonly text: string; readonly subject: string }>>;
};
export const HEARD_NOTHING: Heard = { phases: {}, said: {}, answered: false, usage: null, served: null, asked: false };

/** What the turn is: its id, the model it was asked to run on, and the thread's usage before it — null where nobody
 *  knows (a thread taken up again after its process went), so the turn is priced by its own last request. */
export type TurnOf = { readonly turnId: string; readonly asked: string | null; readonly before: Breakdown | null; /** The CLI whose shared plan the turn runs on, where it runs on one (`plan-limits.ts planSpent`). */ readonly plan?: string };
type Step = { readonly heard: Heard; readonly out: readonly StreamEvent[]; readonly ended: boolean };

const text = (v: unknown): string => (typeof v === 'string' ? v : '');
const num = (v: unknown): number => (typeof v === 'number' ? v : 0);
const unknownCache = { cacheKnown: false } as const;
const breakdownOf = (v: unknown): Breakdown | null =>
  isObject(v) ? { inputTokens: num(v['inputTokens']), cachedInputTokens: num(v['cachedInputTokens']), cacheWriteInputTokens: num(v['cacheWriteInputTokens']), outputTokens: num(v['outputTokens']), ...(typeof v['cachedInputTokens'] === 'number' ? {} : unknownCache) } : null;
/** A thread's usage as `thread/tokenUsage/updated` says it: its sum so far and its last request. */
export const usageOf = (v: unknown): ThreadUsage | null => {
  if (!isObject(v)) return null;
  const total = breakdownOf(v['total']);
  const last = breakdownOf(v['last']);
  const window = v['modelContextWindow'];
  return total === null || last === null ? null : { total, last, window: typeof window === 'number' ? window : null };
};

/** The cached part is inside the input on this path, as `codexUsage` reads the CLI's own count. */
export const asUsage = (b: Breakdown): Usage => ({ input: b.inputTokens, output: b.outputTokens, cacheRead: b.cachedInputTokens, cacheWrite: b.cacheWriteInputTokens, ...(b.cacheKnown === false ? unknownCache : {}) });
export const minus = (a: Breakdown, b: Breakdown): Breakdown => ({
  inputTokens: a.inputTokens - b.inputTokens,
  cachedInputTokens: a.cachedInputTokens - b.cachedInputTokens,
  cacheWriteInputTokens: a.cacheWriteInputTokens - b.cacheWriteInputTokens,
  outputTokens: a.outputTokens - b.outputTokens,
  ...(a.cacheKnown === false || b.cacheKnown === false ? unknownCache : {}),
});

/** The turn's end: what it cost (the thread's sum since the turn began) and what its last request held. */
export const codexTurnUsage = (h: Heard, t: TurnOf): Extract<StreamEvent, { type: 'done' }> => {
  const u = h.usage;
  const reading: Reading | null = u === null ? null : { context: u.last.inputTokens + u.last.outputTokens, window: u.window, model: h.served, ...(t.asked === null ? {} : { asked: t.asked }) };
  const usage = u === null ? { ...EMPTY_USAGE, ...unknownCache } : asUsage(t.before === null ? u.last : minus(u.total, t.before));
  return { type: 'done', usage, ...(u === null ? { usageKnown: false as const } : {}), finish: 'unknown', providerTtftMs: null, ...(reading === null ? {} : { reading }) };
};

/** The turn's usage so far, said while it runs: partial, or unknown where the server has said none yet. */
export const partialUsage = (measured: Extract<StreamEvent, { type: 'done' }>): StreamEvent =>
  ({ type: 'alive', usageObservation: { usage: measured.usageKnown === false ? null : measured.usage, completeness: measured.usageKnown === false ? 'unknown' : 'partial' } });

const phaseOf = (item: Readonly<Record<string, unknown>>): 'commentary' | 'answer' => (item['phase'] === 'commentary' ? 'commentary' : 'answer');

/** A piece of a message: a preamble's sentence so far on the status row, an answer's words in the reply. */
const spoke = (h: Heard, id: string, piece: string): Step => {
  const before = h.said[id];
  const said = `${before ?? ''}${piece}`;
  const next = { ...h, said: { ...h.said, [id]: said } };
  if (h.phases[id] === 'commentary') return { heard: next, out: [{ type: 'doing', text: said.trim() }], ended: false };
  const opens = before === undefined && h.answered;
  return { heard: { ...next, answered: true }, out: [{ type: 'delta', text: opens ? `\n\n${piece}` : piece }], ended: false };
};

const nothing = (h: Heard): Step => ({ heard: h, out: [], ended: false });
const ending = (h: Heard, out: StreamEvent): Step => ({ heard: h, out: [out], ended: true });

/** The words of a line the person sent, as the server echoes it. */
const wordsOf = (content: unknown): string => (Array.isArray(content) ? content.map((c: unknown) => (isObject(c) ? text(c['text']) : '')).join('') : '');

/** A line of the person's in the turn: the turn's own first, then each one steered in — taken in only once the words
 *  being written are done (measured on 0.160: 168 more words, then the line, then its answer). One with no words is a
 *  picture a tool opened (`Provider.show`), which nobody said. */
const userStep = (item: Readonly<Record<string, unknown>>, h: Heard): Step => {
  if (!h.asked) return nothing({ ...h, asked: true });
  const said = wordsOf(item['content']);
  return said === '' ? nothing(h) : { heard: h, out: [{ type: 'steered', text: said, ref: text(item['clientId']) || undefined }], ended: false };
};

/** A message started or ended: its phase noted, and whatever of it was never streamed said now. A plan Codex proposes is
 *  said whole as it ends: what it streams of one may differ from the plan. */
const itemStep = (n: Notice, h: Heard): Step => {
  const item = n.params['item'];
  if (!isObject(item) || (item['type'] !== 'agentMessage' && item['type'] !== 'plan')) return nothing(h);
  const id = text(item['id']);
  const phased = h.phases[id] === undefined ? { ...h, phases: { ...h.phases, [id]: phaseOf(item) } } : h;
  if (n.method === 'item/started') return nothing(phased);
  const full = text(item['text']);
  const prior = h.said[id] ?? '';
  return full.length > prior.length && full.startsWith(prior) ? spoke(phased, id, full.slice(prior.length)) : nothing(phased);
};

/** The turn's end, as the server says it: done, stopped, or failed in its own words. One Codex does not class ended on
 *  what its last try met. */
const endStep = (n: Notice, h: Heard, t: TurnOf): Step => {
  const turn = n.params['turn'];
  if (!isObject(turn) || turn['id'] !== t.turnId) return nothing(h);
  const status = text(turn['status']);
  if (status === 'completed') return ending(h, codexTurnUsage(h, t));
  if (status === 'interrupted') return ending(h, { type: 'error', message: 'interrupted' });
  return ending(h, failedEnd(isObject(turn['error']) ? turn['error'] : {}, `the turn ${status}`, h, t));
};
const failedEnd = (error: Readonly<Record<string, unknown>>, ended: string, h: Heard, t: TurnOf): StreamEvent => {
  const why = text(error['message']), info = error['codexErrorInfo'];
  const cause = codexCause(info) ?? (codexUnclassed(info) ? h.trying : undefined);
  return (codexCut(info) ? spentEnd(t, why) : null) ?? { ...failedEvent(why === '' ? ended : why), ...causedBy(cause) };
};
/** Codex has no word for a shared plan whose usage is spent: it says a cut stream. The daemon's forwarder heard the code
 *  itself (`workers/openai-usage.ts`), so while that holds, a turn on the plan fails for it. */
const spentEnd = (t: TurnOf, message: string): StreamEvent | null => {
  const spent = spentOn(t.plan);
  return spent === null ? null : { type: 'error', message, ...spent };
};

/** A try the server makes again by itself is news; one it gives up on, the turn's own end says. A plan whose usage is
 *  spent ends the turn at once (S206): another try is refused the same way, and the thread stops making them. */
const retryStep = (n: Notice, h: Heard, t: TurnOf): Step => {
  if (n.params['willRetry'] !== true) return nothing(h);
  const error = isObject(n.params['error']) ? n.params['error'] : {};
  const said = text(error['message']);
  const details = text(error['additionalDetails']), spent = spentEnd(t, details === '' ? said : details);
  if (spent !== null) return ending(h, spent);
  const trying = codexCause(error['codexErrorInfo']), retry = codexRetry(said, details) ?? { type: 'retry' as const, attempt: null, of: null, inMs: null, reason: said };
  return { heard: { ...h, trying }, out: [{ ...retry, ...withCause(trying) }], ended: false };
};

/** An item begun: a line of the person's, a stretch of thought, or a message of the model's. */
const startedStep = (n: Notice, h: Heard): Step => {
  const item = n.params['item'];
  if (isObject(item) && item['type'] === 'reasoning') return thinkingStep(n, h);
  return isObject(item) && item['type'] === 'userMessage' ? userStep(item, h) : itemStep(n, h);
};

/** **The model thinking, said as it goes** (the owner, 2026-10-22: the chat sat 58 s with nothing moving before it filed
 *  a task — t38). The server streams a reasoning item's summary as it writes it, as it does for a worker
 *  (`native-heard.ts thinkingStep`): its start opens the stretch, each summary part's heading is said as what the model
 *  is doing now — said again only where it changes — and its end closes the stretch. */
const thinkingStep = (n: Notice, h: Heard): Step => {
  const thoughts = h.thoughts ?? {};
  if (n.method === 'item/reasoning/summaryTextDelta') return summaryStep(n, h, thoughts);
  const item = n.params['item'];
  const id = isObject(item) ? text(item['id']) : '';
  if (n.method === 'item/started') return { heard: { ...h, thoughts: { ...thoughts, [id]: { part: 0, text: '', subject: '' } } }, out: [{ type: 'thinking', tokens: 0, ended: false }], ended: false };
  if (thoughts[id] === undefined) return nothing(h);
  const rest = Object.fromEntries(Object.entries(thoughts).filter(([k]) => k !== id));
  return { heard: { ...h, thoughts: rest }, out: [{ type: 'thinking', tokens: 0, ended: true }], ended: false };
};

/** A piece of a reasoning summary: its heading said where it names a new subject. */
const summaryStep = (n: Notice, h: Heard, thoughts: NonNullable<Heard['thoughts']>): Step => {
  const id = text(n.params['itemId']);
  const was = thoughts[id] ?? { part: 0, text: '', subject: '' };
  const part = typeof n.params['summaryIndex'] === 'number' ? n.params['summaryIndex'] : was.part;
  const grown = (was.part === part ? was.text : '') + text(n.params['delta']);
  const heading = headingOf(grown, { ended: false });
  const subject = heading === '' ? was.subject : heading;
  const heard = { ...h, thoughts: { ...thoughts, [id]: { part, text: grown, subject } } };
  return { heard, out: subject === was.subject ? [] : [{ type: 'doing', text: subject }], ended: false };
};

/** An item finished: a stretch of thought closing, or a message of the model's. */
const completedStep = (n: Notice, h: Heard): Step => {
  const item = n.params['item'];
  return isObject(item) && item['type'] === 'reasoning' ? thinkingStep(n, h) : itemStep(n, h);
};

/** What each notification about the thread does to the turn; one not named here does nothing to it. */
const STEPS: Readonly<Record<string, (n: Notice, h: Heard, t: TurnOf) => Step>> = {
  'item/started': startedStep,
  'item/completed': completedStep,
  'item/reasoning/summaryTextDelta': (n, h) => thinkingStep(n, h),
  'item/agentMessage/delta': (n, h) => spoke(h, text(n.params['itemId']), text(n.params['delta'])),
  'thread/tokenUsage/updated': (n, h, t) => {
    const heard = { ...h, usage: usageOf(n.params['tokenUsage']) ?? h.usage };
    return { heard, ended: false, out: [partialUsage(codexTurnUsage(heard, t))] };
  },
  'model/rerouted': (n, h, t) => nothing(n.params['turnId'] === t.turnId ? { ...h, served: text(n.params['toModel']) || h.served } : h),
  error: retryStep,
  'turn/completed': endStep,
  [GONE]: (n, h) => ending(h, { type: 'error', message: text(n.params['reason']) }),
  [ABANDONED]: (_n, h) => ending(h, { type: 'error', message: 'interrupted' }),
};

/** One notification about the thread, read: what it changes of the turn, what it says, and whether the turn is over. */
export const heardOf = (n: Notice, h: Heard, t: TurnOf): Step => {
  const was = h.trying !== undefined && n.method.startsWith('item/') ? { ...h, trying: undefined } : h;
  return (STEPS[n.method] ?? ((_n, same) => nothing(same)))(n, was, t);
};
