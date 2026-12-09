// One spelling per repo in the store and the config, settled at boot.
//
// A rename on disk is a runtime event, and SQL cannot call `realpath`, so no schema step can do this once: the
// owner's `~/Desktop/F_0` became `~/Desktop/f_0` between two days of use, and until the daemon spelled the two
// alike the store held two repos, the config two role tables and the sidebar two rows (2026-09-15). This runs
// before any attachment exists, so no live reader is re-keyed underneath; a rename while the daemon runs makes
// twins until the next boot, and that is the smaller risk.
//
// A spelling moves onto the one the disk holds — unless the two carry different marks, in which case they were
// two repos (`rm -rf F_0; mkdir f_0; git init`) and the stale one is set aside under `previousKey` like any
// other repo that turned out not to be the one at its path (renew.ts owns that rule for the attach; this is the
// same rule for a rename).
import type { Config } from '../core/config.js';
import { previousKey } from '../core/repo.js';
import { err, ok, type Result } from '../core/result.js';
import { repoKey } from '../core/same-path.js';
import { plural } from '../core/words.js';
import type { ElsewhereDeps } from './repo-rows.js';

/** The same store and live config `/repo` answers from, plus somewhere to say what moved. */
export type ReconcileDeps = Omit<ElsewhereDeps, 'home'> & { readonly log: (line: string) => void };

/** A spelling that is not the one the disk holds, and what the disk holds. */
export type Move = { readonly from: string; readonly to: string };

const distinct = (list: readonly string[]): string[] => [...new Set(list)];

/** Every spelling any row or config entry is filed under. */
const spellingsOf = (d: ReconcileDeps): Result<readonly string[], string> => {
  const keys = d.store.repoKeys();
  if (!keys.ok) return err(keys.error.message);
  const c = d.config();
  return ok(distinct([...keys.value, ...c.repos, ...c.archived, ...Object.keys(c.roles), ...Object.keys(c.pins), ...c.fullAuto]).filter((s) => s !== ''));
};

/** A record re-keyed through `repoKey`. Stale spellings are visited first, so where two land on one key the
 *  canonical spelling's own entry is the one `join` sees last — and wins. */
const rekeyed = <T>(record: Readonly<Record<string, T>>, join: (held: T | undefined, next: T) => T): Record<string, T> => {
  const out: Record<string, T> = {};
  const staleFirst = Object.entries(record).sort(([a], [b]) => Number(repoKey(a) === a) - Number(repoKey(b) === b));
  for (const [spelling, value] of staleFirst) out[repoKey(spelling)] = join(out[repoKey(spelling)], value);
  return out;
};

/** The rows of one stale spelling: onto the disk's spelling, or aside when the two were different repos. */
const moveRows = (d: ReconcileDeps, m: Move): Result<void, string> => {
  const stale = d.store.markOf(m.from);
  const live = d.store.markOf(m.to);
  if (!stale.ok) return err(stale.error.message);
  if (!live.ok) return err(live.error.message);
  const staleId = stale.value !== null && live.value !== null && stale.value.id !== live.value.id ? stale.value.id : null;
  const twoRepos = staleId !== null;
  const to = staleId === null ? m.to : previousKey(m.to, staleId);
  const moved = d.store.rekeyRepo(m.from, to);
  if (!moved.ok) return err(moved.error.message);
  const rows = plural(moved.value.tasks + moved.value.facts, 'record');
  d.log(twoRepos ? `${m.from} held a different repo than ${m.to} does now — its ${rows} are set aside, /repo lists them` : `${m.from} is spelled ${m.to} on disk — ${rows} moved to that spelling`);
  return ok(undefined);
};

/** The config spelled the way the disk spells it. Archived wins where a spelling is on both lists: leaving was the
 *  explicit act, and being attached again is what every boot does. */
const patched = (c: Config): Partial<Config> => {
  const archived = distinct(c.archived.map(repoKey));
  const repos = distinct(c.repos.map(repoKey)).filter((r) => !archived.includes(r));
  return { repos, archived, fullAuto: distinct(c.fullAuto.map(repoKey)), roles: rekeyed(c.roles, (held, next) => ({ ...held, ...next })), pins: rekeyed(c.pins, (_held, next) => next) };
};

const same = (a: unknown, b: unknown): boolean => JSON.stringify(a) === JSON.stringify(b);

/** Spell every repo the way the disk does. Idempotent: on a boot where every spelling is already its own key,
 *  nothing moves and nothing is written. */
export const reconcileRepoKeys = async (d: ReconcileDeps): Promise<Result<readonly Move[], string>> => {
  const spellings = spellingsOf(d);
  if (!spellings.ok) return spellings;
  const moves = spellings.value.map((from) => ({ from, to: repoKey(from) })).filter((m) => m.from !== m.to);
  for (const m of moves) {
    const moved = moveRows(d, m);
    if (!moved.ok) return moved;
  }
  const c = d.config();
  const patch = patched(c);
  const hidden = c.repos.filter((r) => patch.archived?.includes(repoKey(r)) === true);
  for (const r of hidden) d.log(`${r} is archived under another spelling — it stays out of the sidebar; /repo add ${r} brings it back`);
  const unchanged = same(patch.repos, c.repos) && same(patch.archived, c.archived) && same(patch.fullAuto, c.fullAuto) && same(patch.roles, c.roles) && same(patch.pins, c.pins);
  if (!unchanged) await d.save(patch);
  return ok(moves);
};
