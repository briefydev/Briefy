import type { ModelTotals, Usage } from '../providers/types.js';

/** Inclusive usage for consumed source user messages, independent of the current worker connection. */
export type WorkerUsageSettlement = {
  readonly key: string;
  /** Consumption order, including key; omitted for a single source message. */
  readonly keys?: readonly string[];
  readonly final: boolean;
  readonly usage: Usage;
  readonly costUsd: number;
  readonly baseline?: { readonly models: ModelTotals; readonly costUsd: number };
  readonly totals?: { readonly models: ModelTotals; readonly costUsd: number };
  readonly requests?: readonly string[];
  /** Session-bound request receipts committed with their inclusive booking. */
  readonly requestKeys?: readonly string[];
};

/** Read committed result receipts or completed source turns before changing live accounting. */
export type WorkerUsageLookup = (sourceKey: string, turnKeys: readonly string[]) => import('./result.js').Result<boolean, Error>;
