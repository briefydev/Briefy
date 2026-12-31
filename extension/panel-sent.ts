// The lines the user sent whose turn has not begun: each stands in the chat from the press, with what is under way beneath
// it, and becomes its turn's own line and reply once the daemon says that the turn began.
import type { ToPanel } from '../src/browser/protocol.js';
import { isSentAs } from './panel-held.js';
import type { Line, Lines } from './panel-lines.js';
import type { Shown } from './panel-pictures.js';
import type { Stop } from './panel-stop.js';

type Sent = { readonly ref: string; readonly input: string; readonly pictured?: true; readonly reply: Line; /** The line as it stands over its reply. */ readonly typed: Line | undefined; /** The connection it went out on is gone. */ cut?: true; /** The card it waits on, and since when. */ asked?: { readonly id: string; readonly at: number } };
type Options = { readonly lines: Lines; readonly stop: Stop; /** Who answers, as the model's list names them. */ readonly agent: () => string | undefined; /** Whether a turn is under way. */ readonly busy: () => boolean };

export type Sents = {
  /** Draws the line, with the pictures that go with it, and gives the name it goes out under. */
  readonly send: (input: string, pictures?: readonly Shown[]) => string;
  /** The lines the session kept: the turn of one may still begin. */
  readonly adopt: (kept: readonly Line[]) => void;
  readonly begins: (ref: string, turnId: string) => void;
  /** The reply of the line a begun turn answers, or null where the user sent none like it here. */
  readonly takes: (m: Extract<ToPanel, { type: 'turn' }>) => Line | null;
  /** Answered or refused: one whose turn never began waits no longer. */
  readonly settled: (ref: string, why: string | undefined) => void;
  /** An older daemon refused the line sent first. */
  readonly refused: () => void;
  /** The line a card of the chat holds up, if any: the card goes over what stands under it. */
  readonly holds: (questionId: string) => Line | undefined;
  readonly answered: (questionId: string) => void;
  /** Lines no longer in the chat: a turn that names one is drawn anew. */
  readonly forget: (gone: readonly Line[]) => void;
  /** The turns under way changed. */
  readonly redraw: () => void;
  readonly cutOff: () => void;
};

/** A command, by how the line begins: no agent starts for it. */
const isCommand = (input: string): boolean => input.startsWith('/') || input.startsWith('!');

export const installSents = ({ lines, stop, agent, busy }: Options): Sents => {
  let sents: Sent[] = [], named = false;
  const waiting = (): readonly Sent[] => sents.filter((s) => s.cut !== true);
  const redraw = (): void => {
    for (const [i, s] of waiting().entries()) {
      const behind = i > 0 || (busy() && s.reply.turnId === undefined);
      if (s.reply.behind === behind) continue;
      s.reply.behind = behind;
      lines.redraw(s.reply);
    }
  };
  const drop = (s: Sent): void => {
    sents = sents.filter((x) => x !== s);
    delete s.reply.sent;
    delete s.reply.asks;
  };
  const over = (s: Sent, why?: string): void => {
    drop(s);
    if (s.reply.turnId !== undefined) stop.ended(s.reply.turnId);
    s.reply.open = false;
    if (why !== undefined) {
      s.reply.text = `Not sent: ${why}`;
      s.reply.unsent = true;
    }
    lines.redraw(s.reply);
    redraw();
  };
  /** One that no turn's name was heard for, by its words: a line of this connection first, then one cut off before its name came. */
  const unnamed = (of: readonly Sent[], input: string): Sent | undefined => of.find((s) => s.reply.turnId === undefined && isSentAs(s, input));
  /** One whose turn came on a connection before this. */
  const byTurn = (m: Extract<ToPanel, { type: 'turn' }>): Sent | undefined => sents.find((s) => s.reply.turnId === m.turnId && isSentAs(s, m.input));
  const byRef = (ref: string | undefined): Sent | undefined => sents.find((s) => s.ref === ref);
  return {
    send: (input, pictures = []) => {
      const ref = crypto.randomUUID(), by = isCommand(input) ? undefined : agent(), pictured = pictures.length > 0 ? { pictured: true as const } : {};
      const reply: Line = { who: 'briefy', text: '', open: true, sent: { ref, input, ...pictured }, behind: busy() || waiting().length > 0, since: Date.now(), ...(by === undefined ? {} : { by }) };
      const typed: Line = { who: 'you', text: input, ...(pictures.length > 0 ? { pictures } : {}) };
      lines.push(typed);
      lines.push(reply);
      sents.push({ ref, input, ...pictured, reply, typed });
      return ref;
    },
    adopt: (kept) => { sents = [...kept.flatMap((reply, at): Sent[] => (reply.sent === undefined ? [] : [{ ...reply.sent, reply, typed: kept.slice(0, at).findLast((l) => l.who === 'you'), cut: true }])), ...sents]; },
    begins: (ref, turnId) => {
      named = true;
      const s = byRef(ref);
      if (s === undefined || s.cut === true) return;
      s.reply.turnId = turnId;
      stop.runs(turnId, s.input);
      redraw();
    },
    takes: (m) => {
      const s = m.kind === 'event' ? undefined : byRef(m.ref) ?? byTurn(m) ?? (m.ref === undefined ? unnamed(waiting(), m.input) ?? unnamed(sents, m.input) : undefined);
      if (s === undefined) return null;
      drop(s);
      // Briefy may have changed the line before it sent it: it stands as it was sent. Its pictures' mentions are drawn as the pictures.
      if (s.typed !== undefined && !isSentAs({ input: s.typed.text, ...(s.pictured === true ? { pictured: true } : {}) }, m.input)) {
        s.typed.text = m.input;
        lines.redraw(s.typed);
      }
      s.reply.open = true;
      return s.reply;
    },
    settled: (ref, why) => {
      named = true;
      const s = byRef(ref);
      if (s !== undefined) over(s, why);
    },
    refused: () => {
      const [first] = waiting();
      if (!named && first !== undefined) over(first);
    },
    holds: (questionId) => {
      const [first] = waiting();
      if (first === undefined || first.reply.behind === true) return undefined;
      first.asked ??= { id: questionId, at: Date.now() };
      first.reply.asks = true;
      lines.redraw(first.reply);
      return first.reply;
    },
    answered: (questionId) => {
      const s = sents.find((x) => x.asked?.id === questionId);
      if (s?.asked === undefined) return;
      // The time is Briefy's, without the user's own.
      s.reply.since = (s.reply.since ?? s.asked.at) + Date.now() - s.asked.at;
      delete s.asked;
      delete s.reply.asks;
      lines.redraw(s.reply);
    },
    forget: (gone) => { sents = sents.filter((s) => !gone.includes(s.reply)); },
    redraw,
    cutOff: () => {
      for (const s of waiting()) {
        // Its turn may still begin, and names it then.
        s.cut = true;
        s.reply.open = false;
        lines.redraw(s.reply);
      }
    },
  };
};
