// What a submitted line does (UITodo WP-B5; M17 17.3): the router says where it goes — a word to a worker, an
// answer to a card, a repo switch, the queue, a turn — and this runs it. A `!` line is a turn like any other: the
// front runs it as you and its output lands in the conversation, whatever task is selected (task row 89).
import { reduceEditor, remembered } from '../ui/editor.js';
import { routeLine, type LineRoute } from '../ui/derive.js';
import { noted } from '../ui/complete.js';
import { asking } from '../ui/review.js';
import { KEY } from '../ui/keys.js';
import { updateDraft } from './card-line.js';
import { nowOf, type Session } from './session.js';
import { addressOf } from '../ui/breakpoint.js';
import { addressedCard } from '../ui/card-model.js';
import { openAgents, openForm, openFromForm, openRoomOn, type RoomDeps } from './room-open.js';
import { switchFromForm } from './switch-form.js';
import { openChats } from './chats-open.js';
import type { SwitchAsk } from '../ui/new-form.js';
import { headlessHere, signInChatgpt } from './room-sign-in.js';
import type { RoomPick } from '../core/rpc.js';
import { handedThere, type Handed } from '../ui/handover.js';
import type { There } from '../ui/client.js';
import { openCommandFlow } from './command-flow.js';
import { keysIn } from '../providers/key-in-line.js';
import { FAILED, type Tell } from '../ui/live.js';
import { answered, isWords, waitingLine, type Waiting } from '../ui/waiting.js';

/** `tell #60 ` — the address the router read, cut off the words that go to the worker. It is written here
 *  rather than returned by `routeLine` because the route says *where*, and this is *what* (R7: the router owns
 *  the destination, the runner owns the payload). */
const TELL_HEAD = /^tell\s+#\d+\s+/u;

/** `/drive` — or `/room`, its old name, still typed — and the CLI it names: the one line the client opens itself,
 *  because it takes the keys (task row 64). */
const ROOM_LINE = /^\/(?:drive|room)(?:\s+(\S+))?$/u;
/** The `/drive` words that are the daemon's, never a CLI's name: `login` asks for a token on a card, `keys` lists the
 *  agent keys in use, `revoke` cuts one, and `race` and `spec` say what they need. */
/** `/agents`: what `▸ agents` on the tab strip opens, typed. */
const AGENTS = '/agents';
const CHATS = '/chats';
/** `/chatgpt sign in` (or `login`): Briefy's own ChatGPT sign-in, run here (task row 107). */
const CHATGPT_SIGN_IN = /^\/chatgpt\s+(?:sign\s*in|log\s*in)$/iu;
const DAEMON_ROOM_WORDS: ReadonlySet<string> = new Set(['login', 'keys', 'revoke', 'race', 'spec', 'resume']);
/** `/drive <cli> resume <id>`, as its list hands it over: opened here alone, never by a line sent from elsewhere. */
const BRING_LINE = /^\/(?:drive|room)\s+(\S+)\s+resume\s+(\S+)$/u;

export type LineDeps = {
  readonly call: (method: string, params?: unknown) => void;
  readonly quit: () => void;
  readonly answerCard: (questionId: string, text: string) => void;
  readonly switchRepo: (target: string) => Promise<void>;
  /** A line the dry run takes before it is routed (task row 54): `/tour`, and a plain line typed in the run. */
  readonly takes: (text: string) => boolean;
  readonly say: Tell;
  /** The line, printed the moment it is sent (C2): the daemon's own `turn.started` confirms it, never doubles it. */
  readonly echo: (text: string) => void;
  /** A frame is due: the line changed what is on the screen. */
  readonly changed: () => void;
  /** The daemon's list of models read again: a sign-in run here changes its rows, and an open picker draws them. */
  readonly fronts?: () => Promise<void>;
  /** What waits is looked at again: a line may go out now (`loop.ts settle`). */
  readonly settle: () => void;
  /** `/repo add` with nothing after it: the machine's own folder picker (§C11). With a path after it the line
   *  goes to the daemon as it always did — the picker is for when you do not have the path in your head. */
  readonly addRepo: () => void;
  /** A line sent as a turn: this window's own until its turn ends (`file-task.ts sentHere`). Nothing is kept to send again. */
  readonly sent: (text: string) => void;
  /** The review pane asked why a finding is wrong (`x`, pass 4 §1) and this is the answer. */
  readonly dismiss: (why: string) => void;
  /** Read the saved findings and diff without starting another reviewer. */
  readonly review?: (taskId: string) => void;
  /** The terminal a CLI's own login is handed as a room opens (sign in on the fly) — on the daemon's machine where it
   *  is another (`briefy --host`): a login made here would sit on the wrong one. */
  readonly io?: Handed;
  readonly there?: There;
};

/** `shown`: what the room echoes for the line, where a menu ran a path nobody typed (`rowMenuAct`). */
export const createLines = (s: Session, d: LineDeps): { readonly runLine: (text: string, shown?: string) => void; /** `+`'s form on a room (2026-10-01). */ readonly openRoom: (pick: RoomPick & { readonly cli: string }) => void; /** The switch form's Enter (task row 50), its sign-in on the same terminal `+` runs one on (task row 113). */ readonly switchTask: (ask: SwitchAsk) => void } => {
  const rooms: RoomDeps = { ...d, ...(d.io === undefined ? {} : { login: { io: handedThere(d.io, d.there), headless: headlessHere(process.env, { remote: d.there !== undefined }) } }) };
  /** A word to a worker.
   *
   *  **Briefy says so** (P6): with one composer on the screen, a line that leaves for a worker and produces no
   *  answer in the conversation is a line you cannot tell from one that was swallowed. `told #60` lands in the
   *  dock, above the line you typed it on. */
  const tell = (taskId: string, text: string): void => {
    // A key is never told to a worker (`providers/key-in-line.ts`): `/key` keeps one in a hidden box.
    if (keysIn(text).length > 0) { d.say(`not told #${taskId}: your line had an API key in it — /key keeps one in a hidden box`); return; }
    d.call('task.tell', { taskId, text });
    d.say(`told #${taskId}`);
  };
  /** `/repo add`, bare. The picker is what answers it (§C11); `/repo add <path>` is unchanged. */
  const ADD = '/repo add';

  /** `/drive <cli>` (rooms task row 4, task row 64): it opens on a tab of its own, as `+` opens one, and its keys are
   *  yours at once, as `^A a` hands them over — your own CLI is in front of you the moment it draws, and `^Q` — or the
   *  chord `keys.json` binds — takes you back to Briefy, leaving it running. */
  const openRoom = (line: string, cli: string, chat?: string): void => {
    d.echo(line);
    // A CLI whose rooms run on a key goes to the `+` form on it, whose hidden field takes the key.
    openRoomOn(s, rooms, { cli, ...(chat === undefined ? {} : { chat }) }, { refused: d.say, keyed: (waits) => void openForm(s, d.changed, waits.id) });
  };

  /** Briefy's own ChatGPT sign-in, which takes the terminal as a room's sign-in does (task row 107). */
  const chatgptLine = (line: string, shown: string): boolean => {
    if (!CHATGPT_SIGN_IN.test(line)) return false;
    d.echo(shown);
    if (rooms.login === undefined) d.say('this client has no terminal for the sign-in — `briefy login chatgpt` in one');
    else void signInChatgpt(s, { ...rooms.login, say: d.say }).then(d.fronts);
    return true;
  };

  const bringLine = (line: string, shown: string): boolean => {
    const [, cli, chat] = BRING_LINE.exec(line) ?? [];
    if (cli === undefined) return false;
    openRoom(shown, cli, chat);
    return true;
  };

  /** The line offered to the answer in flight. Until the daemon says whether it took it, no waiting line goes out as a
   *  turn: the offer could land in the very turn that line starts, and be answered twice. */
  const offer = ({ ref, text }: Waiting): void => {
    void s.props.client.call('turn.steer', { input: text, ref }).then((r) => {
      if (!r.ok) d.say(`rejected: ${r.error}`, '', FAILED);
      s.setExtra((x) => ({ ...x, queue: answered(x.queue, ref) }));
      d.settle();
    });
  };

  const reviewLine = (line: string): boolean => {
    const word = /^\/review\s+(\S+)$/u.exec(line)?.[1];
    if (word === undefined || ['on', 'off', 'pr', 'prs'].includes(word)) return false;
    const id = word.replace(/^#/u, '');
    const task = Object.values(s.state().tree.tasks).find((t) => t.taskId === id || t.name === id);
    if (d.review === undefined) d.say('The saved review pane is unavailable in this client. No new review was started.');
    else d.review(task?.taskId ?? id);
    return true;
  };

  /** The lines the client answers itself, because each takes the screen: the folder picker, a room, and the ChatGPT
   *  sign-in. */
  const ownLine = (text: string, shown: string): boolean => {
    const line = text.trim();
    if (line === ADD) {
      d.addRepo();
      return true;
    }
    if (chatgptLine(line, shown)) return true;
    const room = ROOM_LINE.exec(line);
    // `/drive` alone, or `/agents`: the agents form (`▸ agents`), the ones open here and the CLIs to start one on.
    if ((room !== null && room[1] === undefined) || line === AGENTS) return openAgents(s, d.changed);
    const opens = room !== null && !DAEMON_ROOM_WORDS.has(room[1] ?? '');
    if (opens) openRoom(shown, room[1] ?? '');
    return opens;
  };

  /** A line answered before it is routed: the client's own, or one the dry run takes. */
  const taken = (text: string, shown: string): boolean => reviewLine(text.trim()) || bringLine(text.trim(), shown) || (text.trim() === CHATS && openChats(s, d.changed)) || ownLine(text, shown) || d.takes(text);
  /** A line sent from Briefy's line over a room shuts it: the keys go back to the CLI (`room-keys.ts openLine`). **A
   *  command keeps it open** (task row 107): `/done 4` typed there handed the keys straight back to the CLI, and the
   *  ready card it asked for waited behind `ctrl+q answer` — a command is talk with Briefy, and Esc still goes back. */
  const shutOnSend = (text: string): void => {
    if (s.state().ui.prompting === true && !text.trimStart().startsWith('/')) s.patch({ prompting: false });
  };
  const runLine = (text: string, shown = text): void => {
    const derived = s.derived();
    const st = s.state();
    // **A card has the line typed in it** before anything reads it: a password or an answer is never a shell line, a
    // command, an agent to open or a word to a worker, whatever it starts with (`card-model.ts addressedCard`).
    if (addressedCard(st.ui, derived.question)) {
      if (derived.question.secret !== true) updateDraft(s, (e) => remembered(e, text));
      d.answerCard(derived.question.questionId, text);
      return;
    }
    if (taken(text, shown)) return;
    if (openCommandFlow(s, text, d.changed, { changed: d.changed, runLine })) return;
    // Every line run is a use (T19 row 3): its command and the files it named rank first next time.
    s.setExtra((x) => ({ ...x, recent: noted(x.recent, text, st.now) }));
    // **A question the pane asked wins the line**. `x` in the review put the caret in the composer and said what it
    // wants; without this the reason would be read as a plain line and filed as new work — the same defect a card that
    // takes words was given `answering` to avoid. A command or a shell line is still its own thing, and leaves the
    // question standing.
    if (asking(st.review) !== null && !text.startsWith('/') && !text.startsWith('!')) {
      d.dismiss(text);
      return;
    }
    // A line that goes out while you hold a room's keys — one queued before you went in — is Briefy's, never the
    // room's: addressed to the room it would restart your CLI on it. A room hears its keys. So is one typed on Briefy's
    // line over a room (`room-keys.ts openLine`), which it shuts: the keys go back. Selection is viewing: a plain line
    // is new work unless you addressed a worker (`t`, Space, `a`) or a card (Space, or its bar standing on the field —
    // `addressedCard`). Treating the selection as addressed would turn several task lines into one worker.
    const to = routeLine(text, { question: derived.question, attached: addressOf(st.ui), answering: st.ui.answering, choice: st.ui.choice, cardHidden: st.ui.cardHidden, cardKeys: st.ui.cardKeys, rowLeft: st.ui.rowLeft, busy: st.screen.busy || st.extra.gone, fronts: st.extra.fronts, selected: st.ui.selected, rows: derived.rows, cockpit: st.ui.cockpit, diffPin: st.ui.diffPin, motion: st.ui.motion, details: st.ui.details });
    shutOnSend(text);
    const go: Readonly<Record<LineRoute['go'], () => void>> = {
      quit: d.quit,
      // A new conversation (task row 104): the room empties now, and the daemon starts the front on a new thread and
      // marks the start, so a reopen — this terminal's or any other — opens on the empty room too.
      clear: () => {
        s.dispatch({ type: 'local.clear' });
        d.call('chat.clear');
      },
      // `/` in the composer *is* the menu: `popupOf` derives it from the draft, so the help opens exactly where
      // a person would have opened it themselves, with the arrows already on it (R7 — one menu, one opener).
      menu: () => {
        s.patch({ deck: false, menuIndex: 0 });
        s.updateEditor((e) => reduceEditor(e, { type: 'set', text: '/' }));
        d.changed();
      },
      open: () => {
        s.patch(to.opens ?? {});
      },
      tell: () => {
        // `tell #60 …` carries its own address: what reaches the worker is the words, not the line that named it.
        tell(to.id, text.replace(TELL_HEAD, ''));
      },
      // Named a task that has stopped: said, and nothing filed. The daemon would refuse the tell and the router
      // would otherwise read the line as new work.
      told: () => {
        d.say(`#${to.id} is not running — nothing to tell it; ${KEY.diff} shows what it did`);
      },
      answer: () => {
        d.answerCard(to.id, text);
      },
      say: () => {
        d.say(to.said ?? '');
      },
      repo: () => void d.switchRepo(to.id),
      queue: () => {
        // Words for the answer in flight go into it where the front can take them (task row 81); a command, a shell
        // line, or a front that cannot, waits its turn in the queue.
        // A line with an API key in it waits for its own turn, where its card is asked (`providers/key-in-line.ts`).
        // With the daemon gone there is no answer to go into: the line waits, and nothing was refused.
        const line = waitingLine(text), offered = !s.state().extra.gone && isWords(text);
        s.setExtra((x) => ({ ...x, queue: [...x.queue, offered ? { ...line, asked: true } : line] }));
        // The Enter that queued it is not the one that sends it (`keymap-cmd.ts sendNow`).
        s.patch({ lastEnter: nowOf(s.props) });
        if (offered) offer(line);
      },
      turn: () => {
        // Nothing is kept to send again (piece 10 of the cards step): a card the line raises is answered inside its own
        // call, and a line stopped before its work starts stays in the history, where ↑ brings it back.
        d.sent(text);
        // A line with an API key in it is drawn as the daemon stores it, the key named and never shown.
        if (keysIn(text).length === 0) d.echo(shown);
        d.call('turn.run', { input: text });
      },
    };
    go[to.go]();
  };
  return { runLine, openRoom: (pick) => { openFromForm(s, rooms, pick); }, switchTask: (ask) => { switchFromForm(s, rooms, ask); } };
};
