// One way to keep a line as memory: the chat's `remember` tool and `/import`'s lines from your CLIs
// (`harness/import-said.ts`) hand the curator a line whose kind the caller named, and answer with the curator's own ack.
import type { Curator } from './curator.js';
import { memoryRef } from './rules.js';
import type { MemoryKind, Provenance } from './kinds.js';

/** The mark the docs give a rule typed in the chat; no other opening word is taken off a fact. */
const MARK = /^remember:\s*/iu;

/** `here`: where the line holds (`kinds.ts proposalSchema`) — left out, the person's `fresh` setting places it.
 *  `why`: a decision's reason. `provenance`: who wrote it down — left out, the person. `confidence`: how sure its writer
 *  was — left out, sure. */
type Line = { readonly text: string; readonly source: string; readonly kind: MemoryKind; readonly tags?: readonly string[]; readonly why?: string; readonly here?: boolean; readonly provenance?: Provenance; readonly confidence?: number };

/** What the source of a fact `/import` kept opens with, before the file it was read from (task row 52): the room says
 *  no memo of its own for one (`ui/forms.ts`), and the brief ranks it below what you said yourself (`compile.ts`). */
export const IMPORTED = 'import:';

/** The line as the curator is handed it, its mark dropped. `keep` says what came of it; `/import` counts it, for the
 *  many lines it keeps at once. */
export const proposeLine = (curator: Curator, o: Line): ReturnType<Curator['propose']> =>
  curator.propose({ text: o.text.replace(MARK, ''), kind: o.kind, tags: [...(o.tags ?? [])], source: o.source, ...(o.why === undefined ? {} : { why: o.why }), ...(o.here === undefined ? {} : { here: o.here }), ...(o.provenance === undefined ? {} : { provenance: o.provenance }), ...(o.confidence === undefined ? {} : { confidence: o.confidence }) });

/** Keep the line and say what happened, in the curator's own ack. */
export const keep = (curator: Curator, o: Line): string => {
  const r = proposeLine(curator, o);
  if (!r.ok) return `not kept: ${r.error}`;
  return r.value.kept ? r.value.ack : `already known (${memoryRef(r.value.id)})`;
};
