// The ratchet (M12, plan §0e): a rule is not a sentence a model reads, it is the strongest thing that can enforce
// it. One pure function decides what a rule's text compiles to — and `never.ts`, the jail's denied paths and the
// checks contract all read from it, so one place says what a rule is. The rest of this file is the side table
// that keeps what FTS5 cannot: how often a rule fired, when, how many times it was overridden, and the text each
// correction replaced (the supersede path deletes the old row, and the lineage would be gone with it).
import { homedir } from 'node:os';
import { isAbsolute, resolve } from 'node:path';
import type { Db } from './db.js';
import { attempt, type Result } from '../core/result.js';
import { whereSaid } from '../core/words.js';
import { asStrength, liftOf, matchersOf, neverAskOf, pasted, standingOf, type Strength } from './rules.js';
import { splitCondition, type Condition } from './conditions.js';

/** What a rule compiled to. `memory/rules.ts` owns the five words and what each one promises (R7); `ask` is
 *  P11's third target — a rule that forbids nothing and asks every time — and it is why this is no longer two
 *  kinds of denial and a shrug. */
type Compiled = {
  readonly target: Strength;
  /** `jail`: the absolute paths to deny. */
  readonly paths: readonly string[];
  /** `check`: what to run; green means the rule held. */
  readonly check: { readonly name: string; readonly run: string } | null;
  /** `judge` and `ask`: what the judge matches a call against — the rule's own text, which the grammar in
   *  `memory/rules.ts` already understands. */
  readonly rule: string | null;
  /** What the rule depends on, for the judge to settle from facts (P13); null for one that always binds. */
  readonly condition: Condition | null;
};

const ALWAYS_RUN = /^(?:always\s+)?run\s+(\S(?:.*?\S)?)\s+(?:before|after|on)\s+(?:(?:every|each|a)\s*)?(?:commit|change|task|edit)\b/iu;
const KEEP_GREEN = /^(?:keep|make sure|ensure)\s+(?:the\s+)?(?:tests?|lint|typecheck|build|checks?)\s+(?:stay|stays|pass|passes|green)/iu;
const QUOTED = /["'`]([^"'`]+)["'`]/gu;
const PATHLIKE = /(?:^|\s)((?:[\w~-]*[./*][\w./*~-]*)|(?:--?[\w-]+))/gu;
const TILDE = '~/';
/** `npm run lint` is named by its first two words. */
const NAME_WORDS = 2;

/** A relative path is a path too when there is a worktree to resolve it against (`never touch src/legacy/`). */
const absolute = (t: string, root: string): string | null => {
  if (t.includes('*') || t.startsWith('-')) return null;
  if (t.startsWith(TILDE)) return resolve(homedir(), t.slice(TILDE.length));
  if (isAbsolute(t)) return t;
  return root === '' || !/[./]/u.test(t) ? null : resolve(root, t);
};

/** The absolute paths a never-rule names: a mount point the jail can deny. Globs and relative paths stay with the
 *  matcher — they are not mount points. */
const pathsOf = (body: string, root: string): readonly string[] => {
  const found = [...body.matchAll(QUOTED), ...body.matchAll(PATHLIKE)].map((m) => ({ at: m.index, text: m[1] ?? '' })).sort((a, b) => a.at - b.at);
  return [...new Set(found.map((f) => absolute(f.text.trim(), root)).filter((p): p is string => p !== null))];
};

/** **The two P12 targets, which are about the supervisor rather than about an act.** `never ask me` names no
 *  act at all, so every reading below would find nothing in it and call it advice — which is exactly what it
 *  compiled to before this item, and why it was obeyed by nobody. A lifting rule (`spend up to $100 a goal`,
 *  `.env may be read`) names one but forbids nothing, and would read as advice for the same reason — telling
 *  the owner that nothing holds a line the floors are in fact reading. */
const supervisoryTarget = (rule: string): Strength | null => {
  if (neverAskOf(rule) !== null) return 'answer';
  return liftOf(rule) === null ? null : 'permit';
};

/** The one decision: what this rule's text can be turned into, strongest first. `root` is the worktree a
 *  relative path means.
 *
 *  **An `ask` outranks a jail path** (P11). "don't merge to main without my permission" names no path, but
 *  "never touch ~/.ssh, ask me first" would name one — and denying it outright is not what was asked for. A
 *  rule that says *ask* must never be silently promoted to a rule that says *no*: the whole point of the third
 *  target is that the act still happens, with the owner in the loop. */
const ADVICE: Compiled = { target: 'advice', paths: [], check: null, rule: null, condition: null };

/** **A rule that binds nothing is advice, whatever its shape says** (P13). `matchersOf` is the same reading the
 *  judge's table is built from (R7), so the word the owner is told and the table that holds them cannot
 *  disagree — which is exactly how `never ask me` and `ask me before you deploy` both came to be announced as
 *  enforced by a judge that had never heard of them (§25). A jail path still counts as binding: the fence holds
 *  it even where no tool call ever names it. */
const bound = (o: { readonly body: string; readonly target: Strength; readonly paths: readonly string[]; readonly rule: string; readonly condition: Condition | null }): Compiled => {
  if (o.paths.length === 0 && matchersOf(o.body).patterns.length === 0) return { ...ADVICE, rule: null };
  return { target: o.target, paths: o.paths, check: null, rule: o.rule, condition: o.condition };
};

/** The shapes that are decided before the negatives are even looked at: a paste, which is advice (`rules.ts
 *  pasted`), a check to run, the check the verifier already runs, and the two rules that are about the supervisor
 *  rather than about an act. */
const declared = (rule: string): Compiled | null => {
  if (pasted(rule)) return ADVICE;
  const run = ALWAYS_RUN.exec(rule)?.[1] ?? null;
  if (run !== null) return { target: 'check', paths: [], check: { name: run.split(/\s+/u).slice(0, NAME_WORDS).join(' '), run }, rule: null, condition: null };
  // "Keep the tests green" names what the verifier already runs: enforced by the declared checks, nothing to add.
  if (KEEP_GREEN.test(rule)) return { target: 'check', paths: [], check: null, rule: null, condition: null };
  const supervisory = supervisoryTarget(rule);
  return supervisory === null ? null : { target: supervisory, paths: [], check: null, rule, condition: null };
};

export const compileRule = (text: string, root = ''): Compiled => {
  // What a rule is, never where it holds (task row 91): "in this project, always run …" is a check all the same.
  const rule = whereSaid(text).line;
  const early = declared(rule);
  if (early !== null) return early;
  const standing = standingOf(rule);
  if (standing === null) return ADVICE;
  const { body, condition } = splitCondition(standing.body);
  // **An unevaluable condition makes the rule ask** (P13): a qualifier briefy cannot check must not become a
  // silent allow, and it must not become a denial the owner never wrote either. The card is the honest answer.
  const asking = standing.kind === 'ask' || condition?.kind === 'unknown';
  // A conditional rule is **not a mount point**. The jail is a list of paths fixed at spawn and knows nothing of
  // a clock or a branch, so "never touch /tmp/cache on fridays" denied as a path would deny it every day.
  const paths = asking || condition !== null ? [] : pathsOf(body, root);
  return bound({ body, target: asking ? 'ask' : paths.length > 0 ? 'jail' : 'judge', paths, rule, condition });
};

export type Correction = { readonly at: number; readonly from: string };

type Ratchet = {
  readonly memoryId: number;
  readonly target: Strength;
  readonly fired: number;
  readonly lastFiredAt: number | null;
  /** Overrides in a row: a rule that binds again breaks the run (two in a row demote it). */
  readonly overrides: number;
  /** An override given and not yet spent. */
  readonly pending: boolean;
  /** The last override given, kept when a later refusal breaks the run: when, and the owner's reason. */
  readonly lastOverride: { readonly at: number; readonly why: string } | null;
  readonly corrections: readonly Correction[];
};

export type RatchetStore = {
  /** Curator only: a rule was written (or rewritten); what it compiled to, and what it replaced. */
  setRatchet(memoryId: number, target: Strength, corrections: readonly Correction[]): Result<void, Error>;
  ratchetOf(memoryId: number): Result<Ratchet | null, Error>;
  /** The rule stopped something, or its check ran: counted, timestamped. */
  fired(memoryId: number, now: number): Result<void, Error>;
  /** The developer let one refused action through, with a reason; returns how many times in a row now. A rule
   *  that binds again afterwards (`fired`) breaks the run. The override is pending until a gate consumes it. */
  overridden(memoryId: number, now: number, why: string): Result<number, Error>;
  /** The gate met the rule with an override pending: let this one through and spend it. */
  consumeOverride(memoryId: number): Result<boolean, Error>;
  /** The fact is gone, so its ratchet goes with it (A5). SQLite reuses a rowid, so a ratchet that outlives its
   *  memory is read back as the *next* rule's history — which is what `/why` was reporting. */
  dropRatchet(memoryId: number): Result<void, Error>;
};

/** v17 (M12): FTS5 cannot ALTER, so the ratchet's counters live beside the fact, the `memory_scope` way. */
export const RATCHET_V17: readonly string[] = [
  'CREATE TABLE IF NOT EXISTS memory_ratchet (memory_id INTEGER PRIMARY KEY, target TEXT NOT NULL, fired INTEGER NOT NULL DEFAULT 0, last_fired_at INTEGER, overrides INTEGER NOT NULL DEFAULT 0, pending_override INTEGER NOT NULL DEFAULT 0, last_override TEXT NOT NULL DEFAULT \'\', corrections TEXT NOT NULL DEFAULT \'[]\')',
];

// The two old words, `hook` and `pinned`, are still in every store written before P11: `asStrength` reads
// them back as `judge` and `advice` rather than as a rule nobody can hold (R7 — one owner of the mapping).

const correctionsOf = (json: unknown): readonly Correction[] => {
  const parsed = attempt((): unknown => JSON.parse(typeof json === 'string' ? json : '[]'));
  if (!parsed.ok || !Array.isArray(parsed.value)) return [];
  return parsed.value.flatMap((c: unknown) => (typeof c === 'object' && c !== null && 'from' in c && 'at' in c ? [{ at: Number(c.at), from: String(c.from) }] : []));
};

/** `overridden` writes `<ms> <why>`; '' is none. */
const lastOverrideOf = (value: unknown): Ratchet['lastOverride'] => {
  const m = /^(\d+) ([\s\S]*)$/u.exec(typeof value === 'string' ? value : '');
  return m === null ? null : { at: Number(m[1]), why: m[2] ?? '' };
};

const ratchetRow = (row: Record<string, unknown>): Ratchet => ({
  memoryId: Number(row['memory_id']),
  target: asStrength(row['target']),
  fired: Number(row['fired']),
  lastFiredAt: row['last_fired_at'] === null ? null : Number(row['last_fired_at']),
  overrides: Number(row['overrides']),
  pending: Number(row['pending_override']) === 1,
  lastOverride: lastOverrideOf(row['last_override']),
  corrections: correctionsOf(row['corrections']),
});

export const ratchetStore = (db: Db): RatchetStore => {
  const drop = db.prepare('DELETE FROM memory_ratchet WHERE memory_id = ?');
  const upsert = db.prepare('INSERT OR REPLACE INTO memory_ratchet (memory_id, target, fired, last_fired_at, overrides, pending_override, last_override, corrections) VALUES (?, ?, COALESCE((SELECT fired FROM memory_ratchet WHERE memory_id = ?), 0), (SELECT last_fired_at FROM memory_ratchet WHERE memory_id = ?), 0, 0, \'\', ?)');
  const select = db.prepare('SELECT * FROM memory_ratchet WHERE memory_id = ?');
  const fire = db.prepare('UPDATE memory_ratchet SET fired = fired + 1, last_fired_at = ?, overrides = 0 WHERE memory_id = ?');
  const override = db.prepare('UPDATE memory_ratchet SET overrides = overrides + 1, pending_override = 1, last_override = ? WHERE memory_id = ?');
  const consume = db.prepare('UPDATE memory_ratchet SET pending_override = 0 WHERE memory_id = ? AND pending_override = 1');
  return {
    setRatchet: (memoryId, target, corrections) =>
      attempt(() => {
        upsert.run(memoryId, target, memoryId, memoryId, JSON.stringify(corrections));
      }),
    ratchetOf: (memoryId) =>
      attempt(() => {
        const row = select.get(memoryId);
        return row === undefined ? null : ratchetRow(row);
      }),
    fired: (memoryId, now) =>
      attempt(() => {
        fire.run(now, memoryId);
      }),
    overridden: (memoryId, now, why) =>
      attempt(() => {
        override.run(`${String(now)} ${why}`, memoryId);
        const row = select.get(memoryId);
        return row === undefined ? 0 : Number(row['overrides']);
      }),
    consumeOverride: (memoryId) => attempt(() => consume.run(memoryId).changes > 0),
    dropRatchet: (memoryId) =>
      attempt(() => {
        drop.run(memoryId);
      }),
  };
};
