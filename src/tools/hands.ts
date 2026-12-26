// What a goal on either hands runs with when the front holds them (T5, T22): the sealed door for the planner,
// the cheapest rung for the validator, the dial, the store's memory of a site and the ledger's dollars, a card
// as a question with two answers, the planner's `ask` as a question the user may skip, and a choice with its
// options — and the workflows a goal done on two sites leaves (T9). One seed, so `browser` and `device` say the
// same things to the same doors.
import { randomUUID } from 'node:crypto';
import { decided } from '../browser/learn.js';
import { learnSeed, storeSeed } from '../browser/goals.js';
import { sitesFor } from '../browser/sites.js';
import { workflowsOn } from '../browser/workflows.js';
import { log } from '../core/log.js';
import { err, type Result } from '../core/result.js';
import { knownSaidHidden } from '../core/secrets.js';
import { ownAnswer } from '../harness/ask.js';
import { endsAt } from '../drive/person-wait.js';
import type { WorkerDrive } from '../drive/worker.js';
import type { DeviceGoalDeps } from '../device/goals.js';
import type { Sites } from '../drive/keep.js';
import type { GoalDeps } from '../browser/goals.js';
import { secretsKnown } from '../providers/keys.js';
import type { ToolContext } from './types.js';

const ALLOW = 'allow';
const DENY = 'deny';
const SKIP = 'skip';

/** Why a goal has no hands, said so the chat can act on it: a browse worker is a pooled worker, and a pool needs a
 *  git repo (`booted.ts absentReason`). The owner's walk, 2026-12-04: in a folder with no git the old line, "no pooled
 *  browse worker is available for this chat drive", named no cause and no way out, so the chat launched the user's
 *  browser itself from its jailed shell, where it cannot register a window, and macOS reported three crashes. */
export const noHands = (repo: string): string =>
  `${repo === '' ? 'this folder is not a git repo, so no browse worker can start here: setting git up here (git init) lets do and check run' : 'no browse worker is free on this daemon for a goal'}. read still works. Do not start a browser from the shell instead: the shell's jail cannot open a browser window, and the browser crashes`;

/** A chat's do and check run on a browse worker's lease: none free refuses, and nothing falls through to a supervisor. */
export const chatHands = <T>(ctx: ToolContext, work: (drive: WorkerDrive) => Promise<Result<T, string>>): Promise<Result<T, string>> =>
  ctx.drive === undefined ? Promise.resolve(err(noHands(ctx.repo))) : ctx.drive((drive) => work(drive), ctx.progress, ctx.callId, endsAt(ctx));

/** One stop of several: a goal and its cards end with the turn, with the worker that drives it, and with the wait. */
const stopOf = (...signals: readonly (AbortSignal | undefined)[]): { readonly signal?: AbortSignal } => {
  const given = signals.filter((s) => s !== undefined);
  return given.length === 0 ? {} : { signal: AbortSignal.any(given) };
};

/** A read plans nothing and judges nothing: a goal's plan and its check are a browse worker's (`chatHands`). */
const NO_WORKER: WorkerDrive['once'] = () => Promise.resolve(err('a goal is planned by a browse worker, and this call has none'));

/** The goal's presses, kept on its turn for the next one: a stopped call's answer reaches no model. */
const pressing = (ctx: ToolContext, goal = randomUUID()): Required<Pick<GoalDeps, 'pressed'>> => ({
  pressed: (said) => { ctx.bus.emit({ type: 'turn.acted', turnId: ctx.turnId, goal, said: knownSaidHidden(said, secretsKnown()) }); },
});

export const handsSeed = (ctx: ToolContext, worker: Partial<WorkerDrive> = {}): Omit<DeviceGoalDeps, 'sh' | 'tools' | 'eye' | 'fetchApk'> & { readonly sites: Sites | null } & Pick<GoalDeps, 'zoom' | 'looks' | 'present' | 'signal' | 'calledAt' | 'borrowedMs'> => ({
  ...storeSeed(ctx.goalStore ?? ctx.store, ctx.repo, Date.now()),
  ...learnSeed(ctx.curator),
  sites: sitesFor({ curator: ctx.curator }),
  workflows: workflowsOn({ store: ctx.goalStore ?? ctx.store, curator: ctx.curator }),
  once: worker.once ?? NO_WORKER,
  cheap: worker.once ?? NO_WORKER,
  zoom: worker.zoom ?? null,
  borrowedMs: worker.borrowedMs,
  decided,
  profile: ctx.tasks.profile,
  mode: 'browse',
  card: async (req, signal) => {
    const said = await ctx.ask(`${req.what} — ${req.blastRadius}`, [ALLOW, DENY], stopOf(worker.signal?.(), signal));
    return said === ALLOW ? 'allowed' : ownAnswer(said) ? 'refused' : 'unanswered';
  },
  // A card nobody answered — taken down with its turn, or no client left — is no answer: the goal stops, it never
  // reads the closing word as one.
  question: async (what, signal) => {
    const said = await ctx.ask(what, [SKIP], { kind: 'question', ...stopOf(worker.signal?.(), signal) });
    return said === SKIP || !ownAnswer(said) ? '' : said;
  },
  choose: (what, options) => ctx.ask(what, options, { kind: 'question' }),
  // A line somebody typed has somebody there: the own window is headed for them, whatever the dial (`backend.ts`).
  present: ctx.turnKind !== 'event',
  ...stopOf(ctx.signal, worker.signal?.()),
  ...pressing(ctx),
  calledAt: ctx.calledAt,
  log,
});
