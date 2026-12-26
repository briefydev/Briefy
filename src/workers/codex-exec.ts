// **A Codex worker's thread on the SDK**: `codex exec`, a process a turn, which never asks (its approval policy is `never`).
import { rm } from 'node:fs/promises';
import { Codex, type CodexOptions, type ModelReasoningEffort, type Thread, type ThreadOptions } from '@openai/codex-sdk';
import { tryCatch } from '../core/result.js';
import { limitGiven } from '../providers/context-size.js';
import type { SpawnOptions, WorkerEvent } from './adapter.js';
import type { CodexCommands } from './codex-commands.js';
import { workerEvents } from './codex-events.js';
import { elsewhereSaid } from './codex-elsewhere.js';
import { codexTurnUsage } from './codex-usage.js';
import { sessionEnded } from './jail-prefix.js';
import { workerOutputStrictSchema, type ReportContext } from './report.js';
import { fieldOf } from './tool-calls.js';
import { gitDirsOf } from './worktree.js';

/** A worker searches through the vendor's cached index: a live page open would reach any site past the egress policy. */
export const WORKER_WEB_SEARCH = 'cached' as const;

/** The model and level the next turn runs on: a switch's or the dial's, else the spawn's. */
export type RunsOn = { readonly model: string | undefined; readonly effort: string | null };
/** One worker's thread, whatever runs it. */
export type CodexSession = {
  /** The thread's own id, null before its first turn. */
  readonly id: () => string | null;
  readonly turn: (input: string, report: ReportContext | undefined, signal: AbortSignal) => AsyncIterable<WorkerEvent>;
  /** Every process the turn started has ended. */
  readonly settled: () => Promise<void>;
  readonly reopen: (on: RunsOn) => void;
};

/** The reasoning levels this SDK takes (0.149.1); a level it does not name is its default — the dial's `null`. */
const REASONING: readonly ModelReasoningEffort[] = ['minimal', 'low', 'medium', 'high', 'xhigh', 'max', 'ultra'];
export const reasoningOf = (effort: string | null): ModelReasoningEffort | null => REASONING.find((l) => l === effort) ?? null;

async function* send(thread: Thread, input: string, o: { readonly report: ReportContext | undefined; readonly home: string | null; readonly asWritten: CodexCommands['asWritten']; readonly elsewhere: (session: string | null) => Promise<string | null> }, signal?: AbortSignal): AsyncGenerator<WorkerEvent> {
  const metered = await codexTurnUsage({ home: o.home, session: thread.id, elsewhere: o.elsewhere });
  const started = await tryCatch(() => thread.runStreamed(input, { outputSchema: workerOutputStrictSchema, ...(signal ? { signal } : {}) }));
  if (!started.ok) {
    yield { type: 'error', message: started.error.message };
    return;
  }
  yield* workerEvents(o.asWritten(metered(started.value.events)), o.report);
}

/** `script`: what starts the CLI, in its jail, and `held` the settings it is given after its subcommand (`codex.ts jailedCodexPath`). */
export const execSession = (o: SpawnOptions, { script, env, config, held, asWritten }: { readonly script: string; readonly env: Record<string, string>; readonly config: NonNullable<CodexOptions['config']>; readonly held: string[]; readonly asWritten: CodexCommands['asWritten'] }): CodexSession => {
  const codex = new Codex({ codexPathOverride: script, env, config: { ...config, ...limitGiven() }, configOverrides: held });
  const options = {
    workingDirectory: o.cwd,
    ...(o.model === undefined ? {} : { model: o.model }),
    // A reviewer must not be able to edit what it reviews, whatever it decides to try.
    // Inside Briefy's restrictive jail the inner sandbox prevented every review command from running.
    // The pool guards the review checkout and pinned git roots in that outer jail, leaving private
    // state and scratch writable. Without a real outer jail the vendor must still enforce read-only review.
    sandboxMode: o.jail.backend !== 'off' ? 'danger-full-access' : o.mode === 'review' ? 'read-only' : 'workspace-write',
    approvalPolicy: 'never',
    webSearchMode: WORKER_WEB_SEARCH,
    // A linked worktree keeps its refs and objects under the main repo's .git: commits need it writable.
    additionalDirectories: gitDirsOf(o.cwd),
  } as const;
  const threadFor = (id: string | undefined, at: ThreadOptions): Thread => id === undefined ? codex.startThread(at) : codex.resumeThread(id, at);
  let thread = threadFor(o.resume, options);
  // A session taken up from another worker names the provider it began on there, which says nothing of this one.
  const elsewhere = (session: string | null): Promise<string | null> => (o.resume === undefined ? elsewhereSaid({ home: o.vendorHome, session, startedOn: fieldOf(config, 'model_provider') }) : Promise.resolve(null));
  return {
    id: () => thread.id,
    turn: async function* turn(input, report, signal) {
      await rm(`${script}.exit`, { force: true });
      yield* send(thread, input, { report, home: o.vendorHome, asWritten, elsewhere }, signal);
    },
    settled: () => sessionEnded(script),
    // The thread again on its own id, the way this vendor takes a new level or model; one with no id yet starts on it.
    reopen: ({ model, effort }) => {
      const level = reasoningOf(effort);
      thread = threadFor(thread.id ?? undefined, { ...options, ...(model === undefined ? {} : { model }), ...(level === null ? {} : { modelReasoningEffort: level }) });
    },
  };
};
