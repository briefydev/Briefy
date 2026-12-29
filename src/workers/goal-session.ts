// The small session a goal of the chat is held in, on a page or a phone: the user's installed CLI on its own sign-in and the model they
// chose, with the goal's prompt and its one tool. It has no checkout, no commands and none of the user's CLI set-up.
import { err, tryCatch, type Result } from '../core/result.js';
import { goalTalk, openingOf, type GoalTool, type TalkDeps } from '../drive/talk.js';
import { workerDrive, type WorkerDrive } from '../drive/worker.js';
import type { Move } from '../drive/move.js';
import type { Store } from '../memory/store.js';
import { claudeChatProvider } from '../providers/claude-chat.js';
import { EMPTY_USAGE, type Dispatch, type Effort, type Provider, type StreamEvent } from '../providers/types.js';

/** `model`: null for the CLI's own default. `effort`: null for a model that takes none. */
type GoalOn = { readonly model: string | null; readonly effort: Effort | null };
type Opening = Parameters<TalkDeps<Move>['open']>[0];
type Goal = GoalOn & { readonly turnId: string; readonly signal?: AbortSignal | undefined };
export type GoalSessions = {
  /** Whether goals on this worker's model are held here. */
  readonly takes: (adapter: string) => boolean;
  /** Runs `work` with a drive that opens the session as the goal starts. */
  readonly hold: <T>(goal: Goal, work: (drive: WorkerDrive) => Promise<Result<T, string>>) => Promise<Result<T, string>>;
};

/** The sign-in of the user's own CLI. The same CLI on a key is a worker of its own, whose key a worker's proxy holds. */
const ON_THE_LOGIN = 'claude-code';

type Used = Parameters<Store['addUsage']>[0];
const UNSAID = { usage: { ...EMPTY_USAGE, cacheKnown: false }, model: '' } as const;
/** What a turn used, on the user's plan. One that said nothing is booked as unknown, never as nothing used. */
const usedBy = (end: StreamEvent | null): Pick<Used, 'model' | 'costUsd' | 'input' | 'output' | 'cacheRead' | 'cacheWrite' | 'cacheKnown'> => {
  if (end?.type === 'done' && end.usageKnown !== false) return { ...end.usage, costUsd: 0, model: end.reading?.model ?? '' };
  const seen = end?.usageObservation ?? UNSAID;
  return { ...(seen.usage ?? UNSAID.usage), costUsd: 0, model: seen.model ?? '' };
};

type Deps = {
  readonly binary: () => string | null;
  readonly cwd: string;
  readonly store: Pick<Store, 'addUsage'>;
  /** Whether the machine has room for a session that waits for the next goal. */
  readonly roomy: () => boolean;
  readonly open?: (o: Opening & Place) => Provider;
  readonly spare?: Spare;
};
type Place = GoalOn & { readonly binary: string; readonly cwd: string };

/** How long a session waits for the next goal before it is given back. */
const IDLE_MS = 300_000;
type Kept = { readonly key: string; readonly session: Provider; readonly serve: (dispatch: Dispatch) => void; readonly idle: NodeJS.Timeout };
type Spare = {
  /** The session that waits, where it was opened for just this and still runs. */
  readonly take: (key: string) => Pick<Kept, 'session' | 'serve'> | null;
  readonly keep: (key: string, open: (dispatch: Dispatch) => Provider) => void;
};
/** One session at most that is ready for the next goal. It has seen no page and no goal. */
export const spareSession = (): Spare => {
  let kept: Kept | null = null;
  const drop = (): void => {
    const was = kept;
    kept = null;
    if (was === null) return;
    clearTimeout(was.idle);
    void tryCatch(() => was.session.close());
  };
  return {
    take: (key) => {
      const was = kept;
      if (was?.key !== key || was.session.gone?.() === true) { drop(); return null; }
      clearTimeout(was.idle);
      kept = null;
      return was;
    },
    keep: (key, open) => {
      drop();
      let to: Dispatch = () => Promise.resolve(err('no goal has started'));
      const session = open((...call) => to(...call)), idle = setTimeout(drop, IDLE_MS);
      idle.unref();
      kept = { key, session, idle, serve: (dispatch) => { to = dispatch; } };
    },
  };
};
/** The daemon's one, for every folder it serves. */
const SPARE = spareSession();

const installed: NonNullable<Deps['open']> = ({ model, effort, ...o }) =>
  claudeChatProvider({ ...o, model: model ?? 'default', effort: effort ?? 'none', ...(effort === null ? { thinks: true as const } : {}), planChat: () => true, waits: true });

export const goalSessions = (d: Deps): GoalSessions => {
  const spare = d.spare ?? SPARE, open = d.open ?? installed;
  /** A session that waits was opened with one tool's prompt, so it serves goals on that tool alone. */
  const keyOf = (place: Place, tool: GoalTool<Move>): string => JSON.stringify([place, tool.prompt]);
  const sessionAt = (place: Place, tool: GoalTool<Move>, o: Opening): Provider => {
    const waited = spare.take(keyOf(place, tool));
    if (waited === null) return open({ ...o, ...place });
    waited.serve(o.dispatch);
    return waited.session;
  };
  /** The next goal's session, opened as this one ends: a user who sent one browser goal often sends another. */
  const ready = async (on: GoalOn, tool: GoalTool<Move>): Promise<void> => {
    const binary = d.binary();
    if (binary === null || !d.roomy()) return;
    const place = { ...on, binary, cwd: d.cwd };
    await tryCatch(async () => { spare.keep(keyOf(place, tool), (dispatch) => open({ ...openingOf(tool), dispatch, ...place })); return Promise.resolve(); });
  };
  return {
    takes: (adapter) => adapter === ON_THE_LOGIN && d.binary() !== null,
    hold: async ({ turnId, signal, model, effort }, work) => {
      const unbooked: string[] = [];
      const book = (end: StreamEvent | null): void => {
        const saved = d.store.addUsage({ taskId: null, workerId: 'browser-goal', path: `chat-browse:${turnId}`, role: 'chat', ...usedBy(end), askedModel: model });
        if (!saved.ok) unbooked.push(`cannot count chat browse usage: ${saved.error.message}`);
      };
      const held: GoalTool<Move>[] = [];
      const converse: NonNullable<WorkerDrive['converse']> = async (tool) => {
        const binary = d.binary();
        if (binary === null) return err('the CLI that drives a browser goal is not installed any more');
        const place = { model, effort, binary, cwd: d.cwd };
        const opened = await tryCatch(async () => Promise.resolve(goalTalk({ tool, model: model ?? 'default', signal, book, open: (o) => sessionAt(place, tool, o) })));
        if (opened.ok) held.push(tool);
        return opened.ok ? opened : err(opened.error.message);
      };
      const result = await work({ ...workerDrive(), converse }), last = held.at(-1);
      if (last !== undefined) await ready({ model, effort }, last);
      return unbooked[0] === undefined ? result : err(unbooked[0]);
    },
  };
};
