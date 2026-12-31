// Test-only seed for the memory store: one place for the sample facts every store-backed test uses (R7).
import { join } from 'node:path';
import { openDb, type Db } from './db.js';
import { tempDir } from '../workers/fixture.js';
import type { Compiled } from './compile.js';
import type { MemoryKind } from './kinds.js';
import { BASE_VERSION, openStore, SCHEMA_VERSION, STEPS, type Store } from './store.js';
import { fakeDone } from '../harness/completion-fixture.js';
import type { Usage } from '../providers/types.js';

/** One rule, and the card that names the repo: the rules a test of the rules' own files writes. */
export const ONE_RULE: Compiled = { rules: '- one', card: '- repo: x', feedback: '', profile: '', dropped: {} };

export type Seed = { readonly text: string; readonly kind: MemoryKind };

export const seedStore = (seeds: readonly Seed[], path = ':memory:'): Store => {
  const store = openStore(path);
  if (!store.ok) throw store.error;
  for (const s of seeds) store.value.insertMemory({ ...s, tags: [], source: 'fixture' });
  return store.value;
};

/** A rule the user typed in a turn, kept: its number, the one `/forget` takes. */
export const typedRule = (store: Pick<Store, 'insertMemory'>, text: string): number => {
  const kept = store.insertMemory({ text, kind: 'rule', source: 'turn:t1', provenance: 'user', why: '' });
  if (!kept.ok) throw kept.error;
  return kept.value;
};

/** A task that landed, filed under `id`: done, passing, and merged. */
export const landedTask = (store: Store, id: string): void => {
  const made = store.ensureTask(id, 'an earlier task', 'implement');
  if (!made.ok) throw made.error;
  const done = fakeDone(store, id);
  if (!done.ok) throw done.error;
  const landed = store.updateTask(id, { state: 'merged' });
  if (!landed.ok) throw landed.error;
};

/** Bypass today's write validation to exercise malformed metadata already in an older store. */
export const legacyMemory = async (input: Parameters<Store['insertMemory']>[0]): Promise<{ readonly store: Store; readonly id: number }> => {
  const path = join(await tempDir(), 'legacy-memory.sqlite');
  const store = seedStore([], path);
  const kept = store.insertMemory({ ...input, tags: [] });
  if (!kept.ok) throw kept.error;
  const db = openDb(path);
  try { db.prepare('UPDATE memories SET tags = ? WHERE rowid = ?').run((input.tags ?? []).join(' '), kept.value); }
  finally { db.close(); }
  return { store, id: kept.value };
};

const ADD_COLUMN = /^\s*ALTER TABLE (\w+) ADD COLUMN (\w+)/i;
const CREATE_INDEX = /^\s*CREATE (?:UNIQUE )?INDEX (?:IF NOT EXISTS )?(\w+)/i;
const CREATE_TABLE = /^\s*CREATE TABLE (?:IF NOT EXISTS )?(\w+)/i;
const CREATE_TRIGGER = /^\s*CREATE TRIGGER (?:IF NOT EXISTS )?(\w+)/i;
/** Rows a step wrote stay where they are: a rewind undoes the shape, and a test that needs v<N>'s rows says so. */
const ROWS = /^\s*(?:UPDATE|INSERT)\b/i;

/** The statement that takes one step statement back out, '' for one that only wrote rows. */
const undo = (sql: string, version: number): string => {
  const column = ADD_COLUMN.exec(sql);
  if (column) return `ALTER TABLE ${String(column[1])} DROP COLUMN ${String(column[2])}`;
  const index = CREATE_INDEX.exec(sql);
  if (index) return `DROP INDEX ${String(index[1])}`;
  const table = CREATE_TABLE.exec(sql);
  if (table) return `DROP TABLE ${String(table[1])}`;
  const trigger = CREATE_TRIGGER.exec(sql);
  if (trigger) return `DROP TRIGGER ${String(trigger[1])}`;
  if (ROWS.test(sql)) return '';
  throw new Error(`no rewind for v${String(version)}: ${sql}`);
};

/** Takes a store back to the shape `version` wrote by undoing every later step, newest first, from the steps
 *  themselves: a migration added tomorrow is undone too, with no list here to forget it (S104). */
export const rewind = (db: Db, version: number): void => {
  if (!Number.isInteger(version) || version < BASE_VERSION || version > SCHEMA_VERSION) throw new Error(`no rewind to v${String(version)}: a store is v${String(BASE_VERSION)} to v${String(SCHEMA_VERSION)}`);
  db.exec('DROP INDEX IF EXISTS goals_request');
  for (const step of STEPS.filter((s) => s.version > version).reverse()) {
    for (const sql of [...step.sql].reverse()) {
      const back = undo(sql, step.version);
      if (back !== '') db.exec(back);
    }
  }
  // Made beside the schema, by no step (`store-commands.ts`, scale step 6c): no store of any version had it before.
  db.exec('DROP TABLE IF EXISTS commands');
  // …and the commands taken for later (`store-later.ts`, 2026-10-28), made beside the schema the same way.
  db.exec('DROP TABLE IF EXISTS later');
  // …and where work came from (`work-origin.ts`), made beside the schema too.
  db.exec('DROP TABLE IF EXISTS work_origins');
  // …and the checks tasks were filed to turn green (`must-pass.ts`).
  db.exec('DROP TABLE IF EXISTS task_must_pass');
  // …and the issues tasks were filed for and the notices kept (`store-issues.ts`, `store-notices.ts`), made the same way.
  db.exec('DROP TABLE IF EXISTS task_issues');
  db.exec('DROP TABLE IF EXISTS notices');
  // …and the chat model's answers on environment variable names (`store-env-names.ts`), made the same way.
  db.exec('DROP TABLE IF EXISTS env_names');
  // …and the models calls were asked for (`usage-asked.ts`), made the same way.
  db.exec('DROP TABLE IF EXISTS usage_asked');
  // …and what each model of a call used, with the trigger that forgets it (`usage-models.ts`), made the same way.
  db.exec('DROP TRIGGER IF EXISTS usage_models_gone; DROP TABLE IF EXISTS usage_models');
  // And the repo index (`store-events.ts EVENTS_BY_REPO`, 2026-10-23): made beside the schema too, at every writer's open.
  db.exec('DROP INDEX IF EXISTS events_repo_type');
  // …and the index of the receipts events refer to (`store-receipts.ts EVENTS_BY_RECEIPT`), made the same way.
  db.exec('DROP INDEX IF EXISTS events_receipt');
  db.exec(`PRAGMA user_version = ${String(version)}`);
};

/** A store opened at a path, and a store's answer or its error thrown. */
export const openedAt = (path = ':memory:', reading?: true): Store => {
  const store = openStore(path, () => undefined, reading === undefined ? {} : { reading });
  if (!store.ok) throw store.error;
  return store.value;
};
export const valueOf = <T>(r: { readonly ok: true; readonly value: T } | { readonly ok: false; readonly error: Error }): T => {
  if (!r.ok) throw r.error;
  return r.value;
};

/** A begun call ended as a success, having said it used `usage`; null for one that ended without saying. */
export const settledCall = (store: Pick<Store, 'observeInvocation' | 'endInvocation'>, id: string, usage: Usage | null): void => {
  const seen = usage === null ? null : store.observeInvocation(id, { usage, completeness: 'complete', terminal: true });
  if (seen?.ok === false) throw seen.error;
  const ended = store.endInvocation(id, { outcome: 'success' });
  if (!ended.ok) throw ended.error;
};
