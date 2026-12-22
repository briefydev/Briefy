// **The worker model**: one word per repo — `auto`, `opus`, `sonnet`, `haiku`. A word other than `auto` is your pick of a
// line, and the work runs on it. Under `auto` Briefy names no line: a worker runs on your own model, the CLI's configured
// one where Briefy has none chosen, and a review on another model than its writer's (`roles.ts independent`). The role
// table (`roles.ts`) applies a pick on your plan's login, and on an adapter that bills a key only where you chose that
// adapter for the role and named no model.
import type { Config } from '../core/config.js';
import { lineOf } from '../providers/models.js';

export const WORKER_MODELS = ['auto', 'opus', 'sonnet', 'haiku'] as const;
export type WorkerModel = (typeof WORKER_MODELS)[number];
export const DEFAULT_WORKER_MODEL: WorkerModel = 'auto';
/** A line a worker can be put on: what `auto` resolves to, and what an explicit pick names. */
export type ModelLine = Exclude<WorkerModel, 'auto'>;

/** A word the setting knows, or null: the command refuses anything else, and a file written by a newer build reads as the default. */
export const asWorkerModel = (word: string): WorkerModel | null => WORKER_MODELS.find((m) => m === word.trim().toLowerCase()) ?? null;

/** The line you picked, and why in the row's words; null under `auto`, where Briefy picks none. */
export const lineWanted = (pick: WorkerModel): { readonly line: ModelLine; readonly why: string } | null =>
  pick === 'auto' ? null : { line: pick, why: `${pick}: your worker model` };

/** The newest model of a line an adapter lists (`x-opus-5-5` is the line `x-opus`, `lineOf`), or null when it lists none. */
export const newestOfLine = (models: readonly string[], line: ModelLine): string | null => {
  const of = models.map((m) => ({ m, l: lineOf(m) })).filter(({ l }) => l.line === line || l.line.endsWith(`-${line}`));
  return of.sort((a, b) => b.l.version - a.l.version)[0]?.m ?? null;
};

/** This folder's setting, off the live config: absent, or a word this build does not know, is `auto`. */
export const workerModelOf = (config: Pick<Config, 'workerModels'>, folder: string): WorkerModel => asWorkerModel(config.workerModels[folder] ?? '') ?? DEFAULT_WORKER_MODEL;
