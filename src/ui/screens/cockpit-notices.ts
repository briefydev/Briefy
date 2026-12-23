// **What the corner says** (`dock-above.ts` stacks it): the client's own lines for as long as each stands, and what a room
// did while you were away.
import { UI } from '../../core/budgets.js';
import { trayUp } from '../modal-stack.js';
import { clockDue } from '../paint/living.js';
import type { Toast } from './dialog.js';
import { counted } from './dock-above.js';
import type { FrameInput } from './frame.js';

/** What just happened, over content in its corner (§0's toast, `dock-above.ts`).
 *  `extra.outcomes` has carried this since the floor — it was the dock's chip — and the cockpit drew nothing at
 *  all for it: every `say` went into the transcript and scrolled away, so an action taken from a dialog or the
 *  pointer had no acknowledgement. It was herdr's card in the corner until row 10 (the owner, 2026-09-16).
 *
 *  The dot's colour is the news, and so is the word in the message: a refusal wears `✕` whatever your
 *  terminal can show (`dialog.ts toastRows`). **Each toast keeps its own clock** (§B7): two things a second apart are two rows, the
 *  first goes when its own `UI.toastMs` is up and the second stays, and the stack never grows past three —
 *  a wall of them is a log, not feedback. */
const TOAST_MAX = 3;

const toastOf = (out: { readonly text: string; readonly undo: string; readonly note?: Toast['note']; readonly fault?: Toast['fault'] }): Toast => {
  const note: Toast['note'] = out.note ?? (out.text.startsWith('rejected:') ? 'fail' : out.undo === '' ? 'info' : 'ok');
  // A failure keeps every line: its card reads why out of all of them (a vendor's reason is on its last, row 117).
  if (note === 'fail') return { text: out.text, note, ...(out.fault === undefined ? {} : { fault: out.fault }) };
  const [head = '', ...rest] = out.text.split('\n');
  const body = out.undo === '' ? rest.join(' ') : `${rest.join(' ')}${rest.length === 0 ? '' : ' · '}^Z undoes ${out.undo}`;
  return { text: head, note, ...(body === '' ? {} : { body }) };
};

// The same words said again while they stand are one toast, counted (`dock-above.ts counted`).
export const toastsOf = (f: FrameInput): readonly Toast[] => {
  // A card on the screen says it itself, and one answered has nothing left to say.
  const said = new Set(f.conversation.screen.questions.map((q) => q.questionId));
  if (trayUp(f) && f.question !== null) said.delete(f.question.questionId);
  const standing = f.extra.outcomes.filter((out) => f.live.now - out.at < UI.toastMs && (out.card === undefined || said.has(out.card)));
  // Each one standing says when it goes (`living.ts clockDue`): an idle frame is kept only until then (S167).
  for (const out of standing) clockDue(out.at + UI.toastMs);
  return [...awayOf(f), ...counted(standing).slice(-TOAST_MAX).map((out) => ({ ...toastOf(out), ...(out.times === undefined ? {} : { times: out.times }) }))];
};

/** What the room whose keys you hold did while you were away (rooms task row 6): its three lines, above the composer
 *  and never over its screen, until your first key there. */
const awayOf = (f: FrameInput): readonly Toast[] => {
  const away = f.ui.away ?? null;
  return away === null || f.ui.focus !== 'pty' || away.taskId !== f.ui.attached ? [] : away.lines.map((text) => ({ text, note: 'info' }));
};
