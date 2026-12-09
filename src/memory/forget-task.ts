// **What a dropped task decided goes with it** (play-test, 2026-09-30). A worker cut from the wrong base kept two
// decisions about code that never landed — "no coupons.json format exists", "unknown codes are silently skipped" —
// and every later brief in the repo would have carried them for fourteen days. Its decisions were about its own
// diff, so `/drop` takes them back; its lessons were about the machine and the repo's tooling, and the rows stay —
// shown only as uncertain candidates while their captured basis stands (`lesson.ts standingBasis`).
//
// **…and what it corrected comes back** (task row 76; after Oracle Agent Memory, where a memory another supersedes is
// kept, hidden, and valid again the moment the link to it goes). A decision that corrected an older one took its row
// (`curator.ts`: a near-duplicate is replaced), so taking that decision back left nothing where the older one had
// stood: a later task said "auth tokens are no longer kept in redis…" over an earlier one's "…kept in redis…", its
// merge was undone, and the repo had no decision about it at all (proven on dev, 2026-10-06). The row a write
// replaced rides its `memory.written` on the event log, whole; it is put back as it was — its words, source, trust,
// day and the life it had left — unless it has run out, says the same as a row kept since, or was this task's own.
import type { EventBus, Stamped } from '../core/events.js';
import type { Replaced } from './rules.js';
import type { Memory, Store } from './store.js';

/** How far back the writes are read: newest first, far past any one task's — a cap, not a window. */
const WRITES_READ = 20_000;

type Deps = { readonly store: Store; readonly bus: EventBus };
export type TakenBack = { readonly forgot: number; readonly back: number };

/** The rows the write of `m` replaced, as the log kept them. The newest write of that id **with those words**: FTS5
 *  reuses ids, so the id alone can name the write of a row long gone. */
const replacedBy = (writes: readonly Stamped[], m: Memory): readonly Replaced[] => {
  const write = writes.find((e) => e.type === 'memory.written' && e.id === m.id && e.text === m.text);
  return write?.type === 'memory.written' ? write.replaced : [];
};

/** Whether a live row of that kind, where it held, already says it. */
const stillSaid = (store: Store, r: Replaced & { readonly was: NonNullable<Replaced['was']> }): boolean => {
  const rows = store.byKind(r.was.kind, r.was.repo ?? '');
  return rows.ok && rows.value.some((m) => m.text.toLowerCase() === r.text.toLowerCase());
};

type Back = { readonly source: string; readonly now: number };

/** Whether a replaced row comes back: one the log kept whole, not this task's own, with life left, said by no row since. */
const comesBack = (store: Store, r: Replaced, o: Back): r is Replaced & { readonly was: NonNullable<Replaced['was']> } =>
  r.was !== undefined && r.was.source !== o.source && (r.was.expiresAt === null || r.was.expiresAt > o.now) && !stillSaid(store, { ...r, was: r.was });

/** Puts one replaced row back as it was, and says so; false where it should not come back. */
const restore = (d: Deps, r: Replaced, o: Back): boolean => {
  if (!comesBack(d.store, r, o)) return false;
  const was = r.was;
  const scope = was.repo === null ? {} : { repo: was.repo, here: true };
  const kept = d.store.insertMemory({ text: r.text, kind: was.kind, tags: was.tags, source: was.source, provenance: was.provenance, confidence: was.confidence, expiresAt: was.expiresAt, why: was.why, at: r.at, ...scope });
  if (!kept.ok) return false;
  d.bus.emit({ type: 'memory.written', id: kept.value, kind: was.kind, text: r.text, source: was.source, supersedes: null, replaced: [], held: null, back: true });
  return true;
};

/** Forgets the decisions a worker of this task taught, and puts back what they had corrected; says how many each. */
export const forgetTaught = (d: Deps, taskId: string): TakenBack => {
  const decided = d.store.byKind('decision');
  if (!decided.ok) return { forgot: 0, back: 0 };
  const source = `task:${taskId}`;
  const gone = decided.value.filter((m) => m.provenance === 'worker' && m.source === source && d.store.deleteMemory(m.id).ok);
  if (gone.length === 0) return { forgot: 0, back: 0 };
  const writes = d.store.recent(['memory.written'], WRITES_READ);
  const o = { source, now: Date.now() };
  let back = 0;
  for (const r of gone.flatMap((m) => replacedBy(writes.ok ? writes.value : [], m))) if (restore(d, r, o)) back += 1;
  return { forgot: gone.length, back };
};

/** "put back the decision it had replaced": nothing where nothing came back. */
export const putBackLine = (back: number): string => (back === 0 ? '' : `put back the ${back === 1 ? 'decision' : `${String(back)} decisions`} it had replaced`);
