// Memory you can read (A7, pain 3): what Briefy is keeping for you, where each fact came from, how sure it is and
// when it expires — the same rows the briefs are compiled from, in the order they were learned.
import type { Memory, Store } from './store.js';
import { filesOf } from './anchors.js';
import type { Compiled } from './compile.js';
import { plural } from '../core/words.js';
import { DECISION_SHAPE, KIND_HELP, type MemoryKind } from './kinds.js';
import { memoryRef } from './rules.js';
import { newerNote, newerOf } from './newer.js';
import { memoryScopeOf } from './store-memories.js';

export type MemoryFilter = { readonly kind?: MemoryKind; readonly repo?: string };

const KINDS: readonly MemoryKind[] = ['rule', 'feedback', 'user', 'project', 'decision', 'reference', 'task', 'workflow'];

/** Every fact this repo sees, by kind; one kind when you ask for one. */
export const listMemories = (store: Store, filter: MemoryFilter = {}): readonly Memory[] => {
  const kinds = filter.kind === undefined ? KINDS : [filter.kind];
  return kinds.flatMap((kind) => {
    const rows = store.byKind(kind, filter.repo);
    return rows.ok ? [...rows.value] : [];
  });
};

const DAY_MS = 86_400_000;
const PERCENT = 100;

const expiry = (m: Memory, now: number): string => {
  // A worker's fact tied to the files its task changed is kept only until one of them changes (row 52).
  if (m.expiresAt === null) return filesOf(m).length === 0 ? 'kept' : `until ${filesOf(m).join(', ')} changes`;
  const days = Math.max(0, Math.round((m.expiresAt - now) / DAY_MS));
  return `expires in ${String(days)}d`;
};

const scopeOf = (m: Memory): string => {
  const scope = memoryScopeOf(m);
  if (!scope.ok) return `scope error: ${scope.error}`;
  if (scope.value.kind === 'goal') return `goal ${scope.value.goalId}${scope.value.repo === null ? '' : ' in this repo'}`;
  return scope.value.kind === 'global' ? 'everywhere' : 'this repo';
};

/** One line per fact: id, kind, the fact, its source, expiry and where it holds; on a fact a later one says otherwise,
 *  which, so `/forget` can settle it. */
export const memoryLines = (rows: readonly Memory[], now: number): readonly string[] => {
  const newer = newerOf(rows);
  return rows.map((m) => {
    const why = m.why === '' ? '' : ` — why: ${m.why}`;
    const sure = m.provenance === 'user' ? '' : ` · ${String(Math.round(m.confidence * PERCENT))}% sure`;
    const n = newer.get(m.id);
    const later = n === undefined ? '' : ` · ${newerNote(n, { cite: memoryRef })}`;
    return `${memoryRef(m.id)} ${m.kind}: ${m.text}${why} · from ${m.source} (${m.provenance})${sure} · ${expiry(m, now)} · ${scopeOf(m)}${later}`;
  });
};

/** The day a fact was filed, as the ledger dates it. */
const dayOf = (at: number): string => new Date(at).toISOString().slice(0, 'YYYY-MM-DD'.length);

/** **The repo's ledger** (T27): every decision with its numbers, newest first — `m12 pitch 3 over pitch 2 —
 *  because pitch 2 fails 22 of 27 captures… · 2026-09-17`. The reviewer is shown the same rows (`harness/review-state.ts`),
 *  so what `/decisions` prints and what a revert is refused on are one list (R7). */
export const ledgerLines = (rows: readonly Memory[]): readonly string[] =>
  [...rows].sort((a, b) => b.id - a.id).map((m) => `${memoryRef(m.id)} ${m.text} — because ${m.why} · ${dayOf(m.at)}`);

/** `/decisions`' first block: the ledger, or the one line that says how to start one. */
export const ledgerText = (store: Store, repo: string): string => {
  const lines = ledgerLines(listMemories(store, { kind: 'decision', repo }));
  return lines.length === 0 ? `nothing decided with numbers yet · remember one as "${DECISION_SHAPE}"` : ['decided in this repo, newest first:', ...lines].join('\n');
};

/** The segments whose losses `/memory` names, each as one of its lines is called. */
const CAPPED: readonly (readonly [string, string])[] = [
  ['rules', 'rule'],
  ['feedback', 'feedback line'],
];

/** **What never reaches a worker, by name** (A3): the rules past their cap and, since row 53, the feedback — an import
 *  of sixty notes left ten of them out of every brief, and `/memory` said so of rules alone. Read off the compile the
 *  brief is made from, so `/memory` and the worker cannot disagree about what reached it. */
export const overCapLines = (dropped: Compiled['dropped']): readonly string[] =>
  CAPPED.flatMap(([segment, one]) => {
    const lost = dropped[segment] ?? [];
    return lost.length === 0 ? [] : [`⚠ ${plural(lost.length, one)} over the brief cap — never sent to a worker: ${lost.join(' · ')}`];
  });

/** What `/memory` prints when nothing is kept yet: the kinds, so the developer knows what can be. */
export const memoryHelp = (): string => KINDS.map((k) => `${k}: ${KIND_HELP[k]}`).join(' · ');

export const asKind = (text: string): MemoryKind | null => KINDS.find((k) => k === text) ?? null;

/** The line under `/memory` that says which facts the chat does not read while it runs as the person, and why. */
export const notReadLines = (rows: readonly Pick<Memory, 'id' | 'owner'>[]): readonly string[] => {
  const others = rows.filter((m) => m.owner !== true).map((m) => memoryRef(m.id));
  return others.length === 0 ? [] : [`not read while the chat runs as you, because you did not keep ${others.length === 1 ? 'it' : 'them'} from a terminal on this machine: ${others.join(', ')}`];
};
