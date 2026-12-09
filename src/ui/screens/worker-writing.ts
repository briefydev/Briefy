// The words a worker is writing now (`worker.delta`), as the pane draws them before their sentence lands (the owner,
// 2026-10-21): a note of their own, or the note above carried on. The reducer that keeps them is `live-worker.ts wrote`.
import { joinSaid } from '../../core/sentences.js';
import { noteOf, type Seen, type WorkerInput } from './live-worker.js';
import { opensObject } from './worker-report.js';

/** What the worker is writing, as it stands: only while its task runs, and never its report being written, which
 *  lands whole as its own row (`worker-report.ts`). Null where there is nothing to draw. */
const writingRaw = (i: WorkerInput): string | null => {
  const writing = i.watched.writing?.[i.taskId];
  const task = i.tree.tasks[i.taskId];
  if (writing === undefined || (task !== undefined && task.state !== 'running') || opensObject(writing.text)) return null;
  return Object.values(i.watched.reportChunks ?? {}).some((chunk) => chunk.taskId === i.taskId) ? null : writing.text;
};

/** …as a note's words of its own. */
export const writingOf = (i: WorkerInput): string | null => {
  const raw = writingRaw(i);
  return raw === null ? null : noteOf(raw);
};

/** …and **as the note it runs on from will read once they land**: that note's words and these, joined at the seam the
 *  landing itself uses (`live-worker.ts grown`, `joinSaid`). Laid out under the note on rows of their own, a sentence
 *  that ended mid-line left the next words a row lower, and they went back up to it when their sentence landed
 *  (2026-11-27: `⏺ Accept:` over `WHEN scripts/soak.sh runs…`, then `⏺ Accept: WHEN scripts/soak.sh runs…`). */
export const writingOnto = (i: WorkerInput, note: Seen): string | null => {
  const raw = writingRaw(i);
  return raw === null || noteOf(raw) === null ? null : noteOf(joinSaid(note.subject, raw));
};
