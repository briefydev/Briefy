// What a worker's pane shows besides its calls and its words: a picture a call gave back, and output Briefy does not
// model (`workers/plainly.ts`).
import type { Stamped } from '../../core/events.js';
import type { Seen, Watched } from './live-worker.js';

const PICTURES_KEPT = 4;

/** A picture on its call (T18 row 9): kept by the call's id, the oldest let go past the cap. */
export const pictured = (w: Watched, e: Extract<Stamped, { type: 'worker.image' }>): Watched => {
  const had = Object.entries(w.images[e.taskId] ?? {});
  const kept = Object.fromEntries([...had.slice(Math.max(0, had.length + 1 - PICTURES_KEPT)), [e.id, { png: e.png, width: e.width, height: e.height }]]);
  const calls = w.calls[e.taskId];
  const marked = calls === undefined ? w.calls : { ...w.calls, [e.taskId]: calls.map((s): Seen => (s.id === e.id ? { ...s, pictured: true } : s)) };
  return { ...w, calls: marked, images: { ...w.images, [e.taskId]: kept } };
};

/** Output Briefy does not model: its kind in the verb column and what it carried after it. The same kind again straight
 *  after replaces that row, counted, so a message the CLI repeats does not fill the pane: `again` is the rows then. */
export const plainRow = (calls: readonly Seen[], e: Extract<Stamped, { type: 'worker.unmodeled' }>): { readonly row: Seen; readonly again: readonly Seen[] | null } => {
  const last = calls.at(-1)?.plain;
  const times = last?.kind === e.kind ? last.times + 1 : 1;
  const row: Seen = { at: e.at, verb: e.kind, subject: e.text.replace(/\s+/gu, ' ').trim(), fact: times === 1 ? { kind: 'none' } : { kind: 'note', text: `×${String(times)}` }, plain: { kind: e.kind, times } };
  return { row, again: times === 1 ? null : [...calls.slice(0, -1), row] };
};
