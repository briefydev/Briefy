// Only the eval reads these private session logs: the worker's aggregate ledger row cannot name its subagents.
import { glob, readFile, stat } from 'node:fs/promises';
import { join, relative, sep } from 'node:path';
import { isObject, recordOf } from '../../core/schema.js';
import type { UsageRow } from '../../memory/store.js';
import { parseAssistant, type LogRecord } from '../../workers/session-log.js';
import { countTokens, rowRole } from './usage-tokens.js';
import { AO_HARNESS } from '../../workers/print-run.js';

const logsIn = async (vendor: string): Promise<readonly string[]> => {
  const files: string[] = [];
  for await (const file of glob(`${AO_HARNESS}-*/projects/**/*.jsonl`, { cwd: vendor })) files.push(join(vendor, file));
  return files;
};

const timestampOf = (line: string): number | null => {
  const json = recordOf(line);
  const timestamp = isObject(json) ? json['timestamp'] : null;
  if (typeof timestamp !== 'string') return null;
  const at = Date.parse(timestamp);
  return Number.isNaN(at) ? null : at;
};

const tokenModel = (record: LogRecord | null): record is LogRecord =>
  record !== null && record.model !== '' && !record.model.startsWith('<') && countTokens(record.usage, 'beside').tokens > 0;

const modelsIn = async (file: string, o: { readonly offset: number; readonly from: number; readonly booked: readonly UsageRow[] }): Promise<readonly string[]> => {
  const text = (await readFile(file)).subarray(o.offset).toString('utf8');
  return text.split('\n').flatMap((line) => {
    const record = parseAssistant(line);
    if (!tokenModel(record)) return [];
    const at = timestampOf(line);
    if (at !== null && at < o.from) return [];
    const row = o.booked.find((u) => at !== null && u.at >= at) ?? o.booked.at(-1);
    return row === undefined ? [] : [`${rowRole(row)}:${record.model}`];
  });
};

/** Snapshot before hand-over, read after stop: includes final writes and nested subagent logs, never a login.
 *  Existing bytes and old timestamps in a resumed/copied transcript cannot introduce earlier-session models.
 *  Logs provide identities only; successful ledger writes remain the sole source of charged tokens. */
export const modelsDuring = async (home: string): Promise<(rows: readonly UsageRow[]) => Promise<readonly string[]>> => {
  const vendor = join(home, 'vendor');
  const offsets = new Map(await Promise.all((await logsIn(vendor)).map(async (file) => [file, (await stat(file)).size] as const)));
  const from = Date.now();
  return async (rows) => {
    const byWorker = Map.groupBy(rows.filter((u) => countTokens(u, 'beside').tokens > 0), (u) => u.workerId);
    const models: string[] = [];
    for (const file of await logsIn(vendor)) {
      const worker = relative(vendor, file).split(sep)[0] ?? '';
      const booked = byWorker.get(worker);
      if (booked === undefined) continue;
      models.push(...await modelsIn(file, { offset: offsets.get(file) ?? 0, from, booked }));
    }
    return [...new Set(models)];
  };
};
