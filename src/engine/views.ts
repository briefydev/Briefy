// What a `Command` that opens or moves a *view* actually does (R25). `commands.ts` owns the table of command
// kinds; this owns the half of it that reaches the session, the socket and the terminal — the transcript's
// scroll, the front picker, the plan editor, a sign-in, a repo switch, a sidebar row's menu, the folder browser.
//
// It is one object with a lot of dependencies on purpose: they are the client's own verbs, built once per key
// and passed whole, so `loop.ts` stays the loop and this stays the wiring.
import { expandPastes, reduceEditor, submitEditor, type Editor } from '../ui/editor.js';
import { editDraft } from '../ui/draft-edit.js';
import { openCheckout, openPicture } from './open-in.js';
import { paths } from '../core/paths.js';
import { openPlan } from '../ui/plan-open.js';
import { signIn } from '../ui/sign-in.js';
import { reduceTranscript } from '../ui/transcript.js';
import type { ApplyInput } from '../ui/commands.js';
import type { Client, There } from '../ui/client.js';
import type { Reviewer } from '../ui/review-actions.js';
import type { Tell } from '../ui/live.js';
import type { Role } from '../core/roles.js';
import { handedThere, type Handed, type Program } from '../ui/handover.js';
import type { Session } from './session.js';
import { updateLine } from './card-line.js';
import { pressHovered } from './presses.js';
import { copyText, jumpTurn, selectedText } from './select.js';
import { openSwitch } from './switch-form.js';
import { chatsAsked } from './chats-open.js';
import { lineFromBox, openLine } from './line-box.js';
import { keepTyped } from './settings-keep.js';
import { headlessHere, signInRoom } from './room-sign-in.js';
import { goToRoom } from './room-open.js';
import type { KeyFlags } from '../ui/key-flags.js';
import { reviewFull } from '../ui/screens/frame.js';
import { clampBack } from '../ui/screens/scroll.js';
import { askedNow } from '../ui/waiting.js';

/** One row of the transcript's own chrome: the header it keeps above the lines. */
const TRANSCRIPT_CHROME = 1;

/** Page within the review's actual body, keeping its header and actions on screen. */
const scrollReview = (s: Session, key: KeyFlags): boolean => {
  if (!key.pageUp && !key.pageDown && !key.home && !key.end) return false;
  const review = s.state().review;
  if (review === null) return true;
  const { room } = reviewFull(s.frame(), review);
  const step = Math.max(1, room.shown - 1);
  const next = key.home ? 0 : key.end ? room.total : (room.from ?? 0) + (key.pageUp ? -step : step);
  s.set({ review: { ...review, top: clampBack(next, room) } });
  return true;
};

/** The two the loop already has in the right shape are taken from the table itself rather than written out
 *  again: one declaration, and no chance of the two drifting. */
export type ViewDeps = {
  readonly session: Session;
  readonly client: Client;
  readonly io: Handed;
  /** Bytes to the terminal: the clipboard sequence a copy sends (T18 row 7). */
  readonly write: (bytes: string) => void;
  readonly say: Tell;
  readonly pick: (index: number, role: Role) => Promise<void>;
  readonly reviewer: Reviewer;
  readonly update: (f: (e: Editor) => Editor) => void;
  readonly switchRepo: (path: string) => Promise<void>;
  /** The daemon's machine where it is another (`briefy --host`): the plan, a sign-in and a checkout are there. */
  readonly there?: There;
  /** The bar's attach word (`loop.ts attachWord`): `^Q` while a terminal is yours, `^A a` while none is. */
  readonly attach: () => void;
  /** A frame is due: what a view fetched has landed (task row 116). */
  readonly changed: () => void;
} & Pick<ApplyInput['view'], 'rowMenu' | 'boardMenu' | 'menuAct' | 'browse' | 'fileTask' | 'openRoom' | 'switchTask' | 'scrollModal' | 'runLine' | 'tour' | 'pastePicture'>;

export const viewActions = (d: ViewDeps): ApplyInput['view'] => {
  const s = d.session;
  return {
    runLine: d.runLine,
    pastePicture: d.pastePicture,
    tour: d.tour,
    transcript: (k) => {
      const st = s.state();
      const derived = s.derived();
      s.set({ transcript: reduceTranscript(st.transcript, { lines: st.paged ?? derived.wrapped, rows: st.size.rows - TRANSCRIPT_CHROME, prompts: derived.prompts }, k) });
    },
    // **The picker stays open** once a front has been chosen (§6): picking a model for a role and having the
    // dialog vanish leaves the saved state visible only on reopening, which reads as "it did not save". The bar
    // goes back to `-1` so it and the `✓` both follow the row the daemon's refetched list now names, and
    // `pickFor` stays where it was, so three roles can be picked in a row. Esc closes. The first-run picker
    // exists to choose the front and still closes on its pick.
    pick: (index, role) => {
      s.patch({ pickQuery: null });
      const first = s.state().extra.fronts?.chosen !== true;
      s.patch(first ? { picking: false, pick: -1, pickFor: 0 } : { pick: -1 });
      // **The line typed at the first-run picker goes once its answer is in** (walk 7, 2026-11-29: the first line in a
      // new folder opened "Choose who answers", Enter chose, and the line was gone): its letters wait in the draft
      // (`keymap-stack.ts`), and the pick, saved, sends them — unless you changed the draft meanwhile. Sent as Enter
      // sends a line (`submitEditor`), so it is in the history for ↑: emptied by hand, a line a stop left was gone.
      const draft = first ? s.state().editor.text : '';
      void d.pick(index, role).then(() => {
        if (draft.trim() === '' || s.state().editor.text !== draft) return;
        const sent = submitEditor(s.state().editor);
        s.set({ editor: sent.editor });
        if (sent.text !== null) d.runLine(sent.text);
      });
    },
    pressHovered: () => {
      pressHovered(s, { copy: (text) => { copyText(text, { write: d.write, platform: process.platform }); }, attach: d.attach, run: d.runLine, picture: (png) => { openPicture(png, { home: paths.home, say: d.say, platform: process.platform, env: process.env }); } });
    },
    jumpTurn: (taskId, turn) => {
      jumpTurn(s, taskId, turn);
    },
    // `y`: the selection to the clipboard, silently, and let go.
    copySelection: () => {
      const text = selectedText(s);
      if (text === '') return;
      copyText(text, { write: d.write, platform: process.platform });
      s.patch({ selection: null });
    },
    unqueue: () => {
      const last = s.state().extra.queue.at(-1);
      if (last === undefined) return;
      s.setExtra((x) => ({ ...x, queue: x.queue.slice(0, -1) }));
      // The answer in flight may hold it for its next round (`lines.ts queue`): taken back there too.
      void d.client.call('turn.unsteer', { input: last.text });
      d.update((e) => reduceEditor(e, { type: 'set', text: last.text }));
    },
    sendNow: () => { s.setExtra((x) => ({ ...x, queue: askedNow(x.queue) })); },
    editPlan: () => {
      const goalId = s.derived().question?.goalId;
      void openPlan({ ...(goalId === undefined ? {} : { goalId }), client: d.client, say: d.say, io: d.io, env: process.env, ...(d.there === undefined ? {} : { there: d.there }) });
    },
    // `^E` (T19 row 3): the draft in your editor, and back into the composer as you saved it.
    editDraft: () => {
      const { aside } = s.state();
      void editDraft({ io: d.io, say: d.say, env: process.env }, expandPastes(s.state().editor)).then((saved) => {
        if (saved !== null) updateLine(s, aside, (e) => reduceEditor(e, { type: 'set', text: saved }));
      });
    },
    // `^A o` (plan step 2b): the worker's checkout in the editor you are in.
    openCheckout: (taskId: string) => {
      void openCheckout({ client: d.client, io: d.io, say: d.say, env: process.env, platform: process.platform, ...(d.there === undefined ? {} : { there: d.there }) }, taskId);
    },
    // A vendor's sign-in runs where its daemon runs: a login made here would sit on the wrong machine.
    signIn: (candidate: string, program: Program) => {
      void signIn({ client: d.client, say: d.say, io: handedThere(d.io, d.there) }, candidate, program);
    },
    // The same login a room's opening runs, where the room's CLI showed its login screen anyway (`room-sign-in.ts`).
    roomSignIn: (taskId: string) => {
      void signInRoom(s, { io: handedThere(d.io, d.there), headless: headlessHere(process.env, { remote: d.there !== undefined }), say: d.say }, taskId);
    },
    dismissLogin: () => {
      s.dispatch({ type: 'local.login.dismiss' });
    },
    attachRepo: (index: number) => {
      void d.switchRepo(s.repos()[index]?.repo ?? '');
    },
    review: (taskId: string) => {
      void d.reviewer.open(taskId);
    },
    reviewKey: (input: string, key: KeyFlags) => {
      if (!scrollReview(s, key)) void d.reviewer.onKey(input, key);
    },
    rowMenu: d.rowMenu,
    boardMenu: d.boardMenu,
    menuAct: d.menuAct,
    browse: d.browse,
    fileTask: d.fileTask,
    openRoom: d.openRoom,
    goRoom: (taskId) => {
      goToRoom(s, d.attach, taskId);
    },
    openSwitch: (taskId) => {
      openSwitch(s, taskId, d.changed);
    },
    switchTask: d.switchTask,
    chats: (ask) => {
      chatsAsked(s, { say: d.say, changed: d.changed }, ask);
    },
    openLine: (box) => {
      openLine(s, box);
    },
    lineBox: (box, text) => {
      lineFromBox(s, { say: d.say, runLine: d.runLine }, box, text);
    },
    settingsKeep: (row, keep) => {
      keepTyped(s, d.say, row, keep);
    },
    scrollModal: d.scrollModal,
  };
};
