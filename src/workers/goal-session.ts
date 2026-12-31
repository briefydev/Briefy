// The small session a goal of the chat or of a task is held in, on a page or a phone: the user's installed CLI on its own sign-in and the model they
// chose, with the goal's prompt and its one tool. It has no checkout, no commands and none of the user's CLI set-up.
import { err, ok, tryCatch, type Result } from '../core/result.js';
import { goalTalk, openingOf, type Closing, type GoalTool, type TalkDeps } from '../drive/talk.js';
import { workerDrive, type WorkerDrive } from '../drive/worker.js';
import type { Move } from '../drive/move.js';
import type { Store } from '../memory/store.js';
import { toldIn } from '../providers/claude-billed.js';
import { ON_THE_PLAN } from '../providers/claude-binary.js';
import { claudeChatProvider } from '../providers/claude-chat.js';
import { walledChat } from '../providers/walled-chat.js';
import { claudeAccount } from '../providers/claude-status.js';
import { costUsd, ownCodexChat } from '../providers/models.js';
import { codexGoalThread } from '../providers/codex-goal.js';
import { codexThreadProvider } from '../providers/codex-thread.js';
import { EMPTY_USAGE, type Dispatch, type Effort, type Provider, type StreamEvent } from '../providers/types.js';
import type { EventBus } from '../core/events.js';
import { splitIdentity } from './adapter.js';
import { anthropicProvider } from '../providers/anthropic.js';
import { keySession } from '../providers/key-session.js';
import { responsesKeyNow } from '../providers/auth.js';
import { goalYes, keyNow, specOf, type KeyVendor } from '../providers/keys.js';
import { OPENAI_URL, openaiProvider } from '../providers/openai.js';
import { costTally, dayAsk, yesAsk, type Day } from './key-goal.js';
import { codexBilling } from './openai-plan.js';

/** `adapter`: the worker whose CLI and sign-in the goal is on. `model`: null for the CLI's own default. `effort`: null for a
 *  model that takes none. */
type GoalOn = { readonly adapter: string; readonly model: string | null; readonly effort: Effort | null };
type Opening = Parameters<TalkDeps<Move>['open']>[0];
type Turn = { readonly turnId: string; readonly signal?: AbortSignal | undefined };
type ChatGoal = GoalOn & Turn;
/** A task's goal names no adapter: it is held on the CLI's own sign-in or not at all. */
type TaskGoal = Omit<GoalOn, 'adapter'> & { readonly task: { readonly id: string; readonly workerId: string }; readonly signal?: AbortSignal | undefined };
type Goal = ChatGoal | TaskGoal;
type Whose = Pick<ChatGoal, 'turnId'> | Pick<TaskGoal, 'task'>;
type Work<T> = (drive: WorkerDrive) => Promise<Result<T, string>>;
export type GoalSessions = {
  /** Whether goals on this worker's model are held here. On a key only on a model that was named: the CLI's own default
   *  is not known here, and another one could cost more. */
  readonly takes: (adapter: string, model: string | null) => boolean;
  /** Whether a task's goals are held here where its worker is this one: on the CLI's own sign-in alone, whatever the chat's are. */
  readonly takesTask: (adapter: string) => boolean;
  /** Where the chat runs on the Codex the user installed and they chose no other model for tasks: what holds its goals, on
   *  the chat's own model and the effort chosen, null for Codex's own. `otherwise` runs one that could not begin there. */
  readonly chats?: () => { readonly adapter: string; readonly model: string | null; readonly hold: <T>(turn: Turn, effort: Effort | null, work: Work<T>, otherwise: () => Promise<Result<T, string>>) => Promise<Result<T, string>> } | null;
  /** Gives the session back that waits, and waits for those that still end: nothing runs on once the daemon stops. */
  readonly stop: () => Promise<void>;
  /** Runs `work` with a drive that opens the session as the goal starts. The result does not wait for its program to end. */
  readonly hold: <T>(goal: Goal, work: Work<T>) => Promise<Result<T, string>>;
};

/** The sign-in of the user's own CLI. The same CLI on a key is a worker of its own, whose key a worker's proxy holds. */
const ON_THE_LOGIN = 'claude-code';
type OnKey = { readonly vendor: KeyVendor; readonly key: () => string | null; readonly open: (key: string) => Provider; /** Asked for the user's yes once: goals did not run on this key before. */ readonly asks?: true };
/** The workers on the user's own API key, whose goals go to the API itself. */
const ON_A_KEY: ReadonlyMap<string, OnKey> = new Map<string, OnKey>([
  ['claude-code-key', { vendor: 'anthropic', key: () => keyNow('anthropic'), open: anthropicProvider }],
  ['raw-openai', { vendor: 'openai', key: responsesKeyNow, open: (key) => openaiProvider(key, OPENAI_URL), asks: true }],
]);
/** Held here on the user's plan alone. */
const ON_BRIEFYS_TOKEN = 'codex';
/** The chat's own Codex, on the login of that CLI. No worker has this name. */
const ON_THE_CHATS = 'codex-chat';
/** The CLI, and which of its sign-ins, as the log names them. */
const CALLED: Readonly<Record<string, string>> = { [ON_BRIEFYS_TOKEN]: 'codex · ChatGPT sign-in', [ON_THE_CHATS]: 'codex · own login' };

const keyCalled = (adapter: string): string | undefined => { const on = ON_A_KEY.get(adapter); return on === undefined ? undefined : specOf(on.vendor).name; };

type Used = Parameters<Store['addUsage']>[0];
const UNSAID = { usage: { ...EMPTY_USAGE, cacheKnown: false }, model: '' } as const;
/** What a turn read and wrote. One that said nothing is booked as unknown, never as nothing used. */
const countsOf = (end: StreamEvent | null): Pick<Used, 'model' | 'input' | 'output' | 'cacheRead' | 'cacheWrite' | 'cacheKnown'> => {
  if (end?.type === 'done' && end.usageKnown !== false) return { ...end.usage, model: end.reading?.model ?? '' };
  const seen = end?.usageObservation ?? UNSAID;
  return { ...(seen.usage ?? UNSAID.usage), model: seen.model ?? '' };
};
/** With its dollars: none while the user's plan pays, else what the CLI says is billed. */
const usedBy = (end: StreamEvent | null): ReturnType<typeof countsOf> & Pick<Used, 'costUsd'> => ({ ...countsOf(end), costUsd: end?.billedUsd ?? 0 });

/** A task's goal is the task's own spend, on its worker's plan. */
const bookedTo = (goal: Whose, workerId: string): Pick<Used, 'taskId' | 'workerId' | 'path' | 'role'> => 'task' in goal
  ? { taskId: goal.task.id, workerId: goal.task.workerId, path: 'worker', role: 'browser' }
  : { taskId: null, workerId, path: `chat-browse:${goal.turnId}`, role: 'chat' };
/** What a turn cost where a key may have paid for a part of it, at the model's price. */
const onKey = (used: ReturnType<typeof usedBy>, asked: string | null): ReturnType<typeof usedBy> => ({ ...used, costUsd: costUsd((used.model ?? '') === '' ? asked ?? '' : used.model ?? '', used) ?? 0 });

type Deps = {
  readonly binary: () => string | null;
  /** Whether the user's plan pays for Codex now. */
  readonly codexOnPlan?: () => boolean;
  /** The chat's own row where its goals may run on it, else ''. */
  readonly chat?: () => string;
  readonly chatThread?: typeof codexGoalThread;
  readonly bus?: Pick<EventBus, 'emit'>;
  readonly cwd: string;
  /** The folder the chat was opened in, where that is another. */
  readonly chatIn?: string;
  readonly store: Pick<Store, 'addUsage'>;
  /** Whether the machine has room for a session that waits for the next goal. */
  readonly roomy: () => boolean;
  readonly open?: (o: Opening & Place) => Provider;
  /** Whose sign-in the CLI runs on now, or null where it does not say. */
  readonly account?: (binary: string) => Promise<string | null>;
  readonly spare?: Spare;
  /** The API on the user's key for this worker; null without one. */
  readonly onKey?: (adapter: string) => Provider | null;
  /** The day's spend against its limit, read afresh. */
  readonly day: () => Day;
};
type Held = { readonly tool: GoalTool<Move>; readonly gone: Closing['gone'] };
type Place = GoalOn & { /** Null where the session finds its own. */ readonly binary: string | null; readonly cwd: string };

/** Where a conversation is held, for the log: what was asked for, which is all Briefy knows. */
const onSaid = ({ adapter, model, effort }: GoalOn): string => `${CALLED[adapter] ?? keyCalled(adapter) ?? adapter} · ${model ?? 'its own default model'} · effort ${effort ?? 'not set'}`;

/** How long a session waits for the next goal before it is given back. */
const IDLE_MS = 300_000;
type Account = () => Promise<string | null>;
type Kept = { readonly key: string; /** Whose sign-in it was opened on. */ readonly by: Promise<string | null>; readonly session: Provider; readonly serve: (dispatch: Dispatch) => void; readonly idle: NodeJS.Timeout };
type Spare = {
  /** The session that waits, where it was opened for just this, still runs, and the user is on the same sign-in. */
  readonly take: (key: string, account: Account) => Promise<Pick<Kept, 'session' | 'serve'> | null>;
  readonly keep: (key: string, account: Account, open: (dispatch: Dispatch) => Provider) => void;
  readonly drop: () => Promise<void>;
};
/** One session at most that is ready for the next goal. It has seen no page and no goal. */
export const spareSession = (): Spare => {
  let kept: Kept | null = null;
  const drop = async (): Promise<void> => {
    const was = kept;
    kept = null;
    if (was === null) return;
    clearTimeout(was.idle);
    await tryCatch(() => was.session.close());
  };
  return {
    drop,
    take: async (key, account) => {
      const was = kept;
      if (was?.key !== key) { void drop(); return null; }
      clearTimeout(was.idle);
      kept = null;
      // A program reads its sign-in as it starts, so one from before the user changed theirs would bill the other account.
      const [by, now] = await Promise.all([was.by, account()]);
      if (by !== null && by === now && was.session.gone?.() !== true) return was;
      void tryCatch(() => was.session.close());
      return null;
    },
    keep: (key, account, open) => {
      void drop();
      let to: Dispatch = () => Promise.resolve(err('no goal has started'));
      const session = open((...call) => to(...call)), idle = setTimeout(() => { void drop(); }, IDLE_MS);
      idle.unref();
      kept = { key, by: account().catch(() => null), session, idle, serve: (dispatch) => { to = dispatch; } };
    },
  };
};
/** The daemon's one, for every folder it serves. */
const SPARE = spareSession();

const installed: NonNullable<Deps['open']> = ({ adapter, model, effort, binary, ...o }) => binary === null || adapter === ON_BRIEFYS_TOKEN
  ? codexThreadProvider({ ...o, model, ...(effort === null ? {} : { effort }), sealed: true, holds: true })
  : claudeChatProvider({ ...o, binary, model: model ?? 'default', effort: effort ?? 'none', ...(effort === null ? { thinks: true as const } : {}), planChat: () => true, waits: true });

const apiOf = (adapter: string): Provider | null => {
  const on = ON_A_KEY.get(adapter), key = on?.key() ?? null;
  return on === undefined || key === null ? null : on.open(key);
};
/** Holds a goal to the key it was opened on, and asks for the yes that key needs, where it needs one. */
const yesOf = ({ vendor, key, asks }: OnKey, model: string): ReturnType<typeof yesAsk> => {
  const { name, words: [word = vendor] } = specOf(vendor), opened = key(), mine = opened ?? '';
  return yesAsk({ name, word, stands: () => key() === opened, given: () => asks !== true || goalYes.given(vendor, mine), give: () => { goalYes.give(vendor, mine); } }, model);
};

export const goalSessions = (d: Deps): GoalSessions => {
  const onPlan = d.codexOnPlan ?? (() => codexBilling() === 'plan'), spare = d.spare ?? SPARE, open = (o: Opening & Place): Provider => walledChat((d.open ?? installed)(o), o.cwd), account = d.account ?? ((binary) => claudeAccount(binary, { ...process.env, ...ON_THE_PLAN }));
  /** A session that waits was opened with one tool's prompt, so it serves goals on that tool alone. */
  const keyOf = (place: Place, tool: GoalTool<Move>): string => JSON.stringify([place, tool.prompt]);
  const sessionAt = (place: Place, waited: Awaited<ReturnType<Spare['take']>>, o: Opening): Provider => {
    if (waited === null) return open({ ...o, ...place });
    waited.serve(o.dispatch);
    return waited.session;
  };
  /** The next goal's session, opened as this one ends: a user who sent one browser goal often sends another. */
  const ready = async (on: GoalOn, tool: GoalTool<Move>): Promise<void> => {
    const binary = d.binary();
    if (binary === null || !d.roomy()) return;
    const place = { ...on, binary, cwd: d.cwd };
    await tryCatch(async () => { spare.keep(keyOf(place, tool), () => account(binary), (dispatch) => open({ ...openingOf(tool), dispatch, ...place })); return Promise.resolve(); });
  };
  /** The chat hears once who bills it, here or from its own turns. A task's bill is read in its cost, as its worker's is. */
  const sayBilled = (goal: Whose, line: string | undefined): void => {
    const told = toldIn(d.chatIn ?? d.cwd);
    if (line === undefined || 'task' in goal || told.has(line)) return;
    told.add(line);
    d.bus?.emit({ type: 'turn.unmodeled', turnId: goal.turnId, kind: 'setup', text: line });
  };
  const bookOn = (goal: Whose & Pick<GoalOn, 'model'>, priced: (used: ReturnType<typeof usedBy>) => ReturnType<typeof usedBy>, workerId = 'browser-goal') => {
    const unbooked: string[] = [];
    return { unbooked, book: (end: StreamEvent | null): void => {
      const saved = d.store.addUsage({ ...bookedTo(goal, workerId), ...priced(usedBy(end)), askedModel: goal.model });
      if (!saved.ok) unbooked.push(`cannot count the goal's usage: ${saved.error.message}`);
      sayBilled(goal, end?.billedSaid);
    } };
  };
  let running = 0, stopped = false;
  const ending = new Set<Promise<void>>();
  /** What is left once a goal's result is given: its program's end, and the next goal's session where no goal of the chat has begun. `on`: null keeps none ready. */
  const after = (on: GoalOn | null, { tool, gone }: Held): void => {
    const left = gone().then(() => (on === null || running > 0 || stopped ? undefined : ready(on, tool)));
    ending.add(left);
    void left.finally(() => ending.delete(left));
  };
  /** The thread is opened, and asked what pays, before the goal's first word. Its program ends with the goal: one that
   *  waited could be on a login the user has left. */
  const onChat = (model: string | null): NonNullable<ReturnType<NonNullable<GoalSessions['chats']>>>['hold'] => async ({ turnId, signal }, effort, work, otherwise) => {
    const on: GoalOn = { adapter: ON_THE_CHATS, model, effort };
    const { unbooked, book } = bookOn({ turnId, model }, (used) => used), held: Held[] = [], refused: string[] = [];
    const result = await work({ ...workerDrive(), converse: async (tool) => {
      let to: Dispatch = () => Promise.resolve(err('no goal has started'));
      const opened = await (d.chatThread ?? codexGoalThread)({ ...openingOf(tool), dispatch: (...call) => to(...call), cwd: d.cwd, ...(effort === null ? {} : { effort }) });
      if (!opened.ok) { refused.push(opened.error); return opened; }
      const talk = goalTalk({ tool, model: model ?? 'default', signal, book, open: ({ dispatch }) => { to = dispatch; return walledChat(opened.value, d.cwd); } });
      held.push({ tool, gone: talk.gone });
      return ok({ ...talk, on: onSaid(on) });
    } });
    for (const each of held) after(null, each);
    if (refused[0] === undefined) return unbooked[0] === undefined ? result : err(unbooked[0]);
    if (signal?.aborted !== true) d.bus?.emit({ type: 'turn.unmodeled', turnId, kind: 'browser goal', text: `the goal could not start on this chat’s own Codex, so it goes to the CLI that runs tasks: ${refused[0]}` });
    return otherwise();
  };
  /** On the user's API key: no CLI and no session that waits. Each request is booked by itself. */
  const onApi = async <T>({ turnId, signal, adapter, model, effort }: ChatGoal & { readonly model: string }, on: OnKey, work: Work<T>): Promise<Result<T, string>> => {
    const tally = costTally(model), { held, may } = dayAsk(d.day), { unbooked, book } = bookOn({ turnId, model }, tally.priced, adapter), ended: Held[] = [];
    const result = await work({ ...workerDrive(), converse: (tool) => {
      const path = (d.onKey ?? apiOf)(adapter);
      if (path === null) return Promise.resolve(err(`your ${specOf(on.vendor).name} is gone or switched off, so this goal did not start`));
      const yes = yesOf(on, model);
      const talk = goalTalk({ tool, model, signal, book: () => undefined, open: ({ tools, dispatch }) => keySession({ path, tools, dispatch, held, book, ...(effort === null ? {} : { effort }) }) });
      ended.push({ tool, gone: talk.gone });
      return Promise.resolve(ok({ ...talk, on: onSaid({ adapter, model, effort }), may: async (card) => (await held() === '' ? await yes(card) : null) ?? may(card), cost: tally.said }));
    } });
    for (const each of ended) after(null, each);
    return unbooked[0] === undefined ? result : err(unbooked[0]);
  };
  return {
    chats: () => {
      const row = d.chat?.() ?? '', model = splitIdentity(splitIdentity(row).model).model || null;
      return ownCodexChat(row) ? { adapter: ON_THE_CHATS, model, hold: onChat(model) } : null;
    },
    stop: async () => { stopped = true; await Promise.all(ending); await spare.drop(); },
    takesTask: (adapter) => adapter === ON_THE_LOGIN && d.binary() !== null,
    takes: (adapter, model) => (ON_A_KEY.has(adapter) ? model !== null && (d.onKey ?? apiOf)(adapter) !== null : adapter === ON_THE_LOGIN ? d.binary() !== null : adapter === ON_BRIEFYS_TOKEN && onPlan()),
    hold: async (goal, work) => {
      const { signal, model, effort } = goal, ofTask = 'task' in goal, adapter = ofTask ? ON_THE_LOGIN : goal.adapter;
      const key = ON_A_KEY.get(adapter);
      if (!ofTask && key !== undefined && model !== null) return onApi({ ...goal, model }, key, work);
      // Codex's program stays up between goals and opens a thread for each, so no session of it waits.
      const own = adapter === ON_THE_LOGIN, waits = own && !ofTask;
      const { unbooked, book } = bookOn(goal, (used) => (own || onPlan() ? used : onKey(used, model)));
      const held: Held[] = [];
      const converse: NonNullable<WorkerDrive['converse']> = async (tool) => {
        const binary = own ? d.binary() : null;
        if (own && binary === null) return err('the CLI that drives a browser goal is not installed any more');
        // Asked again as it opens: the user may have left the plan since the goal was taken.
        if (!own && !onPlan()) return err('your plan no longer pays for Codex, so this goal did not start. Send it again to run it on your key');
        const place = { adapter, model, effort, binary, cwd: d.cwd };
        const waited = binary === null || !waits ? null : await spare.take(keyOf(place, tool), () => account(binary));
        const opened = await tryCatch(async () => Promise.resolve(goalTalk({ tool, model: model ?? 'default', signal, book, open: (o) => sessionAt(place, waited, o) })));
        if (opened.ok) held.push({ tool, gone: opened.value.gone });
        return opened.ok ? ok({ ...opened.value, on: onSaid(place) }) : err(opened.error.message);
      };
      if (waits) running += 1;
      const result = await work({ ...workerDrive(), converse }).finally(() => { if (waits) running -= 1; });
      for (const each of held) after(waits ? { adapter, model, effort } : null, each);
      return unbooked[0] === undefined ? result : err(unbooked[0]);
    },
  };
};
