// Which program on the PATH is Cursor's CLI. Grok installs itself as `agent` too, the name Cursor's has had.
import { cliSays, onPathAsync } from './cli-bins.js';

/** Its names: the one its installer links, and its older one. */
export const CURSOR_NAMES = ['agent', 'cursor-agent'] as const;
/** What Grok's `--version` says before the version. Cursor's says a version alone. */
const GROK = 'grok';

/** `instead`: why there is none for `where`, a tab or a chat, though a program of its name is there. */
export type CursorCli = { readonly file: string | null; readonly instead: ((where: 'chat' | 'tab') => string) | null };
/** What Grok says its version is, where this file is Grok; null for any other, and for one that says nothing: that is left to
 *  the check of its version, which names what went wrong. */
const grokAt = async (file: string): Promise<string | null> => {
  const said = await cliSays(file);
  return said.ok && said.value.name === GROK ? said.value.version : null;
};
export const cursorCli = async (): Promise<CursorCli> => {
  let instead: CursorCli['instead'] = null;
  for (const name of CURSOR_NAMES) {
    const file = await onPathAsync(name);
    if (file === null) continue;
    const version = await grokAt(file);
    if (version === null) return { file, instead: null };
    instead ??= (where) => `\`${name}\` on this computer is now Grok ${version}, which replaces the Cursor CLI. The Cursor ${where} does not support it yet. Open it with /drive grok.`;
  }
  return { file: null, instead };
};
/** Where Cursor's CLI is now, for one found before: an update may have made Grok of the file since. */
export const cursorNow = async (found: string): Promise<CursorCli> => ((await grokAt(found)) === null ? { file: found, instead: null } : cursorCli());
