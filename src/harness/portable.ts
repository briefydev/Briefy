// Memory that travels (M15.3): what Briefy has kept for you, as one JSONL file you can carry to a second
// machine — and, on the other side, proposed back through the curator, so what is already there is not doubled
// and what is new is kept with the provenance it had. Nothing else is in the file: no tasks, no events, no
// grants — those belong to the machine that made them.
import { z } from 'zod';
import type { EventBus } from '../core/events.js';
import { attempt, err, ok, type Result } from '../core/result.js';
import { createCurator } from '../memory/curator.js';
import { memoryKind } from '../memory/kinds.js';
import type { Store } from '../memory/store.js';
import { listMemories } from '../memory/view.js';

const line = z.object({
  kind: memoryKind,
  text: z.string().min(1),
  tags: z.array(z.string()).default([]),
  source: z.string().default('import'),
  provenance: z.enum(['user', 'worker', 'scan', 'curator']).default('user'),
  confidence: z.number().min(0).max(1).default(1),
  repo: z.string().nullable().default(null),
  why: z.string().default(''),
});

export type Portable = z.infer<typeof line>;

/** Every memory the store holds, one JSON object per line, newest last. */
export const exportMemories = (store: Store): string =>
  listMemories(store)
    .map((m): Portable => ({ kind: m.kind, text: m.text, tags: [...m.tags], source: m.source, provenance: m.provenance, confidence: m.confidence, repo: m.repo, why: m.why }))
    .map((p) => JSON.stringify(p))
    .join('\n')
    .concat('\n');

/** `refused`: each row the curator turned away, with why — said, never the import's end (R20 review of row 53: one stopped
 *  the import where it stood, the rows after it never read). */
export type Imported = { readonly kept: number; readonly skipped: number; readonly bad: number; readonly refused: readonly string[] };

/** Each line proposed through a curator for its repo: duplicates are skipped by the curator's own rule, a line
 *  that is not a memory is counted and reported, never guessed at. */
export const importMemories = (store: Store, bus: EventBus, text: string): Result<Imported, string> => {
  const curators = new Map<string, ReturnType<typeof createCurator>>();
  const curatorFor = (repo: string | null): ReturnType<typeof createCurator> => {
    const key = repo ?? '';
    const existing = curators.get(key);
    if (existing) return existing;
    const made = createCurator(store, bus, key);
    curators.set(key, made);
    return made;
  };
  let kept = 0;
  let skipped = 0;
  let bad = 0;
  const refused: string[] = [];
  for (const raw of text.split('\n').filter((l) => l.trim() !== '')) {
    const json = attempt((): unknown => JSON.parse(raw));
    const parsed = json.ok ? line.safeParse(json.value) : null;
    if (parsed?.success !== true) {
      bad += 1;
      continue;
    }
    const p = parsed.data;
    // A row that was one repo's stays that repo's whatever its kind (row 53): a line `/import` kept for one repo came
    // back on the second machine as every repo's, its kind's default.
    const proposed = curatorFor(p.repo).propose({ text: p.text, kind: p.kind, tags: p.tags, source: p.source, provenance: p.provenance, confidence: p.confidence, here: p.repo !== null, ...(p.why === '' ? {} : { why: p.why }) });
    if (!proposed.ok) refused.push(`${p.text} — ${proposed.error}`);
    else if (proposed.value.kept) kept += 1;
    else skipped += 1;
  }
  return ok({ kept, skipped, bad, refused });
};

/** `memory.import` on the daemon's socket (scale step 4, one writer): `briefy memory import` while a daemon runs hands
 *  it the file's text, and the daemon, the store's one writer, imports it. */
export const importedBy = (store: Store, bus: EventBus, params: unknown): Result<Imported, string> => {
  const asked = z.object({ text: z.string() }).safeParse(params);
  return asked.success ? importMemories(store, bus, asked.data.text) : err('memory.import needs {text}');
};
