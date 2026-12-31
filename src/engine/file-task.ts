// `+`'s dialog files a task (§5), which is two halves a tick apart: the line goes out as a task, and the tab it
// opened is bound to the id the daemon answers with.
//
// Why the tab opens **before** the answer: every orchestrator that files work — a session with a prompt, a
// board's `+`, a new workspace — puts the new thing in its list at once, with a state. Waiting for the round
// trip means pressing Enter and watching nothing happen. What the answer changes is only whether the tab keeps
// standing: a refusal closes it and says why, because a tab standing for work that was never filed is worse
// than no tab at all.
//
// **No line is kept here** (piece 10 of the cards step): the daemon files every line in its own call, and a card the
// filing raises — the git card, the size card — is answered inside that call, so its answer comes back in the same
// turn. Nothing is sent again or put back into the composer: a line stopped before its work starts stays in the
// history, where ↑ brings it back (`ui/editor.ts`).
import { randomUUID } from 'node:crypto';
import { z } from 'zod';
import { bindPending, closePending, newTab } from '../ui/cockpit-tree.js';
import type { Stamped } from '../core/events.js';
import { hashOf } from '../core/prefix.js';
import { remembered } from '../ui/editor.js';
import { DISCONNECTED, type Client } from '../ui/client.js';
import { keepLost } from './lost-line.js';
import { runTurn } from '../ui/turn-wire.js';
import type { SentLine } from '../ui/live-line.js';
import { updateDraft } from './card-line.js';
import { nowOf, type Session } from './session.js';

/** A filed task's answer **opens with the ack's own arrow** (`core/intent.ts ackOf`: `→ implement #4 · …`),
 *  including a task that was filed and parked (`parked()` is the ack and then the reason). Anything else named
 *  no task: `could not file the task: …`, `not started — …`, and — in a folder git has never seen — the offer's
 *  own outcome, either `declined on the card: …` or `… is a repo now`. Listing the refusals was the
 *  wrong way round: the two from the offer are not on it, so `+` there left a `#…` tab standing for ever with
 *  nothing said (R20 review). The tab stands for a task, so it stands only when there is one. */
const FILED = '→ ';

export type FileTask = {
  /** Send the line as a task and open its tab now. */
  readonly file: (text: string) => void;
  /** A line this window's composer sent as a turn: known as its own until that turn ends (`sentHere`). */
  readonly sent: (text: string) => void;
  /** A daemon event, read for a turn's start and end: which turn a line sent here is, and what `afterTurn` waits on. The
   *  tab is bound by its own line's answer, never by an event (row 41). */
  readonly heard: (e: Stamped) => void;
  /** **Whether a line hashed as `asked` is one this window sent** (`repo.chosen`): its turn not yet
   *  over, sent from the folder this window still stands in. True once: the line is used up by its move. The same words
   *  typed here before, or sent now by another window or the phone, are not this window's line. */
  readonly sentHere: (asked: string) => boolean;
  /** Run once the turn now on screen has ended, where this session still stands where it was asked — at once where no
   *  turn is on screen: a re-attach to a folder grown into a repo never lands mid-turn, nor in another project (item 17). */
  readonly afterTurn: (then: () => void) => void;
};

/** Whether a folder the daemon named is the one this session stands in — as the client was started, or as it
 *  attached since (§4b: a folder added from the sidebar became a repo and the client never re-attached). */
export const standsIn = (s: Session, folder: string): boolean => folder === process.cwd() || folder === s.state().attached.folder;

const turnLine = z.object({ input: z.string() });
/** `client`, each `turn.run` asked of it kept in `Extra.sent` until its turn starts (`ui/live.ts begun`) or it is
 *  answered, so a line refused or lost leaves with its call. The daemon says `turn.started` only once the turn is ready to
 *  run — its folder read, what was ahead of it done, the model chosen — and the typed line alone read as nothing happening. */
export const tellsSent = (s: Session, client: Pick<Client, 'call'>, changed: () => void): Pick<Client, 'call'> => ({
  call: async (method, params, o) => {
    const asked = method === 'turn.run' ? turnLine.safeParse(params) : null;
    if (asked?.success !== true) return client.call(method, params, o);
    const line: SentLine = { text: asked.data.input, at: nowOf(s.props) }, { folder } = s.state().attached;
    s.setExtra((x) => ({ ...x, sent: [...x.sent, line] }));
    try {
      const r = await client.call(method, params, o);
      // Kept for the folder it was sent in, whatever is on screen when the socket's death comes back.
      if (!r.ok && r.error.startsWith(DISCONNECTED)) keepLost(s, line.text, folder);
      return r;
    } finally {
      if (s.state().extra.sent.includes(line)) {
        s.setExtra((x) => ({ ...x, sent: x.sent.filter((l) => l !== line) }));
        changed();
      }
    }
  },
});

export const createFileTask = (s: Session, o: { readonly client: Client; readonly say: (text: string) => void }): FileTask => {
  /** The lines this window sent whose turns are not over: the words, the folder they were sent from, and the turn they
   *  are once it starts (`+`'s lines until their answer, which comes at their turn's end). */
  const out: { readonly text: string; readonly folder: string; turn: string | null }[] = [];
  /** At most this many: a line whose turn never started (refused on the wire) is let go with the oldest. */
  const OUT_MAX = 20;
  const sent = (text: string): void => {
    out.push({ text, folder: s.state().attached.folder, turn: null });
    if (out.length > OUT_MAX) out.shift();
  };
  /** A line's turn begun — the oldest of its words sent here with no turn yet, never another sender's — or ended. */
  const begun = (e: Extract<Stamped, { type: 'turn.started' }>): void => {
    const line = e.from === undefined ? out.find((l) => l.turn === null && l.text === e.input) : undefined;
    if (line !== undefined) line.turn = e.turnId;
  };
  const gone = (turnId: string): void => { for (const l of out.filter((x) => x.turn === turnId)) out.splice(out.indexOf(l), 1); };
  const waits: { readonly turn: string; readonly folder: string; readonly seq: number; readonly then: () => void }[] = [];
  /** A turn's end: the waits it held run where this session still stands as it stood; any other is stale and let go. */
  const over = (turnId: string): void => {
    const { attached_seq: seq, attached } = s.state();
    for (const w of [...waits]) {
      if (w.seq !== seq || w.folder !== attached.folder) waits.splice(waits.indexOf(w), 1);
      else if (w.turn === turnId) { waits.splice(waits.indexOf(w), 1); w.then(); }
    }
  };
  const file = (text: string): void => {
    const tab = `t-${randomUUID()}`;
    s.patch({ cockpit: newTab(s.state().ui.cockpit, { pending: true, id: tab }), focus: 'input' });
    // `kind: 'task'`: the box asked for a piece of work, so a line that reads like a question — "why does the
    // limiter drop" — is still the task it was typed as. A `/` line never gets this far: `fileIt` refuses it in the box.
    const { folder } = s.state().attached;
    // Kept for ↑ as the composer keeps what it sends (`editor.ts submitEditor`): the box empties as it goes, and a line
    // its card's no or a stop leaves unfiled is in the history, never nowhere.
    updateDraft(s, (e) => remembered(e, text));
    sent(text);
    const line = out.at(-1);
    // **The tab is the task this line filed**, as its own turn's answer names it (row 41): lines wait their turn in
    // the daemon now, and the first `task.created` heard while this one waited was the line ahead's. An ack that names
    // no task — a goal, planned behind its card; a line already filed — stands for no task this line filed, so the tab
    // closes and the ack is said, as a refusal is.
    void runTurn(o.client, { input: text, kind: 'task' }).then((r) => {
      if (line !== undefined && out.includes(line)) out.splice(out.indexOf(line), 1);
      const said = r.ok ? r.value.text : `rejected: ${r.error}`;
      const task = r.ok && said.startsWith(FILED) ? r.value.task : null;
      // Answered after you moved to another project: its `#…` tab went with the project you left (`attach.ts`), and
      // a tab of this one is not its to close or to bind, nor its answer this project's to hear (the review, 2026-10-01).
      // A reconnect to the same folder is no move: its tab is closed or bound as it would have been (2026-12-13: one stayed
      // on the screen as `#` for good).
      if (s.state().attached.folder !== folder) return;
      if (task !== null) {
        // The tab takes the number, its pane takes the worker, and the selection follows — which opens the diff pane
        // on it by itself.
        s.patch({ cockpit: bindPending(s.state().ui.cockpit, tab, task), selected: task });
        o.say(`#${task} queued`);
        return;
      }
      s.patch({ cockpit: closePending(s.state().ui.cockpit, tab) });
      o.say(said === '' ? 'the task was not filed' : said);
    });
  };
  return {
    file,
    sent,
    heard: (e) => {
      if (e.type === 'turn.started') begun(e);
      if (e.type === 'turn.done' || e.type === 'turn.error') { gone(e.turnId); over(e.turnId); }
    },
    sentHere: (asked) => {
      const line = out.find((l) => hashOf(l.text) === asked && l.folder === s.state().attached.folder);
      if (line === undefined) return false;
      out.splice(out.indexOf(line), 1);
      return true;
    },
    afterTurn: (then) => {
      const { screen, attached_seq: seq, attached } = s.state();
      if (screen.turn === null) then();
      else waits.push({ turn: screen.turn, folder: attached.folder, seq, then });
    },
  };
};
