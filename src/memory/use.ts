// Reconfirm by use (row 52, item 3). A fact used to live on only when its exact text was proposed again, and a worker
// repeating a lesson rewords it: on the owner's store not one of 61 worker facts was ever renewed (2026-10-03). Now
// the brief prints each recalled fact's id (`compile.ts cited`), and a task that passed says which ids its work stood
// on and which it found wrong. What it used lives on from that day; what it found wrong is shortened when it is a
// worker's own, and only said when it is anyone else's — a worker's word never ends a fact that outranks it
// (`curator.ts` TRUST, A1). Codex keeps the same count for its own memories: `usage_count` and `last_usage` in
// `~/.codex/memories_1.sqlite`, and the SQL in CLI 0.157.1 keeps a memory while its last use is recent and ranks by
// the count. Only that much is taken: the count and the expiry already on every row here, no new column.
import { MEMORY } from '../core/budgets.js';
import type { EventBus } from '../core/events.js';
import type { Report } from '../workers/report.js';
import { filesOf, unanchored } from './anchors.js';
import type { MemoryKind } from './kinds.js';
import { taskMemoryContext, type Memory, type Store } from './store.js';
import { memoryAppliesTo, type MemoryContext } from './store-memories.js';
import { memoryRef } from './rules.js';

/** The kinds a brief prints with an id: the card's project facts and decisions, and the task rules. Rules and
 *  feedback reach a worker through the rules file, unnumbered, so an id of theirs in a report was never shown. */
const SHOWN: ReadonlySet<MemoryKind> = new Set(['project', 'decision', 'task', 'reference']);

/** What is left of a worker's fact another task found wrong: a day, in which a task that relies on it renews it. */
const DISPUTED_MS = 86_400_000;

export type Use = { readonly repo: string; readonly source: string; readonly now: number };

/** The fact behind a cited id, when a brief of this repo and goal could have shown it: live, applicable, and
 *  of a printed kind. An id a worker made up, or one from another repo's brief, names nothing here. */
const shown = (store: Store, id: number, o: Use & MemoryContext): Memory | null => {
  const found = store.memoryById(id);
  if (!found.ok || found.value === null) return null;
  const m = found.value;
  if (!SHOWN.has(m.kind) || (m.expiresAt !== null && m.expiresAt <= o.now)) return null;
  const applies = memoryAppliesTo(m, o);
  if (!applies.ok) throw new Error(`${memoryRef(id)}: ${applies.error}`);
  return applies.value ? m : null;
};

/** Used by a task that passed: counted, and its life runs from today. A person's fact never expired and still does not. */
const renew = (store: Store, bus: EventBus, m: Memory, o: Use): void => {
  store.confirmMemory(m.id, m.expiresAt === null ? null : o.now + MEMORY.workerTtlMs);
  bus.emit({ type: 'memory.duplicate', id: m.id, text: m.text, source: o.source });
};

/** Found wrong: a worker's own fact keeps a day at most, and the files that held it up no longer do (`anchors.ts`);
 *  a scan's, the curator's or a person's stands and is said. */
export const dispute = (store: Store, bus: EventBus, m: Memory, o: Use & { readonly why: string }): void => {
  const until = m.provenance === 'worker' ? Math.min(m.expiresAt ?? Number.POSITIVE_INFINITY, o.now + DISPUTED_MS) : null;
  if (until !== null) store.setExpiry(m.id, until);
  if (until !== null && filesOf(m).length > 0) store.setTags(m.id, unanchored(m));
  bus.emit({ type: 'memory.disputed', id: m.id, text: m.text, why: o.why, source: o.source, until });
};

/** What a report's `facts_used` and `facts_wrong` do to memory. One said both used and wrong is taken as wrong:
 *  renewing a fact the same task doubts would let the doubt keep it alive. */
export const byUse = (store: Store, bus: EventBus, report: Pick<Report, 'facts_used' | 'facts_wrong'>, o: Use & { readonly taskId: string }): void => {
  const context = { ...o, ...taskMemoryContext(store, o.repo, o.taskId) };
  const wrong = new Map((report.facts_wrong ?? []).map((w) => [w.id, w.why]));
  for (const id of new Set(report.facts_used ?? [])) {
    const m = wrong.has(id) ? null : shown(store, id, context);
    if (m !== null) renew(store, bus, m, o);
  }
  for (const [id, why] of wrong) {
    const m = shown(store, id, context);
    if (m !== null) dispute(store, bus, m, { ...o, why });
  }
};
