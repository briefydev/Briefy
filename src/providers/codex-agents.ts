// The threads a Codex chat turn starts, counted with the turn and stopped with it (2026-11-16). The chat keeps the CLI's
// own loop and its sub-agent tool (`collaboration.spawn_agent`): the plan respects the chosen agent's loop, and counts
// all of one request's work in its one budget. Before this, a sub-agent's tokens were in no turn's usage, and one the
// chat left running ran on after its turn had ended.
// Measured on CLI 0.166.0 with a stand-in model server (no model), on the bridged chat (`codex-native-thread:cli`): a
// sub-agent is announced on its parent's thread as an `item/started` of type `subAgentActivity` (`kind: "started"`, its
// `agentThreadId`; the item's id is the spawn call's), and `kind: "completed"` when it ends; its own turn starts and ends
// on its own thread; its usage comes as `thread/tokenUsage/updated` on its own thread and is left out of the parent's
// total; `turn/interrupt` on its own thread stops it, archiving the parent stops it, and Esc on the parent's turn does
// not. A request the CLI was making for it when it was stopped never reports its usage.
import { isObject } from '../core/schema.js';
import { GONE, type AppServer, type Notice } from './codex-app.js';
import { unreadItem, type CodexHarness } from './codex-own.js';
import { heartbeat } from './heartbeat.js';
import { asUsage, codexTurnUsage, HEARD_NOTHING, heardOf, minus, NO_TOKENS, partialUsage, usageOf, type Breakdown } from './codex-heard.js';
import { addUsage, EMPTY_USAGE, type ModelShare, type StreamEvent, type Usage } from './types.js';

/** Put into the turn's inbox when a sub-agent's usage moves, so the turn says the new sum. */
const SPENT = 'briefy/sub-agent-spent';
/** Put into the turn's inbox while something of it runs and says nothing (`heartbeat.ts`). */
const BEAT = 'briefy/beat';

/** What the CLI has at work, by its items: a command, a change, a server's call, from its start to its end, its card's
 *  wait with it. A thought or an answer is not one: a model that stops in the middle of it is silent. */
const itemsOpen = (): { readonly observe: (n: Notice) => void; readonly any: () => boolean } => {
  const open = new Set<unknown>();
  const observe = (n: Notice): void => {
    const item = n.params['item'];
    if (!isObject(item)) return;
    if (n.method === 'item/completed') open.delete(item['id']);
    else if (n.method === 'item/started' && !WORDS.has(item['type'])) open.add(item['id']);
  };
  return { observe, any: () => open.size > 0 };
};
/** The chat's own turns, as the server says they start and end. `ended`: whether that one has and none runs, waiting up to
 *  `ms` for the word: until it comes, an interrupted turn may still run. '' is a turn that never began. */
const turnsOpen = (): { readonly observe: (n: Notice) => void; readonly ended: (id: string, ms: number) => Promise<boolean> } => {
  const open = new Set<unknown>(), over = new Set<unknown>();
  let tell = (): void => undefined;
  const isOver = (id: string): boolean => open.size === 0 && (id === '' || over.has(id));
  return {
    observe: (n) => {
      const turn = n.params['turn'];
      if (!isObject(turn)) return;
      if (n.method === 'turn/started') open.add(turn['id']);
      if (n.method === 'turn/completed') { open.delete(turn['id']); over.add(turn['id']); }
      tell();
    },
    ended: async (id, ms) => {
      if (isOver(id) || ms === 0) return isOver(id);
      const { promise, resolve } = Promise.withResolvers<undefined>(), timer = setTimeout(() => { resolve(undefined); }, ms);
      tell = () => { if (isOver(id)) resolve(undefined); };
      await promise;
      clearTimeout(timer);
      return isOver(id);
    },
  };
};
const WORDS: ReadonlySet<unknown> = new Set(['agentMessage', 'reasoning', 'userMessage']);

/** One thread a turn started: the turn it runs now, whether it was stopped mid-way, and its usage — where it is counted
 *  from, and its sum now. */
type Child = { turn: string | null; running: boolean; cut: boolean; base: Breakdown | null; total: Breakdown | null; /** What its parent's thread said it runs on; '' where that was not said. */ model: string; readonly off: () => void };
type Done = Extract<StreamEvent, { type: 'done' }>;

type Agents = {
  /** A notice on the chat's own thread: a thread it starts is watched from here on. */
  readonly observe: (n: Notice) => void;
  /** Every thread still running is interrupted; settles once none runs, or after the drain. */
  readonly stop: () => Promise<void>;
  /** Whether the chat's turn has ended, and every thread it started, waiting up to `ms` for the server's word on the turn. */
  readonly ended: (turnId: string, ms: number) => Promise<boolean>;
  /** A turn's event, its usage with what the threads it started spent. */
  readonly counted: (e: StreamEvent) => StreamEvent;
  /** Said before the turn's end, where it watched any thread: its usage with theirs, and why it is short where one was
   *  stopped before its usage came. That request's usage is then incomplete (`invocation-stream.ts`), never zero. */
  readonly ending: (measured: Done) => readonly StreamEvent[];
  /** Stops listening, and its heartbeat; what each thread came to is kept for the chat's next turn. */
  readonly close: () => void;
};

/** What a thread the chat started came to, and the model it ran on. */
type Booked = Breakdown & { readonly model?: string };
/** A turn's watcher: the process, what each thread the chat started came to by its turns before (kept on the chat's
 *  thread, so one taken up again counts from there), the drain, and the turn's inbox. */
type Watch = { readonly server: AppServer; /** The chat's own, whose agents on it are no other's. */ readonly model: string | null; readonly booked: Map<string, Booked>; readonly drainMs: number; readonly inbox: { readonly push: (n: Notice) => void }; /** The chat's own harness, whose door a sub-agent's calls pass and whose rows they are. */ readonly harness?: CodexHarness | null };

const text = (v: unknown): string => (typeof v === 'string' ? v : '');
const turnOf = (n: Notice): Readonly<Record<string, unknown>> => (isObject(n.params['turn']) ? n.params['turn'] : {});

/** A sub-agent's activity said on its parent's thread: the thread, and whether it started or ended. */
const activityOf = (n: Notice): { readonly id: string; readonly kind: string; readonly model: string } | null => {
  const item = n.params['item'];
  if (n.method !== 'item/started' || !isObject(item) || item['type'] !== 'subAgentActivity') return null;
  const id = text(item['agentThreadId']);
  return id === '' ? null : { id, kind: text(item['kind']), model: text(item['model']) };
};

/** What a notice on a sub-agent's own thread does to what is known of it. A request open when its turn is cut, or when
 *  its process goes, never reports: the notices do not say whether one was (a finished request's usage came after the
 *  tool call that followed it, 2026-11-16), so every turn cut mid-way counts as one. */
const STEPS: Readonly<Record<string, (c: Child, n: Notice) => void>> = {
  'turn/started': (c, n) => {
    const id = text(turnOf(n)['id']);
    c.turn = id === '' ? null : id;
    c.running = true;
  },
  'turn/completed': (c, n) => {
    c.turn = null;
    c.running = false;
    c.cut ||= turnOf(n)['status'] === 'interrupted';
  },
  'thread/tokenUsage/updated': (c, n) => {
    const u = usageOf(n.params['tokenUsage']);
    if (u === null) return;
    // First heard of now: it counts from before its last request, which is nothing for a thread just started.
    c.base ??= minus(u.total, u.last);
    c.total = u.total;
  },
  [GONE]: (c) => {
    c.cut ||= c.running;
    c.running = false;
    c.turn = null;
  },
};

const cutSaid = (cut: number): string => (cut === 1 ? 'a sub-agent of this chat turn was stopped before its usage was reported' : `${String(cut)} sub-agents of this chat turn were stopped before their usage was reported`);

export const watchAgents = (w: Watch): Agents => {
  const children = new Map<string, Child>();
  let stopping: Promise<void> | null = null;
  let settle = (): void => undefined;
  const interrupt = (id: string, c: Child): void => {
    if (stopping !== null && c.running && c.turn !== null) void w.server.call('turn/interrupt', { threadId: id, turnId: c.turn });
  };
  const heard = (id: string, n: Notice): void => {
    const c = children.get(id);
    if (c === undefined) return;
    w.harness?.observe(n, w.server);
    observe(n);
    STEPS[n.method]?.(c, n);
    if (n.method === 'turn/started') interrupt(id, c);
    if (n.method === 'thread/tokenUsage/updated') w.inbox.push({ method: SPENT, params: {} });
    settle();
  };
  const watch = (id: string, o: { readonly running: boolean; readonly model?: string }): void => {
    const known = children.get(id);
    if (known !== undefined) { known.running ||= o.running; return; }
    const booked = w.booked.get(id) ?? null;
    const off = w.server.listen(id, (n) => { heard(id, n); });
    const unasked = w.harness === undefined || w.harness === null ? null : w.server.asks(id, w.harness.answer);
    children.set(id, { turn: null, running: o.running, cut: false, base: booked, total: booked, model: o.model ?? booked?.model ?? '', off: () => { off(); unasked?.(); } });
  };
  const running = (): boolean => [...children.values()].some((c) => c.running);
  const turns = turnsOpen(), items = itemsOpen(), beat = heartbeat(() => items.any() || running(), () => { w.inbox.push({ method: BEAT, params: {} }); });
  const observe = (n: Notice): void => {
    beat.stirred();
    items.observe(n);
    const said = activityOf(n);
    if (said?.kind === 'started') watch(said.id, { running: true, model: said.model });
    const ended = said?.kind === 'completed' ? children.get(said.id) : undefined;
    // Ended before its own turn was heard of: nothing of it runs.
    if (ended?.turn === null) ended.running = false;
  };
  for (const id of w.booked.keys()) watch(id, { running: false });
  const each = (): readonly ModelShare[] => [...children.values()].flatMap((c) => (c.base === null || c.total === null ? [] : [{ model: c.model, usage: asUsage(minus(c.total, c.base)) }]));
  const spent = (): Usage => each().reduce((sum, c) => addUsage(sum, c.usage), EMPTY_USAGE);
  /** What each named model's threads used. One not named stays in the turn's whole, under the chat's own model. */
  const shares = (): { readonly others?: readonly ModelShare[] } => {
    const by = new Map<string, Usage>();
    for (const { model, usage } of each()) if (model !== '' && model !== w.model) by.set(model, addUsage(by.get(model) ?? EMPTY_USAGE, usage));
    return by.size === 0 ? {} : { others: [...by].map(([model, usage]) => ({ model, usage })) };
  };
  const counted = (e: StreamEvent): StreamEvent => {
    if (children.size === 0) return e;
    if (e.type === 'done') return { ...e, usage: addUsage(e.usage, spent()), ...shares() };
    const o = e.usageObservation;
    if (o === undefined) return e;
    return o.usage === null ? e : { ...e, usageObservation: { ...o, usage: addUsage(o.usage, spent()), ...shares() } };
  };
  const stop = (): Promise<void> => {
    if (stopping !== null) return stopping;
    stopping = new Promise<void>((resolve) => {
      const timer = setTimeout(resolve, w.drainMs);
      timer.unref();
      settle = () => {
        if (running()) return;
        clearTimeout(timer);
        resolve();
      };
    });
    for (const [id, c] of children) interrupt(id, c);
    settle();
    return stopping;
  };
  const ending = (measured: Done): readonly StreamEvent[] => {
    if (children.size === 0) return [];
    const cut = [...children.values()].filter((c) => c.cut || c.running).length;
    const usage = measured.usageKnown === false ? null : addUsage(measured.usage, spent());
    return [{ type: 'alive', usageObservation: { usage, completeness: usage === null ? 'unknown' : 'partial', ...(usage === null ? {} : shares()), ...(cut === 0 ? {} : { incompleteReason: cutSaid(cut) }) } }];
  };
  const close = (): void => {
    beat.stop();
    for (const [id, c] of children) {
      c.off();
      w.booked.set(id, { ...(c.total ?? NO_TOKENS), model: c.model });
    }
  };
  return {
    observe: (n) => { turns.observe(n); observe(n); },
    ended: async (turnId, ms) => await turns.ended(turnId, ms) && !running(),
    stop, counted, ending, close,
  };
};

/** The notifications of one turn, read in order until the server ends it: each usage it says carries what the threads it
 *  started spent, and its end is said once they are stopped. The thread's usage moves on with it. True where the turn
 *  was ended here on a try the server would have made again (`codex-heard.ts retryStep`). */
export async function* relayed(inbox: AsyncIterable<Notice>, t: { readonly model: string | null; before: Breakdown | null; readonly native?: boolean }, turnId: string, agents: Agents): AsyncGenerator<StreamEvent, boolean> {
  const turn = { turnId, asked: t.model, before: t.before, ...(t.native === true ? {} : { plan: 'codex' }) };
  let heard = HEARD_NOTHING;
  let cut = false;
  for await (const n of inbox) {
    if (n.method === BEAT) { yield { type: 'alive' }; continue; }
    const step = heardOf(n, heard, turn);
    heard = step.heard;
    if (n.method === SPENT) yield agents.counted(partialUsage(codexTurnUsage(heard, turn)));
    if (step.ended) {
      await agents.stop();
      yield* agents.ending(codexTurnUsage(heard, turn));
    }
    yield* step.out.map(agents.counted);
    yield* unreadItem(n);
    cut = step.ended && n.method === 'error';
    if (step.ended) break;
  }
  if (heard.usage !== null) t.before = heard.usage.total;
  return cut;
}
