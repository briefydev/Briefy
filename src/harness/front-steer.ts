// A line for the answer in flight (task row 81): typed while the front answers, it goes into that answer where the
// front's path can take it (`codex app-server`'s `turn/steer`), so a correction lands while the words are still coming
// — "only the failing ones" — instead of waiting behind the turn it corrects. On a key Briefy runs the tools itself, and
// the line joins the answer between two of its rounds (`turn.ts saidSince`). A path that cannot take it leaves the
// line where it was, queued for the next turn, as every line was before. Taken, it still waits in the queue on screen
// until the turn takes it in (`turn.steered`, from the path's own stream): the words being written are finished first,
// and the line said before them split a sentence around it.
import { err, ok, type Result } from '../core/result.js';
import { turnParams } from '../core/rpc.js';
import type { Provider, SaidLine } from '../providers/types.js';
import type { Who } from '../core/hello.js';
import { taking, type Handler } from './taking.js';

/** A line given to the answer in flight, or taken back from it: whether it was, or why this sender may not. */
export type Steer = (input: string, who?: Who, /** The sender's id for it, said back by `turn.steered`. */ ref?: string) => Promise<Result<boolean, string>>;
/** The line handed to the turn in flight; false where nothing took it. */
type Into = { readonly provider: Provider; readonly live: boolean; /** The turn is a checked terminal's own (`core/hello.ts whoOf`): no other sender's line joins it. */ readonly here?: boolean; /** Where Briefy runs the tools: the lines its next round takes. */ readonly inbox?: SaidLine[] };
const closedTo = (o: Into, who: Who | undefined): boolean => o.live && o.here === true && who !== 'here';
export const steered = async (o: Into, input: string, who?: Who, ref?: string): Promise<boolean> => {
  if (!o.live || closedTo(o, who)) return false;
  if (o.provider.steer !== undefined) return o.provider.steer(input, ref);
  if (o.provider.toolMode !== 'dispatch' || o.inbox === undefined) return false;
  o.inbox.push({ text: input, ref });
  return true;
};

/** **The lines said to the answer in flight, and one taken back** before its next round took it: edited in the
 *  client's queue, it is not the answer's any more. `into` is read when the line lands, not when it was sent.
 *  A line it took is the owner's too (task row 102's review): `kept` hears it, so a goal that answer files carries it. */
export const steering = (o: { readonly into: () => Into; readonly fits: (input: string) => Promise<boolean>; readonly kept: (input: string) => void; readonly gone: (input: string) => void }): { readonly steer: Steer; readonly unsteer: Steer } => {
  let last: Promise<boolean> = Promise.resolve(false);
  return {
    steer: async (input, who, ref) => ok(await (last = (async () => {
      const took = (await o.fits(input)) && (await steered(o.into(), input, who, ref));
      if (took) o.kept(input);
      return took;
    })())),
    unsteer: async (input, who) => {
      await last;
      const into = o.into(), { inbox = [], provider } = into, at = inbox.findLastIndex((line) => line.text === input);
      if (closedTo(into, who)) return err('the answer running now belongs to the terminal on this machine: only that terminal can take a line back from it');
      if (at >= 0) inbox.splice(at, 1);
      else if ((await provider.unsteer?.(input)) !== true) return ok(false);
      o.gone(input);
      return ok(true);
    },
  };
};

/** `turn.steer {input}`: true when the answer in flight took the line, false when it stays queued. `turn.unsteer`: true
 *  when it was taken back unread. */
export const steerHandler = (steer: Steer): Handler => taking(turnParams, 'a line for the answer in flight needs {input}', async (p, who) => steer(p.input, await who?.(), p.ref));
