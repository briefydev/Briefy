// **The line the person typed, where their task was filed from one** (2026-11-29; `delegated.ts typedBy`). The chat's
// hand-over is its own reading: a task, done-when and limits it wrote. That reading was all a worker and its reviewer
// had: a person's 48 typed words became a 409-word brief with a title, a clip order and a speed they never said, and each
// guess was judged as the owner's. A goal has kept its owner's words whole since S97 (`answers.ts goalWord`); a task of
// its own kept none. So the line rides the task's own filing event, and is read back here for every brief and review
// that reads the owner's word (`answers.ts ownersWord`).
import type { Store } from '../memory/store.js';

/** How the typed line is said above a task filed from it — said to the chat, as it was: "you typed" told its worker it had said "do not edit it yourself", which it obeyed (2026-12-12) — and what the task under it is beside it. */
const FILED_FROM = 'When this task was filed, the owner typed this to Briefy’s chat:';
const FILED_NOTE = 'The chat, which had read the conversation before it, wrote the task below from that line for a worker. Where the task goes against the line, the line wins. What the line asks beyond the task is other work, not this task’s.';

/** Whole, as a goal's words are, since it is the request itself. Read off the filing event of this row, never a second
 *  record (R7), and never one an older task of the same number left; left out where it looks like a secret (`secret`),
 *  because the owner's word is repeated into every later brief and review. '' for a task nobody typed a line for. */
export const filedWord = (store: Pick<Store, 'events' | 'task'>, taskId: string, o: { readonly limit: number; readonly secret: (text: string) => boolean }): string => {
  const task = store.task(taskId);
  if (!task.ok) throw task.error;
  const row = task.value;
  if (row === null) return '';
  const rows = store.events(taskId, o.limit, ['task.created']);
  if (!rows.ok) throw rows.error;
  const created = rows.value.find((e) => e.type === 'task.created' && e.at >= row.at);
  const typed = created?.type === 'task.created' ? (created.owner ?? '').trim() : '';
  return typed === '' || o.secret(typed) ? '' : `${FILED_FROM}\n${typed}\n${FILED_NOTE}`;
};
