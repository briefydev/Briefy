import { z } from 'zod';
import { EMPTY_USAGE, modelUsageDelta, vendorUsage, type Usage } from '../providers/types.js';
import type { WorkerUsageSettlement } from '../core/worker-usage.js';
import type { Db } from './db.js';

export const WORKER_USAGE_V64: readonly string[] = [
  'CREATE TABLE worker_usage_turns (source_turn TEXT PRIMARY KEY, final INTEGER NOT NULL, input REAL NOT NULL, output REAL NOT NULL, cache_read REAL NOT NULL, cache_write REAL NOT NULL, cache_known INTEGER NOT NULL, cost_usd REAL NOT NULL, request_ids TEXT NOT NULL, baseline TEXT)',
];

const snapshot = z.object({ models: z.record(z.string(), z.object({ inputTokens: z.number(), outputTokens: z.number(), cacheReadInputTokens: z.number(), cacheCreationInputTokens: z.number() })), costUsd: z.number() });
type Saved = NonNullable<ReturnType<ReturnType<Db['prepare']>['get']>>;
type PricedUsage = Usage & { readonly costUsd: number };

const inclusive = (turn: WorkerUsageSettlement, baseline: Saved[string] | undefined): PricedUsage => {
  if (typeof baseline !== 'string' || turn.totals === undefined) return { ...turn.usage, costUsd: turn.costUsd };
  const before = snapshot.parse(JSON.parse(baseline));
  const cumulative = vendorUsage(modelUsageDelta(turn.totals.models, before.models)).usage;
  return {
    ...turn.usage, input: Math.max(turn.usage.input, cumulative.input), output: Math.max(turn.usage.output, cumulative.output),
    cacheRead: Math.max(turn.usage.cacheRead, cumulative.cacheRead), cacheWrite: Math.max(turn.usage.cacheWrite, cumulative.cacheWrite),
    costUsd: Math.max(turn.costUsd, turn.totals.costUsd - before.costUsd),
  };
};
const remaining = (usage: PricedUsage, prior: Saved | undefined): PricedUsage => {
  const difference = (now: number, key: string): number => Math.max(0, now - Number(prior?.[key] ?? 0));
  return {
    input: difference(usage.input, 'input'), output: difference(usage.output, 'output'),
    cacheRead: difference(usage.cacheRead, 'cache_read'), cacheWrite: difference(usage.cacheWrite, 'cache_write'),
    costUsd: difference(usage.costUsd, 'cost_usd'),
    ...(usage.cacheKnown === false || prior?.['cache_known'] === 0 ? { cacheKnown: false as const } : {}),
  };
};
const requestIds = (row: Saved | undefined): readonly string[] => z.array(z.string()).parse(JSON.parse(String(row?.['request_ids'] ?? '[]')));

const save = (db: Db, turn: WorkerUsageSettlement, { usage, delta, prior }: { readonly usage: PricedUsage; readonly delta: PricedUsage; readonly prior: Saved | undefined }): void => {
  // Preserve the booked floor if a final report is smaller than the interrupted observations.
  const floor = (now: number, key: string): number => Math.max(now, Number(prior?.[key] ?? 0));
  db.prepare('INSERT OR REPLACE INTO worker_usage_turns (source_turn, final, input, output, cache_read, cache_write, cache_known, cost_usd, request_ids, baseline) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)').run(
    turn.key, turn.final ? 1 : 0, floor(usage.input, 'input'), floor(usage.output, 'output'),
    floor(usage.cacheRead, 'cache_read'), floor(usage.cacheWrite, 'cache_write'), delta.cacheKnown === false ? 0 : 1,
    floor(usage.costUsd, 'cost_usd'), JSON.stringify([...new Set([...requestIds(prior), ...(turn.requests ?? [])])]),
    prior?.['baseline'] ?? (turn.baseline === undefined ? null : JSON.stringify(turn.baseline)),
  );
};

/** Combine interrupted bookings, keeping the earliest consumed turn's history baseline. */
const combined = (rows: readonly Saved[]): Saved | undefined => {
  const first = rows[0];
  if (first === undefined) return undefined;
  const sum = (key: string): number => rows.reduce((total, row) => total + Number(row[key]), 0);
  return { ...first, input: sum('input'), output: sum('output'), cache_read: sum('cache_read'), cache_write: sum('cache_write'), cost_usd: sum('cost_usd'),
    cache_known: rows.some((row) => row['cache_known'] === 0) ? 0 : 1, request_ids: JSON.stringify([...new Set(rows.flatMap(requestIds))]) };
};

/** Called inside the ledger transaction: settle all consumed turns once, atomically with the receipt. */
export const settleWorkerUsage = (db: Db, turn: WorkerUsageSettlement): PricedUsage | null => {
  const keys = [...new Set(turn.keys ?? [turn.key])];
  const read = db.prepare('SELECT * FROM worker_usage_turns WHERE source_turn = ?');
  const rows = keys.flatMap((key) => { const row = read.get(key); return row === undefined ? [] : [row]; });
  // Any completed member identifies a replay, including a different result ID or last prompt ID.
  if (rows.some((row) => row['final'] === 1)) return null;
  const prior = combined(rows);
  const usage = inclusive(turn, prior?.['baseline']);
  const delta = remaining(usage, prior);
  save(db, turn, { usage, delta, prior });
  for (const key of keys) {
    if (key === turn.key) continue;
    const alias = read.get(key);
    save(db, { ...turn, key }, { usage: { ...EMPTY_USAGE, costUsd: 0 }, delta, prior: alias });
  }
  const requestReceipt = db.prepare('INSERT OR IGNORE INTO worker_usage_receipts (source_key) VALUES (?)');
  for (const key of turn.requestKeys ?? []) requestReceipt.run(key);
  return delta;
};
