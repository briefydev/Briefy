// **The tool servers of a sandboxed Codex worker that lack a variable**, named at the head of its first turn. Codex starts
// a server without a variable or a header it could not fill, and `codex exec` reports no server's start.
import { join } from 'node:path';
import { parse } from 'smol-toml';
import { attempt, tryCatch } from '../core/result.js';
import { isObject } from '../core/schema.js';
import { unsetIn } from '../providers/codex-folder.js';
import { tableAt } from '../providers/codex-imposed.js';
import { secretsHidden } from '../providers/keys.js';
import { wholeWritten } from './jail-written.js';
import { CODEX_NAMES } from './openai-plan.js';
import { reachesCli } from './terminal-env.js';

const listed = (names: readonly string[]): string => names.join(', ');

/** The servers of the config in `home` that read a variable `env`, the worker's own, does not hold. By name alone, and with
 *  what looks like a credential hidden: a token can stand where the variable's name belongs. */
export const unsetHere = async (home: string | null, env: Readonly<Record<string, string>>): Promise<readonly string[]> => {
  if (home === null) return [];
  const text = await tryCatch(() => wholeWritten(join(home, 'config.toml')));
  const read = text.ok ? attempt((): unknown => parse(text.value.toString('utf8'), { integersAsBigInt: true })) : text;
  const lacking = read.ok && isObject(read.value) ? unsetIn(tableAt(read.value, ['mcp_servers']), env) : [];
  if (lacking.length === 0) return [];
  const all = [...new Set(lacking.flatMap((s) => s.variables))], never = all.filter((v) => !reachesCli(CODEX_NAMES, v));
  const way = never.length === all.length ? '' : `. A new task of yours that runs with no sandbox has what the terminal you type it in sets${never.length === 0 ? '' : `, but for ${listed(never)}`} (/settings own-work)`;
  return [secretsHidden(`tool servers in your Codex config read variables this worker does not have: ${lacking.map((s) => `“${s.name}” ${listed(s.variables)}`).join('; ')}${way}`)];
};
