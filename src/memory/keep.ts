// One way to keep a line as memory: the chat's `remember` tool and `/import`'s lines from your CLIs
// (`harness/import-said.ts`) hand the curator a line whose kind the caller named, and answer with the curator's own ack.
import { normalise, type Curator } from './curator.js';
import { memoryRef } from './rules.js';
import { dismissed, GITHUB, IMPORTED, MEMORY_KINDS, type MemoryKind, type Provenance } from './kinds.js';
import type { Memory, Store } from './store.js';
import { keptHere } from './store-repo.js';

/** The mark the docs give a rule typed in the chat; no other opening word is taken off a fact. */
const MARK = /^remember:\s*/iu;

/** `here`: where the line holds (`kinds.ts proposalSchema`) — left out, the person's `fresh` setting places it.
 *  `why`: a decision's reason. `replaces`: the row it corrects. `provenance`: who wrote it down — left out, the person. `confidence`: how sure its writer
 *  was — left out, sure. `theirs`: the person had it kept (`kinds.ts ProposalInput`). */
type Line = { readonly text: string; readonly source: string; readonly kind: MemoryKind; readonly tags?: readonly string[]; readonly why?: string; readonly replaces?: number | undefined; readonly here?: boolean; readonly provenance?: Provenance; readonly confidence?: number; readonly theirs?: true };

/** The line as the curator is handed it, its mark dropped. `keep` says what came of it; `/import` counts it, for the
 *  many lines it keeps at once. */
export const proposeLine = (curator: Curator, o: Line): ReturnType<Curator['propose']> =>
  curator.propose({ text: o.text.replace(MARK, ''), kind: o.kind, tags: [...(o.tags ?? [])], source: o.source, ...(o.why === undefined ? {} : { why: o.why }), ...(o.replaces === undefined ? {} : { replaces: o.replaces }), ...(o.here === undefined ? {} : { here: o.here }), ...(o.provenance === undefined ? {} : { provenance: o.provenance }), ...(o.confidence === undefined ? {} : { confidence: o.confidence }), ...(o.theirs === undefined ? {} : { theirs: o.theirs }) });

/** Those rows taken off, each said by its number and words. */
export const forgetLeft = (curator: Curator, rows: readonly Memory[]): readonly string[] =>
  rows.flatMap((m) => (curator.forget(m.id, { quiet: true, by: 'briefy' }).ok ? [`  forgotten, as its file no longer says it (${memoryRef(m.id)}): ${m.text}`] : []));

/** Keep the line and say what happened, in the curator's own ack. */
export const keep = (curator: Curator, o: Line): string => {
  const r = proposeLine(curator, o);
  if (!r.ok) return `not kept: ${r.error}`;
  return r.value.kept ? r.value.ack : `already known (${memoryRef(r.value.id)})`;
};

const everyRow = (store: Pick<Store, 'byKind'>, repo: string, goalId?: string | null): readonly Memory[] =>
  MEMORY_KINDS.flatMap((kind) => {
    const rows = store.byKind(kind, repo, goalId);
    if (!rows.ok) throw rows.error;
    return rows.value;
  });

/** **What `/import` kept from these files and they no longer say**: a line edited or taken out of its file, matched by the
 *  file its row names, never by likeness. `said`: every line taught now, as `normalise` spells it, lowercase. */
export const leftTheirFiles = (store: Pick<Store, 'byKind'>, repo: string, o: { readonly files: ReadonlySet<string>; readonly said: ReadonlySet<string> }): readonly Memory[] =>
  everyRow(store, repo).filter((m) => m.source.startsWith(IMPORTED) && o.files.has(m.source.slice(IMPORTED.length)) && !o.said.has(normalise(m.text).toLowerCase()));

/** **What a person had before Briefy asked who keeps a line**, as far as its writer says it was theirs, no pull request
 *  or review taught it, and no file of this repo says it: `/import` shows these rows, and one yes to it at this machine's own terminal makes them the person's. */
export const keptBefore = (store: Pick<Store, 'byKind'>, repo: string): readonly Memory[] =>
  everyRow(store, repo).filter((m) => m.before === true && m.declaredIn?.includes(repo) !== true && (m.provenance === 'user' || m.provenance === 'chat') && !dismissed(m) && !m.source.startsWith(GITHUB));

/** **What the user's own work goes without** (`store-repo.ts toldFor`): the lines any other work of that goal, or of none,
 *  would be told. A fact or a decision a worker noted is told to no work,
 *  and a workflow is counted nowhere: its steps are read from the flows, which are told to all work. */
export const notTold = (store: Store, repo: string, goalId: string | null): readonly Memory[] => {
  const told = new Set(everyRow(keptHere(store, repo), repo, goalId).map(({ id }) => id));
  return everyRow(store, repo, goalId).filter((m) => !told.has(m.id) && m.kind !== 'workflow' && (m.provenance !== 'worker' || (m.kind !== 'project' && m.kind !== 'decision')));
};
