// The small session a goal of the chat is held in, on a page or a phone: the user's installed CLI on its own sign-in and the model they
// chose, with the goal's prompt and its one tool. It has no checkout, no commands and none of the user's CLI set-up.
import { err, ok, tryCatch, type Result } from '../core/result.js';
import { goalTalk, openingOf, type Closing, type GoalTool, type TalkDeps } from '../drive/talk.js';
import { workerDrive, type WorkerDrive } from '../drive/worker.js';
import type { Move } from '../drive/move.js';
import type { Store } from '../memory/store.js';
import { ON_THE_PLAN } from '../providers/claude-binary.js';
import { claudeChatProvider } from '../providers/claude-chat.js';
import { claudeAccount } from '../providers/claude-status.js';
import { costUsd } from '../providers/models.js';
import { codexThreadProvider } from '../providers/codex-thread.js';
import { EMPTY_USAGE, type Dispatch, type Effort, type Provider, type StreamEvent } from '../providers/types.js';
import { codexBilling } from './openai-plan.js';

/** `adapter`: the worker whose CLI and sign-in the goal is on. `model`: null for the CLI's own default. `effort`: null for a
 *  model that takes none. */
type GoalOn = { readonly adapter: string; readonly model: string | null; readonly effort: Effort | null };
type Opening = Parameters<TalkDeps<Move>['open']>[0];
type Goal = GoalOn & { readonly turnId: string; readonly signal?: AbortSignal | undefined };
export type GoalSessions = {
  /** Whether goals on this worker's model are held here. */
  readonly takes: (adapter: string) => boolean;
  /** Gives the session back that waits, and waits for those that still end: nothing runs on once the daemon stops. */
  readonly stop: () => Promise<void>;
  /** Runs `work` with a drive that opens the session as the goal starts. The result does not wait for its program to end. */
  readonly hold: <T>(goal: Goal, work: (drive: WorkerDrive) => Promise<Result<T, string>>) => Promise<Result<T, string>>;
};

/** The sign-in of the user's own CLI. The same CLI on a key is a worker of its own, whose key a worker's proxy holds. */
const ON_THE_LOGIN = 'claude-code';
/** Held here on the user's plan alone. */
const ON_BRIEFYS_TOKEN = 'codex';

type Used = Parameters<Store['addUsage']>[0];
const UNSAID = { usage: { ...EMPTY_USAGE, cacheKnown: false }, model: '' } as const;
/** What a turn used, on the user's plan. One that said nothing is booked as unknown, never as nothing used. */
const usedBy = (end: StreamEvent | null): Pick<Used, 'model' | 'costUsd' | 'input' | 'output' | 'cacheRead' | 'cacheWrite' | 'cacheKnown'> => {
  if (end?.type === 'done' && end.usageKnown !== false) return { ...end.usage, costUsd: 0, model: end.reading?.model ?? '' };
  const seen = end?.usageObservation ?? UNSAID;
  return { ...(seen.usage ?? UNSAID.usage), costUsd: 0, model: seen.model ?? '' };
};

/** What a turn cost where a key may have paid for a part of it, at the model's price. */
const onKey = (used: ReturnType<typeof usedBy>, asked: string | null): ReturnType<typeof usedBy> => ({ ...used, costUsd: costUsd((used.model ?? '') === '' ? asked ?? '' : used.model ?? '', used) ?? 0 });

type Deps = {
  readonly binary: () => string | null;
  /** Whether the user's plan pays for Codex now. */
  readonly codexOnPlan?: () => boolean;
  readonly cwd: string;
  readonly store: Pick<Store, 'addUsage'>;
  /** Whether the machine has room for a session that waits for the next goal. */
  readonly roomy: () => boolean;
  readonly open?: (o: Opening & Place) => Provider;
  /** Whose sign-in the CLI runs on now, or null where it does not say. */
  readonly account?: (binary: string) => Promise<string | null>;
  readonly spare?: Spare;
};
type Held = { readonly tool: GoalTool<Move>; readonly gone: Closing['gone'] };
type Place = GoalOn & { /** Null where the session finds its own. */ readonly binary: string | null; readonly cwd: string };

/** Where a conversation is held, for the log: what was asked for, which is all Briefy knows. */
const onSaid = ({ adapter, model, effort }: GoalOn): string => `${adapter} · ${model ?? 'its own default model'} · effort ${effort ?? 'not set'}`;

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

export const goalSessions = (d: Deps): GoalSessions => {
  const onPlan = d.codexOnPlan ?? (() => codexBilling() === 'plan'), spare = d.spare ?? SPARE, open = d.open ?? installed, account = d.account ?? ((binary) => claudeAccount(binary, { ...process.env, ...ON_THE_PLAN }));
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
  let running = 0, stopped = false;
  const ending = new Set<Promise<void>>();
  /** What is left once a goal's result is given: its program's end, and the next goal's session where no goal has begun. `on`: null keeps none ready. */
  const after = (on: GoalOn | null, { tool, gone }: Held): void => {
    const left = gone().then(() => (on === null || running > 0 || stopped ? undefined : ready(on, tool)));
    ending.add(left);
    void left.finally(() => ending.delete(left));
  };
  return {
    stop: async () => { stopped = true; await Promise.all(ending); await spare.drop(); },
    takes: (adapter) => (adapter === ON_THE_LOGIN ? d.binary() !== null : adapter === ON_BRIEFYS_TOKEN && onPlan()),
    hold: async ({ turnId, signal, adapter, model, effort }, work) => {
      // Codex's program stays up between goals and opens a thread for each, so no session of it waits.
      const own = adapter === ON_THE_LOGIN;
      const unbooked: string[] = [];
      const book = (end: StreamEvent | null): void => {
        const used = usedBy(end), saved = d.store.addUsage({ taskId: null, workerId: 'browser-goal', path: `chat-browse:${turnId}`, role: 'chat', ...(own || onPlan() ? used : onKey(used, model)), askedModel: model });
        if (!saved.ok) unbooked.push(`cannot count chat browse usage: ${saved.error.message}`);
      };
      const held: Held[] = [];
      const converse: NonNullable<WorkerDrive['converse']> = async (tool) => {
        const binary = own ? d.binary() : null;
        if (own && binary === null) return err('the CLI that drives a browser goal is not installed any more');
        // Asked again as it opens: the user may have left the plan since the goal was taken.
        if (!own && !onPlan()) return err('your plan no longer pays for Codex, so this goal did not start. Send it again to run it on your key');
        const place = { adapter, model, effort, binary, cwd: d.cwd };
        const waited = binary === null ? null : await spare.take(keyOf(place, tool), () => account(binary));
        const opened = await tryCatch(async () => Promise.resolve(goalTalk({ tool, model: model ?? 'default', signal, book, open: (o) => sessionAt(place, waited, o) })));
        if (opened.ok) held.push({ tool, gone: opened.value.gone });
        return opened.ok ? ok({ ...opened.value, on: onSaid(place) }) : err(opened.error.message);
      };
      if (own) running += 1;
      const result = await work({ ...workerDrive(), converse }).finally(() => { if (own) running -= 1; });
      for (const each of held) after(own ? { adapter, model, effort } : null, each);
      return unbooked[0] === undefined ? result : err(unbooked[0]);
    },
  };
};
