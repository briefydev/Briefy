// **The worker model**: one word per repo — `auto`, `opus`, `sonnet`, `haiku`. A word other than `auto` puts the work on
// that line. Under `auto` a worker runs on your own model, the CLI's configured one where Briefy has none chosen, and a
// review, which reads and does not write, on the middle line. The role table (`roles.ts`) applies it on your plan's
// login, and on an adapter that bills a key only where you chose that adapter for the role and named no model.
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

/** What `auto` decides from: the role. */
export type Work = { readonly role: Role };

/** The line a piece of work runs on, and why in the row's words; null where it runs on your own model. An explicit
 *  pick wins over every automatic rule. */
export const lineWanted = (pick: WorkerModel, w: Work): { readonly line: ModelLine; readonly why: string } | null => {
  if (pick !== 'auto') return { line: pick, why: `${pick}: your worker model` };
  return w.role === 'reviewer' ? { line: 'sonnet', why: 'auto: a review reads, so it runs on sonnet' } : null;
};

/** The newest model of a line an adapter lists (`x-opus-5-5` is the line `x-opus`, `lineOf`), or null when it lists none. */
export const newestOfLine = (models: readonly string[], line: ModelLine): string | null => {
  const of = models.map((m) => ({ m, l: lineOf(m) })).filter(({ l }) => l.line === line || l.line.endsWith(`-${line}`));
  return of.sort((a, b) => b.l.version - a.l.version)[0]?.m ?? null;
};

/** This folder's setting, off the live config: absent, or a word this build does not know, is `auto`. */
export const workerModelOf = (config: Pick<Config, 'workerModels'>, folder: string): WorkerModel => asWorkerModel(config.workerModels[folder] ?? '') ?? DEFAULT_WORKER_MODEL;
