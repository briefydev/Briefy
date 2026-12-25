// **The command rules of an open Codex worker**: the user's own, which say what their Codex runs, asks about or refuses, and
// the one line Briefy puts before each command (`codex-commands.ts`), which is no command of the model's to ask about.
import { readdir, realpath, rm } from 'node:fs/promises';
import { join } from 'node:path';
import { tryCatch } from '../core/result.js';
import { codexHome } from '../providers/login-homes.js';
import { absent } from '../providers/native-files.js';
import { wholeWritten } from './jail-written.js';
import { writeMade } from './room-home.js';

const RULES = 'rules';
const OWN = 'briefy-first-line.rules';

const readRules = async (folder: string): Promise<readonly { readonly name: string; readonly text: string }[]> => {
  const found = await tryCatch(() => readdir(folder));
  if (!found.ok && !absent(found.error)) throw found.error;
  const names = found.ok ? found.value.filter((name) => name.endsWith('.rules')) : [];
  // Resolved first: a file of the user's may be a link into their dotfiles, which the checked read refuses.
  return Promise.all(names.map(async (name) => ({ name, text: String(await wholeWritten(await realpath(join(folder, name)))) })));
};

/** Laid in the worker's home as its Codex starts: null, else why the worker cannot start. A rule of the user's that is lost
 *  could be the one that refuses a command. `script`: what the first line of each command reads. */
export const layRules = async (home: string, script: string | undefined, from: string = codexHome()): Promise<string | null> => {
  const laid = await tryCatch(async () => {
    const rules = await readRules(join(from, RULES)), to = join(home, RULES);
    await rm(to, { recursive: true, force: true });
    for (const { name, text } of rules) writeMade(join(to, name), text);
    if (script !== undefined) writeMade(join(to, OWN), `prefix_rule(pattern=[".", ${JSON.stringify(script)}], decision="allow")\n`);
  });
  return laid.ok ? null : `Briefy could not give this Codex worker your own command rules: ${laid.error.message}`;
};
