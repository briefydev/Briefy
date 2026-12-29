// The small session a browser goal of the chat is held in: the user's installed CLI on its own sign-in and the model they
// chose, with the goal's prompt and its one tool. It has no checkout, no commands and none of the user's CLI set-up.
import { BROWSER_GOAL } from '../browser/words.js';
import { err, tryCatch, type Result } from '../core/result.js';
import type { Conversing } from '../drive/goal.js';
import { goalTalk, type TalkDeps } from '../drive/talk.js';
import { workerDrive, type WorkerDrive } from '../drive/worker.js';
import type { Move } from '../drive/move.js';
import type { Store } from '../memory/store.js';
import { claudeChatProvider } from '../providers/claude-chat.js';
import { EMPTY_USAGE, type Effort, type Provider, type StreamEvent } from '../providers/types.js';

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
  readonly open?: (o: Opening & GoalOn & { readonly binary: string; readonly cwd: string }) => Provider;
};

const installed: NonNullable<Deps['open']> = ({ model, effort, ...o }) =>
  claudeChatProvider({ ...o, model: model ?? 'default', effort: effort ?? 'none', ...(effort === null ? { thinks: true as const } : {}), planChat: () => true, waits: true });

export const goalSessions = (d: Deps): GoalSessions => ({
  takes: (adapter) => adapter === ON_THE_LOGIN && d.binary() !== null,
  hold: async ({ turnId, signal, model, effort }, work) => {
    const unbooked: string[] = [];
    const book = (end: StreamEvent | null): void => {
      const saved = d.store.addUsage({ taskId: null, workerId: 'browser-goal', path: `chat-browse:${turnId}`, role: 'chat', ...usedBy(end), askedModel: model });
      if (!saved.ok) unbooked.push(`cannot count chat browse usage: ${saved.error.message}`);
    };
    const converse: Conversing['converse'] = async () => {
      const binary = d.binary();
      if (binary === null) return err('the CLI that drives a browser goal is not installed any more');
      const opened = await tryCatch(async () => Promise.resolve(goalTalk({ tool: BROWSER_GOAL, model: model ?? 'default', signal, book, open: (o) => (d.open ?? installed)({ ...o, model, effort, binary, cwd: d.cwd }) })));
      return opened.ok ? opened : err(opened.error.message);
    };
    const result = await work({ ...workerDrive(), converse });
    return unbooked[0] === undefined ? result : err(unbooked[0]);
  },
});
