// One way to keep a line as memory: the chat's `remember` tool and `/import`'s lines from your CLIs
// (`harness/import-said.ts`) hand the curator a line whose kind the caller named, and answer with the curator's own ack.
import type { Curator } from './curator.js';
import { memoryRef } from './rules.js';
import type { MemoryKind, Provenance } from './kinds.js';

/** The opener a memory line leads with, dropped before the fact is kept. `remember:` with its colon too — the
 *  router lets the colon through (`core/router.ts`), and it was kept as the first character of the fact. */
const MEMORY_PHRASE = /^(#\s*|remember:?|note that|note:|from now on|rule:)\s*(that\s+)?/iu;

/** `here`: where the line holds (`kinds.ts proposalSchema`) — left out, the person's `fresh` setting places it.
 *  `provenance`: who wrote it down — left out, the person. `confidence`: how sure its writer was — left out, sure. */
type Line = { readonly text: string; readonly source: string; readonly kind: MemoryKind; readonly tags?: readonly string[]; readonly here?: boolean; readonly provenance?: Provenance; readonly confidence?: number };

/** What the source of a fact `/import` kept opens with, before the file it was read from (task row 52): the room says
 *  no memo of its own for one (`ui/forms.ts`), and the brief ranks it below what you said yourself (`compile.ts`). */
export const IMPORTED = 'import:';

/** The line as the curator is handed it, its opener dropped. `keep` says what came of it; `/import` counts it, for the
 *  many lines it keeps at once. */
export const proposeLine = (curator: Curator, o: Line): ReturnType<Curator['propose']> =>
  curator.propose({ text: o.text.replace(MEMORY_PHRASE, ''), kind: o.kind, tags: [...(o.tags ?? [])], source: o.source, ...(o.here === undefined ? {} : { here: o.here }), ...(o.provenance === undefined ? {} : { provenance: o.provenance }), ...(o.confidence === undefined ? {} : { confidence: o.confidence }) });

/** Keep the line and say what happened, in the curator's own ack. */
export const keep = (curator: Curator, o: Line): string => {
  const r = proposeLine(curator, o);
  if (!r.ok) return `not kept: ${r.error}`;
  return r.value.kept ? r.value.ack : `already known (${memoryRef(r.value.id)})`;
};
