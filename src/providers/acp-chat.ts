// **The chat on an agent CLI you installed** has two sessions: the user's own lines are answered in one, and every other
// line in the other. Both run as the user; what differs is whose words a session holds, and so whose work its turns file.
// Each has a process, a bridge and an owner file of its own, started at its first line, or ahead of it to go on with the
// conversation it saved.
import type { AcpProvider } from './acp.js';
import type { Shown } from './acp-session.js';
import type { CandidateContext } from './index.js';
import { FILED_WORDS, twoSeats, type Seat } from './two-sessions.js';
import type { Launch, OpenedOn, OwnDoor, Provider } from './types.js';

type Its = { readonly prefix: string; readonly own?: OwnDoor; readonly on?: OpenedOn; readonly yours?: true; readonly shown?: Shown };

export const acpChat = (ctx: CandidateContext, session: (its: Its) => AcpProvider) => (on?: OpenedOn): Provider => {
  const { own } = ctx, asYou = own?.asYou, apart = own?.apart;
  if (on === undefined || asYou === undefined || apart === undefined) return session({ prefix: ctx.prefix, ...(own === undefined ? {} : { own }) });
  const shown: Shown = { commands: [], effort: null };
  const seat = (launch: Launch, from: OpenedOn, mine: () => boolean): Seat => {
    const prefix = ctx.prefixFor?.(launch) ?? ctx.prefix, its = session({ prefix, own: apart(mine, launch), on: from, shown, ...(launch === 'yours' ? { yours: true } : {}) });
    return { permits: () => Promise.resolve(null), holds: its.holds, provider: { ...its, stream: (req, signal) => its.stream({ ...req, prefix }, signal) } };
  };
  return twoSeats({ mode: asYou.dial, turn: asYou.turn, words: FILED_WORDS, open: seat }, on);
};
