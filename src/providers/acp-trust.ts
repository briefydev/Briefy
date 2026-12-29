// **A folder its CLI answers in only once the user trusts it.** The CLI says so in an error of its own as a session opens.
// Briefy puts that question on a card, and a yes goes with the next opening alone: the CLI keeps it, where it keeps the
// answers given in its own terminal, so one taken back there counts here too.
import { basename } from 'node:path';
import { z } from 'zod';
import { tryCatch } from '../core/result.js';
import { askOn, settled, type Ask } from './acp-first.js';
import { cleared, ended, opened, type AcpOptions, type Live } from './acp-session.js';
import { AcpError } from './acp-wire.js';

/** `args`: what the command line takes for a yes. `asks`: the card's words. */
export type Trust = { readonly args: readonly string[]; readonly asks: (folder: string) => string; readonly unasked: (folder: string) => string; readonly refused: (folder: string) => string };
export const CURSOR_TRUST: Trust = {
  args: ['--trust'],
  asks: (folder) => `Use Cursor in ${basename(folder) || folder}?\nCursor can run code and change files in ${folder}, by the project’s own settings, such as what may run without asking. It remembers the yes for this folder and those in it, outside Briefy too.`,
  unasked: (folder) => `Cursor answers in ${folder} only once you trust that folder. The next line you type here at this computer brings the question; you can also answer it in Cursor: run \`agent\` in that folder.`,
  refused: (folder) => `Cursor does not answer here, because you did not say yes to ${folder}. Your next line brings the question again; you can also answer it in Cursor: run \`agent\` in that folder.`,
};
const YES = 'Use Cursor', BARE = 'Use it without the entry', NO = 'Not now';

/** Why there is no session, in words for the user. */
export class Untrusted extends Error {}
const INVALID_REQUEST = -32600;
/** The folder an agent will not work in yet; null for any other error. */
const folderIn = (error: unknown): string | null =>
  (error instanceof AcpError && error.code === INVALID_REQUEST ? z.object({ workspacePath: z.string().min(1) }).safeParse(error.data).data?.workspacePath ?? null : null);

export type Opens = {
  readonly open: (at: Parameters<typeof opened>[1]) => Promise<Live>;
  /** The error in the user's words, where it is of the folder. */
  readonly worded: (error: unknown) => unknown;
  /** Asks the user on their `line` where `error` is of the folder: null once they trust it, else why there is no session. */
  readonly asked: (error: Error, line: AbortSignal) => Promise<Error | null>;
  /** The same before the CLI's hook is asked about, which is no use in a folder it does not answer in: a session is
   *  opened to see, with no tools, no hook and no line, and ended. */
  readonly before: (line: AbortSignal) => Promise<Error | null>;
  /** Whether the user said yes on a card since: it took the hook's answer too, which is not asked for again where it could not be kept. */
  readonly agreed: () => boolean;
};
/** The card for `folder`, and whether the user said yes to it. Where the hook is still to be asked about too, one card says
 *  both and takes both answers; a no to the folder answers nothing about the hook. */
const agreed = async (o: AcpOptions, ask: Ask, words: string): Promise<boolean> => {
  const joins = await settled(o) ? undefined : o.first?.joins;
  const said = await (joins === undefined ? ask(words, [YES, NO]) : ask(`${words}\n${joins.says}`, [YES, BARE, NO])), word = said.ok ? said.value : NO;
  if (word !== YES && word !== BARE) return false;
  await joins?.keeps(word === YES ? 'yes' : 'no');
  return true;
};

export const opensOn = (o: AcpOptions): Opens => {
  const { trust } = o;
  let yes = false;
  const open: Opens['open'] = async (at) => {
    const live = await opened(yes && trust !== undefined ? { ...o, args: [...trust.args, ...o.args] } : o, at);
    yes = false;
    return live;
  };
  const asked: Opens['asked'] = async (error, line) => {
    const folder = folderIn(error), ask = askOn(o.own, line);
    if (folder === null || trust === undefined) return error;
    if (ask === null) return new Untrusted(trust.unasked(folder));
    yes = await agreed(o, ask, trust.asks(folder));
    return yes ? null : new Untrusted(trust.refused(folder));
  };
  return {
    open, asked, agreed: () => yes,
    worded: (error) => ((folder) => (folder === null || trust === undefined ? error : new Untrusted(trust.unasked(folder))))(folderIn(error)),
    before: async (line) => {
      if (trust === undefined || yes || askOn(o.own, line) === null || await cleared(o)) return null;
      const { bin, args, cwd, prefix, front } = o;
      const seen = await tryCatch(() => opened({ bin, args, cwd, prefix, alone: true, ...(front === undefined ? {} : { front }) }, { signal: line, speak: () => undefined }));
      if (seen.ok) { await ended(seen.value); return null; }
      return folderIn(seen.error) === null ? null : asked(seen.error, line);
    },
  };
};
