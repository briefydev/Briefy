// **The worker model** (the owner, 2026-10-16: "dont compromise with any creative best feature and code quality";
// 2026-10-18: "switch workers as per task like opus 5.5 for complex tasks and haiku for smaller", then "Sonnet 5.5 is
// also good so choose wisely as per task"). One word per repo — `auto`, `opus`, `sonnet`, `haiku` — and this table is
// the only place that says what `auto` picks (R7): what the size judge calls large, and unsized work, runs on the
// strongest line; small work on the middle one; trivial work on the smallest; reviews, which read and do not write, on
// the middle one. A fix round — filed after a check failed or a review found a
// must-fix — goes back to the strongest line whatever its size. The role table (`roles.ts`) applies it on your plan's
// login, and on an adapter that bills a key only where you chose that adapter for the role and named no model.
import type { Size } from './arbiter.js';
import type { Role } from '../core/roles.js';
import type { Config } from '../core/config.js';
import { lineOf } from '../providers/models.js';

export const WORKER_MODELS = ['auto', 'opus', 'sonnet', 'haiku'] as const;
export type WorkerModel = (typeof WORKER_MODELS)[number];
export const DEFAULT_WORKER_MODEL: WorkerModel = 'auto';
/** A line a worker can be put on: what `auto` resolves to, and what an explicit pick names. */
export type ModelLine = Exclude<WorkerModel, 'auto'>;

/** A word the setting knows, or null: the command refuses anything else, and a file written by a newer build reads as the default. */
export const asWorkerModel = (word: string): WorkerModel | null => WORKER_MODELS.find((m) => m === word.trim().toLowerCase()) ?? null;

/** What `auto` decides from: the role, the size judge's word (null where nothing was sized) and whether it is a fix round. */
export type Work = { readonly role: Role; readonly size: Size | null; readonly fix: boolean };

/** The line a piece of work runs on, and why in the row's words. An explicit pick wins over every automatic rule. */
export const lineWanted = (pick: WorkerModel, w: Work): { readonly line: ModelLine; readonly why: string } => {
  if (pick !== 'auto') return { line: pick, why: `${pick}: your worker model` };
  if (w.role === 'reviewer') return { line: 'sonnet', why: 'auto: a review reads, so it runs on sonnet' };
  if (w.fix) return { line: 'opus', why: 'auto: a fix round runs on opus' };
  if (w.size === 'trivial') return { line: 'haiku', why: 'auto: trivial work runs on haiku' };
  if (w.size === 'small') return { line: 'sonnet', why: 'auto: small work runs on sonnet' };
  if (w.size === 'large') return { line: 'opus', why: 'auto: large work runs on opus' };
  return { line: 'opus', why: 'auto: unsized work runs on opus — small work runs on sonnet, trivial on haiku' };
};

/** The newest model of a line an adapter lists (`x-opus-5-5` is the line `x-opus`, `lineOf`), or null when it lists none. */
export const newestOfLine = (models: readonly string[], line: ModelLine): string | null => {
  const of = models.map((m) => ({ m, l: lineOf(m) })).filter(({ l }) => l.line === line || l.line.endsWith(`-${line}`));
  return of.sort((a, b) => b.l.version - a.l.version)[0]?.m ?? null;
};

/** This folder's setting, off the live config: absent, or a word this build does not know, is `auto`. */
export const workerModelOf = (config: Pick<Config, 'workerModels'>, folder: string): WorkerModel => asWorkerModel(config.workerModels[folder] ?? '') ?? DEFAULT_WORKER_MODEL;
