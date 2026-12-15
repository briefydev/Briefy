// A line for the answer in flight (task row 81): typed while the front answers, it goes into that answer where the
// front's path can take it (`codex app-server`'s `turn/steer`), so a correction lands while the words are still coming
// — "only the failing ones" — instead of waiting behind the turn it corrects. On a key Briefy runs the tools itself, and
// the line joins the answer between two of its rounds (`turn.ts saidSince`). A path that cannot take it leaves the
// line where it was, queued for the next turn, as every line was before. Taken, it still waits in the queue on screen
// until the turn takes it in (`turn.steered`, from the path's own stream): the words being written are finished first,
// and the line said before them split a sentence around it.
import { err, ok, type Result } from '../core/result.js';
import { turnParams } from '../core/rpc.js';
import type { Provider } from '../providers/types.js';

/** The line handed to the turn in flight; false where nothing took it. */
type Into = { readonly provider: Provider; readonly live: boolean; /** Where Briefy runs the tools: the lines its next round takes. */ readonly inbox?: string[] };
export const steered = async (o: Into, input: string): Promise<boolean> => {
  if (!o.live) return false;
  if (o.provider.steer !== undefined) return o.provider.steer(input);
  if (o.provider.toolMode !== 'dispatch' || o.inbox === undefined) return false;
  o.inbox.push(input);
  return true;
};

/** …and a line the answer took is the owner's too (task row 102's review): `kept` hears it, so a goal that answer files
 *  carries it as their words. */
export const steeredKept = async (o: Into, input: string, kept: (input: string) => void): Promise<boolean> => {
  const took = await steered(o, input);
  if (took) kept(input);
  return took;
};

/** `turn.steer {input}`: true when the answer in flight took the line, false when it stays queued. */
export const steerHandler = (steer: (input: string) => Promise<boolean>) => async (params: unknown): Promise<Result<boolean, string>> => {
  const p = turnParams.safeParse(params);
  return p.success ? ok(await steer(p.data.input)) : err('turn.steer needs {input}');
};
