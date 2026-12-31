// A question for the Codex CLI that must not make a Codex home: where the user has one it is asked there, as their own
// Codex would be — its cache of their plan's models is theirs to keep fresh — and where they have none, in an empty
// folder of its own, removed after, so Briefy never creates `~/.codex` for a person who has no Codex.
import { execFile } from 'node:child_process';
import { rm } from 'node:fs/promises';
import { promisify } from 'node:util';
import { isThere } from '../workers/own-links.js';
import { ownTemp } from '../workers/own-temp.js';
import { codexHome } from './login-homes.js';

type Options = { readonly maxBuffer: number; readonly cwd?: string; readonly env?: NodeJS.ProcessEnv };
type Exec = (file: string, args: readonly string[], o: Options) => Promise<{ readonly stdout: string }>;
const exec: Exec = promisify(execFile);

/** `args` of `bin`, on stdout: in the user's Codex home where it exists, else in an empty home of its own. A CODEX_HOME
 *  that names a missing folder, which Codex itself refuses, gets the empty home too. */
export const codexAsked = async (bin: string, args: readonly string[], o: { readonly maxBuffer: number; readonly run?: Exec; readonly home?: string }): Promise<string> => {
  const run = o.run ?? exec;
  if (await isThere(o.home ?? codexHome())) return (await run(bin, args, { maxBuffer: o.maxBuffer })).stdout;
  const empty = await ownTemp('codex-asked');
  try {
    return (await run(bin, args, { maxBuffer: o.maxBuffer, cwd: empty, env: { HOME: empty, CODEX_HOME: empty, PATH: process.env['PATH'] ?? '/usr/bin:/bin' } })).stdout;
  } finally {
    await rm(empty, { recursive: true, force: true });
  }
};
