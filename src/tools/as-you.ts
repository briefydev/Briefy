// **A chat whose commands run as the person says so**, in the chat, as its first one starts. In the sandbox a publish is
// refused at the request; outside it Briefy only reads the lines it is asked about, so the person is told what holds
// here and what does not.
import type { ToolContext } from './types.js';

export const AS_YOU = {
  kind: 'no sandbox',
  text: 'This chat’s commands run as you, with your logins, outside Briefy’s sandbox. Briefy holds a push, a publish or a secret it finds in a line it is asked about, but it can miss one: in a script, an alias or a variable, or where the chat’s own CLI runs a line without asking.',
} as const;

/** The folders whose chat was told, until a command of it runs in the sandbox: another chat was picked there since. */
const told = new Set<string>();

/** A command of the chat about to run, in the sandbox (`jailed`) or as the person. */
export const saidAsYou = (ctx: Pick<ToolContext, 'cwd' | 'turnId' | 'bus'>, { jailed }: { readonly jailed: boolean }): void => {
  if (jailed) { told.delete(ctx.cwd); return; }
  if (told.has(ctx.cwd)) return;
  told.add(ctx.cwd);
  ctx.bus.emit({ type: 'turn.unmodeled', turnId: ctx.turnId, ...AS_YOU });
};
