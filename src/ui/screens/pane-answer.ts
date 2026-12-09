// **A finished task reads as its answer** (the owner, 2026-10-22, after Agent Manager's reader — an exchange is the ask,
// the work and the answer): the brief's band, the worker's own answer — its closing report, or where it gave none its last
// words — and everything it did folded to one line under that, `▸ 42 calls`, which a press or `ctrl+o`
// opens to the rows a running task shows. A task still running keeps its live rows (`stream-pane.ts`).
import { plural } from '../../core/words.js';
import { build } from '../paint/lay.js';
import { owned, type Row } from '../paint/model.js';
import type { Call } from './chat.js';
import type { Seen } from './live-worker.js';
import { GLYPHS } from './parts.js';
import { isCall } from './worker-thinking.js';

/** Where the answer is in the timeline: the report's row, else the worker's last words; -1 where it said nothing. */
export const answerAt = (seen: readonly Seen[], calls: readonly Call[]): number => {
  const report = calls.findIndex((call) => call.done !== undefined);
  return report >= 0 ? report : seen.findLastIndex((s) => s.verb === '' && s.thought === undefined && s.id === undefined && s.subject.trim() !== '');
};

/** The answer as a call the done card draws: the report's own, or the last words made its summary. */
export const answerCall = (seen: readonly Seen[], calls: readonly Call[], at: number, o: { readonly span: string; readonly word: string; readonly taskId: string; readonly open: boolean }): Call => {
  const call = calls[at];
  if (call?.done !== undefined) return call;
  const words = at < 0 ? '' : (seen[at]?.subject ?? '').trim();
  return { verb: '', subject: [], fact: { kind: 'none' }, done: { report: { summary: words, changes: [], decisions: [] }, id: `answer:${o.taskId}`, open: o.open, span: o.span, word: o.word } };
};

/** `▸ 42 calls` — the work under the answer, folded, at the row's start; `▾` once open. **What the card over it says
 *  is not said again** (2026-11-27: a finished pane read `Done in 0m16s · 2 files`, `6 calls · 2 files · 0m16s`,
 *  `done · 0m16s`): how long it took is the card's head, always, and the files are too wherever its report counted
 *  them — `files` is whether they are still this row's to say. */
export const workRow = (seen: readonly Seen[], o: { readonly open: boolean; readonly files: boolean }): Row => {
  const calls = seen.filter(isCall).length;
  const files = o.files ? new Set(seen.flatMap((s) => (s.edit === undefined ? [] : [s.edit.file]))).size : 0;
  const said = [plural(calls, 'call'), ...(files === 0 ? [] : [plural(files, 'file')])].join(' · ');
  return owned(build('base').put('t3', `${o.open ? GLYPHS.open : GLYPHS.fold} `).put('t3', said).row(), { kind: 'call', id: WORK, open: o.open, next: !o.open });
};

/** The fold the work line is kept under, beside the calls' own: `task:work`. */
export const WORK = 'work';
