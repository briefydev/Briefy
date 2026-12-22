// Native observations and their ledger deltas share the store's existing transaction boundary.
import { createHash } from 'node:crypto';
import { z } from 'zod';
import { attempt, type Result } from '../core/result.js';
import { NATIVE_USAGE_BASELINE, NATIVE_USAGE_BOUNDARY, NATIVE_USAGE_MODEL, NATIVE_USAGE_UNREPORTED, type NativeTokens, type NativeUsageObservation, type NativeUsageIdentity } from '../core/native-usage.js';
import { transact, type Db } from './db.js';
import { askedWriter } from './usage-asked.js';
import type { UsageRow } from './store-usage.js';

type Attribution = Pick<UsageRow, 'taskId' | 'workerId' | 'path' | 'role'>;
/** `dispatchId`: the leg the turn was booked in (v66), what settles that leg's claim (`harness/spend-reservations.ts`). */
type Entry = { readonly observation: NativeUsageObservation; readonly attribution: Attribution; readonly dispatchId?: string };
type Filter = { readonly taskId?: string; readonly since?: number };
export type NativeUsageStore = { readonly recordNativeUsage: (entry: Entry) => Result<void, Error>; readonly nativeUsageTools: (source: NativeUsageIdentity, attribution: Attribution, count: number) => Result<void, Error>; readonly nativeUsageIssues: (filter: Filter) => Result<readonly string[], Error> };
export const NATIVE_USAGE_V59: readonly string[] = [
  'ALTER TABLE usage ADD COLUMN cache_known INTEGER',
  'CREATE TABLE native_usage_observations (key TEXT PRIMARY KEY, source TEXT NOT NULL, thread_id TEXT NOT NULL, turn_id TEXT NOT NULL, at INTEGER NOT NULL, task_id TEXT, attribution TEXT NOT NULL, body TEXT NOT NULL, issue TEXT NOT NULL)',
  "CREATE INDEX native_usage_issues ON native_usage_observations (task_id, at) WHERE issue <> ''",
  'CREATE INDEX native_usage_source_turn_issue ON native_usage_observations (source, thread_id, turn_id, issue)',
  "CREATE TABLE native_usage_checkpoints (source TEXT NOT NULL, thread_id TEXT NOT NULL, turn_id TEXT NOT NULL, totals TEXT NOT NULL, issue TEXT NOT NULL DEFAULT '', pending_turn TEXT NOT NULL DEFAULT '', PRIMARY KEY (source, thread_id))",
  'CREATE TABLE native_usage_turns (source TEXT NOT NULL, thread_id TEXT NOT NULL, turn_id TEXT NOT NULL, attribution TEXT NOT NULL, ledger_id INTEGER NOT NULL, PRIMARY KEY (source, thread_id, turn_id))',
];
const counts = ['inputTokens', 'outputTokens', 'cachedInputTokens', 'cacheWriteInputTokens'] as const;
const hash = (s: string): string => createHash('sha256').update(s).digest('hex');
const MISSING = NATIVE_USAGE_UNREPORTED;
const observationKey = (o: NativeUsageObservation): string => hash(JSON.stringify([o.profile, o.threadId, o.turnId, o.total, o.last, o.reason === 'native usage source turn is not mapped' ? '' : o.reason]));
const same = (a: NativeTokens, b: NativeTokens): boolean => counts.every((key) => a[key] === b[key]) && a.cacheKnown === b.cacheKnown;
const valid = (n: NativeTokens): boolean => counts.every((key) => Number.isSafeInteger(n[key]) && n[key] >= 0);
const zero = (n: NativeTokens | null): boolean => n !== null && counts.every((key) => n[key] === 0);
const token = z.number().int().nonnegative();
const tokens = z.object({ inputTokens: token, outputTokens: token, cachedInputTokens: token, cacheWriteInputTokens: token, cacheKnown: z.literal(false).optional() });
const parsed = (s: unknown): NativeTokens => {
  const n = tokens.parse(JSON.parse(String(s)));
  return { inputTokens: n.inputTokens, outputTokens: n.outputTokens, cachedInputTokens: n.cachedInputTokens, cacheWriteInputTokens: n.cacheWriteInputTokens, ...(n.cacheKnown === false ? { cacheKnown: false } : {}) };
};
type Checkpoint = { readonly turn_id: unknown; readonly totals: unknown; readonly issue: unknown; readonly pending_turn: unknown };
const boundary = (o: NativeUsageObservation, prior: Checkpoint | undefined, baseline: NativeTokens): boolean => prior === undefined || prior.turn_id === o.turnId || (o.before !== null && same(baseline, o.before));
const regressed = (total: NativeTokens, before: NativeTokens): boolean => total.inputTokens < before.inputTokens || total.outputTokens < before.outputTokens || (total.cacheKnown !== false && before.cacheKnown !== false && (total.cachedInputTokens < before.cachedInputTokens || total.cacheWriteInputTokens < before.cacheWriteInputTokens));
const sourceIssue = (o: NativeUsageObservation): string => {
  if (!o.mapped) return o.reason || 'native usage source turn is not mapped';
  if (o.reason !== '') return o.reason;
  return o.total === null || !valid(o.total) ? 'native usage totals are missing or invalid' : '';
};
const baselineIssue = (o: NativeUsageObservation, prior: Checkpoint | undefined, baseline: NativeTokens | null): string => {
  if (prior !== undefined && prior.issue !== '' && !(prior.issue === MISSING && prior.pending_turn === o.turnId)) return String(prior.issue);
  if (baseline === null) return NATIVE_USAGE_BASELINE;
  if (!boundary(o, prior, baseline)) return NATIVE_USAGE_BOUNDARY;
  return o.total !== null && regressed(o.total, baseline) ? 'native usage cumulative counters regressed or reset' : '';
};
const deltaOf = (total: NativeTokens, before: NativeTokens): NativeTokens => {
  const unknown = total.cacheKnown === false || before.cacheKnown === false;
  return { inputTokens: total.inputTokens - before.inputTokens, outputTokens: total.outputTokens - before.outputTokens, cachedInputTokens: unknown ? 0 : total.cachedInputTokens - before.cachedInputTokens, cacheWriteInputTokens: unknown ? 0 : total.cacheWriteInputTokens - before.cacheWriteInputTokens, ...(unknown ? { cacheKnown: false } : {}) };
};
const difference = (o: NativeUsageObservation, prior: Checkpoint | undefined): { readonly delta: NativeTokens | null; readonly issue: string } => {
  const source = sourceIssue(o);
  if (source !== '') return { delta: null, issue: source };
  const baseline = prior === undefined ? (o.fresh && zero(o.before) ? o.before : null) : parsed(prior.totals);
  const issue = baselineIssue(o, prior, baseline);
  if (issue !== '' || baseline === null || o.total === null) return { delta: null, issue };
  return { delta: deltaOf(o.total, baseline), issue: '' };
};
const duplicate = (seen: Record<string, unknown> | undefined, attribution: string): boolean => seen?.['attribution'] === attribution && seen['issue'] !== 'native usage source turn is not mapped';
const alreadyObserved = (o: NativeUsageObservation, prior: Record<string, unknown> | undefined): boolean => o.reason === MISSING && prior?.['turn_id'] === o.turnId && prior['issue'] === '';
const attributionWire = z.object({ taskId: z.string().nullable(), workerId: z.string(), path: z.string(), role: z.string(), model: z.string().nullable() });
/** `model` here is the one the turn was asked for: the key kept turns are matched by. */
const attributed = (a: Attribution, model: string | null): string => JSON.stringify({ taskId: a.taskId, workerId: a.workerId, path: a.path, role: a.role, model });
const recoverMapping = (entry: Entry, held: Record<string, unknown> | undefined): Entry => {
  const o = entry.observation;
  if (o.mapped || held === undefined) return entry;
  const reason = o.reason === 'native usage source turn is not mapped' ? '' : o.reason;
  if (reason !== '' && reason !== NATIVE_USAGE_MODEL) return entry;
  const { model, ...attribution } = attributionWire.parse(JSON.parse(String(held['attribution'])));
  return { attribution, observation: { ...o, mapped: true, reason, askedModel: model } };
};

export const nativeUsageStore = (db: Db): NativeUsageStore => {
  const failed = new Map<string, { readonly taskId: string | null; readonly at: number; readonly issue: string }>();
  const observation = db.prepare('SELECT attribution, issue FROM native_usage_observations WHERE key = ?');
  const checkpoint = db.prepare('SELECT turn_id, totals, issue, pending_turn FROM native_usage_checkpoints WHERE source = ? AND thread_id = ?');
  const turn = db.prepare('SELECT attribution, ledger_id FROM native_usage_turns WHERE source = ? AND thread_id = ? AND turn_id = ?');
  const put = db.prepare('INSERT OR REPLACE INTO native_usage_observations (key, source, thread_id, turn_id, at, task_id, attribution, body, issue) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)');
  const anchor = db.prepare('INSERT OR REPLACE INTO native_usage_checkpoints (source, thread_id, turn_id, totals) VALUES (?, ?, ?, ?)');
  const uncertain = db.prepare('UPDATE native_usage_checkpoints SET issue = ? WHERE source = ? AND thread_id = ?');
  const missing = db.prepare('UPDATE native_usage_checkpoints SET issue = ?, pending_turn = ? WHERE source = ? AND thread_id = ?');
  const resolved = db.prepare('UPDATE native_usage_observations SET issue = ? WHERE source = ? AND thread_id = ? AND turn_id = ? AND issue = ?');
  const insert = db.prepare("INSERT INTO usage (at, task_id, worker_id, path, role, input, output, cache_read, cache_write, cost_usd, model, tool_calls, cache_known, dispatch_id) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, 0, '', NULL, ?, ?)"), asked = askedWriter(db);
  const update = db.prepare('UPDATE usage SET input = input + ?, output = output + ?, cache_read = cache_read + ?, cache_write = cache_write + ?, cache_known = CASE WHEN input = 0 AND output = 0 AND cache_read = 0 AND cache_write = 0 THEN ? WHEN cache_known = 0 OR ? = 0 THEN 0 ELSE 1 END WHERE id = ?');
  const link = db.prepare('INSERT INTO native_usage_turns (source, thread_id, turn_id, attribution, ledger_id) VALUES (?, ?, ?, ?, ?)');
  const tools = db.prepare('UPDATE usage SET tool_calls = COALESCE(tool_calls, ?) WHERE id = (SELECT ledger_id FROM native_usage_turns WHERE source = ? AND thread_id = ? AND turn_id = ?) AND task_id IS ? AND worker_id = ? AND role = ?');
  const issues = db.prepare("SELECT DISTINCT issue FROM native_usage_observations WHERE issue <> '' AND (? IS NULL OR task_id = ? OR task_id IS NULL) AND (? IS NULL OR at >= ?)");
  const ledger = (entry: Entry, context: { readonly source: string; readonly attribution: string; readonly held: Record<string, unknown> | undefined }, delta: NativeTokens | null): void => {
    const o = entry.observation, { source, attribution, held } = context;
    if (held !== undefined && delta === null) return;
    const d = delta ?? { inputTokens: 0, outputTokens: 0, cachedInputTokens: 0, cacheWriteInputTokens: 0, cacheKnown: false };
    const known = d.cacheKnown === false ? 0 : 1;
    if (held === undefined) {
      const row = insert.run(Date.now(), entry.attribution.taskId, entry.attribution.workerId, entry.attribution.path, entry.attribution.role, d.inputTokens, d.outputTokens, d.cachedInputTokens, d.cacheWriteInputTokens, known, entry.dispatchId ?? null);
      asked.keep(row.lastInsertRowid, o.askedModel);
      link.run(source, o.threadId, o.turnId, attribution, row.lastInsertRowid);
    } else update.run(d.inputTokens, d.outputTokens, d.cachedInputTokens, d.cacheWriteInputTokens, known, known, Number(held['ledger_id']));
  };
  const markMissing = (o: NativeUsageObservation, source: string, prior: Record<string, unknown> | undefined): void => {
    if (prior === undefined && o.fresh && zero(o.before)) anchor.run(source, o.threadId, o.turnId, JSON.stringify(o.before));
    if (prior !== undefined && prior['issue'] !== '' && prior['issue'] !== MISSING) return;
    const issue = prior?.['issue'] === MISSING && prior['pending_turn'] !== o.turnId ? NATIVE_USAGE_BOUNDARY : MISSING;
    missing.run(issue, o.turnId, source, o.threadId);
  };
  const markIssue = (o: NativeUsageObservation, source: string, context: { readonly prior: Record<string, unknown> | undefined; readonly issue: string }): void => {
    if (o.reason === NATIVE_USAGE_MODEL) asked.drop(source, o.threadId, o.turnId);
    if (o.reason === MISSING) markMissing(o, source, context.prior);
    else if (o.mapped && context.issue !== '') uncertain.run(context.issue, source, o.threadId);
  };
  const save = (entry: Entry, context: { readonly source: string; readonly attribution: string; readonly key: string; readonly held: Record<string, unknown> | undefined }): void => {
    const o = entry.observation, { source, attribution, key, held } = context;
    const prior = checkpoint.get(source, o.threadId);
    if (alreadyObserved(o, prior)) { put.run(key, source, o.threadId, o.turnId, Date.now(), entry.attribution.taskId, attribution, JSON.stringify(o), ''); return; }
    const calculated = difference(o, prior === undefined ? undefined : { turn_id: prior['turn_id'], totals: prior['totals'], issue: prior['issue'], pending_turn: prior['pending_turn'] });
    const issue = calculated.issue;
    put.run(key, source, o.threadId, o.turnId, Date.now(), o.mapped ? entry.attribution.taskId : null, attribution, JSON.stringify(o), issue);
    if (o.mapped) ledger(entry, { source, attribution, held }, calculated.delta);
    markIssue(o, source, { prior, issue });
    if (issue !== '' || calculated.delta === null || o.total === null) return;
    anchor.run(source, o.threadId, o.turnId, JSON.stringify(o.total));
    resolved.run('', source, o.threadId, o.turnId, MISSING);
  };
  const book = (input: Entry): void => {
    const source = hash(`codex-native:${input.observation.profile}`);
    const held = turn.get(source, input.observation.threadId, input.observation.turnId), entry = recoverMapping(input, held), o = entry.observation;
    const attribution = o.mapped ? attributed(entry.attribution, o.askedModel) : 'unmapped';
    if (o.profile === '' || o.threadId === '') throw new Error('native usage has no canonical profile/thread identity');
    const key = observationKey(o);
    const seen = observation.get(key);
    if (duplicate(seen, attribution)) return;
    if (held !== undefined && o.mapped && held['attribution'] !== attribution) {
      const issue = 'native usage source turn has conflicting attribution';
      put.run(`${key}:${hash(attribution)}`, source, o.threadId, o.turnId, Date.now(), entry.attribution.taskId, attribution, JSON.stringify(o), issue);
      uncertain.run(issue, source, o.threadId);
      return;
    }
    save(entry, { source, attribution, key, held });
  };
  return {
    recordNativeUsage: (entry) => {
      const identity = observationKey(entry.observation), saved = attempt(() => { transact(db, () => { book(entry); }); });
      if (saved.ok) failed.delete(identity);
      else failed.set(identity, { taskId: entry.attribution.taskId, at: Date.now(), issue: `native usage could not be saved: ${saved.error.message}` });
      return saved;
    },
    nativeUsageTools: (o, a, count) => attempt(() => { tools.run(count, hash(`codex-native:${o.profile}`), o.threadId, o.turnId, a.taskId, a.workerId, a.role); }),
    nativeUsageIssues: (filter) => attempt(() => [...issues.all(filter.taskId ?? null, filter.taskId ?? null, filter.since ?? null, filter.since ?? null).map((r) => String(r['issue'])), ...[...failed.values()].filter((r) => (filter.taskId === undefined || r.taskId === filter.taskId) && (filter.since === undefined || r.at >= filter.since)).map((r) => r.issue)]),
  };
};
