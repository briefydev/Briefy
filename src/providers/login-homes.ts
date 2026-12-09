// **Where each CLI keeps its sign-in, by the CLI's own rule** (task row 83, 2026-10-07). Briefy read `~/.codex` and
// Keychain's default item whatever the environment said, while the CLIs it starts follow a variable of their own:
//
//  - Codex 0.160 — `CODEX_HOME` when set and not empty, else `~/.codex` (`utils/home-dir find_codex_home`); a set one
//    must exist.
//  - Claude Code 2.1.292 — `CLAUDE_CONFIG_DIR` when set and not empty, else `~/.claude`; set, its Keychain item is
//    named for that folder: `Claude Code-credentials-` and the first 8 hex of the folder's sha256 (`vF`).
//
// So a developer who had moved a CLI's home had another login read than the one the CLI runs on, and a test run that
// points both at empty folders (`vitest.config.ts`, `scripts/evals.sh`) was still handed the developer's own: from
// 17 Sep to 4 Oct 2026 the unit tests and the evals ran 29,585 front turns on the owner's Codex login — 281M tokens —
// and left ~1 GB of their sessions in the owner's `~/.codex` (state_5.sqlite, measured that day).
//
// **Briefy reads none of these logins** (task row 106, 2026-10-09): each CLI reads its own. This file only says where.
import { createHash } from 'node:crypto';
import { lstatSync, mkdirSync, realpathSync } from 'node:fs';
import { realpath, stat } from 'node:fs/promises';
import { homedir } from 'node:os';
import { basename, dirname, isAbsolute, join, resolve } from 'node:path';
import { attempt, err, ok, tryCatch, type Result } from '../core/result.js';

export type Env = Readonly<Record<string, string | undefined>>;

/** Native CLI-owned credentials live outside Briefy's vendor/task/scratch sweeps. Every jail hides this root. */
export const NATIVE_PROFILES = '.local/share/briefy-native-profiles';
const OTHER_ACCESS = 0o077;

const privateProfile = (profile: string): void => {
  const stat = lstatSync(profile);
  if (!stat.isDirectory() || stat.isSymbolicLink() || (stat.mode & OTHER_ACCESS) !== 0 || stat.uid !== process.getuid?.()) throw new Error('The Codex profile must be a private folder owned by you.');
  if (realpathSync(profile) !== profile) throw new Error('The Codex profile must not use directory links.');
};

/** Reject a linked existing ancestor before creating a profile below it. */
const directParents = (profile: string): void => {
  let at = profile;
  while (at !== dirname(at)) {
    const found = attempt(() => lstatSync(at));
    if (found.ok) {
      if (!found.value.isDirectory() || found.value.isSymbolicLink() || realpathSync(at) !== at) throw new Error('The Codex profile must not use directory links.');
      return;
    }
    if (!('code' in found.error) || found.error.code !== 'ENOENT') throw found.error;
    at = dirname(at);
  }
};

/** Resolve a canonical private native directory; diagnostics allow absence without creating it. */
export const privateNativeFolder = (at: string, o: { readonly create?: boolean } = {}): Result<string, string> => {
  const prepared = attempt(() => {
    directParents(at);
    if (o.create !== false) mkdirSync(at, { recursive: true, mode: 0o700 });
    const checked = attempt(() => { privateProfile(at); });
    if (!checked.ok && !(o.create === false && 'code' in checked.error && checked.error.code === 'ENOENT')) throw checked.error;
    return at;
  });
  return prepared.ok ? ok(prepared.value) : err(prepared.error.message);
};

/** Resolve an ambient home that has not been created yet, without losing linked ancestor boundaries. */
const ambientPath = (path: string): string => {
  let at = resolve(path);
  const tail: string[] = [];
  while (at !== dirname(at)) {
    const real = attempt(() => realpathSync(at));
    if (real.ok) return join(real.value, ...tail);
    const found = attempt(() => lstatSync(at));
    if (found.ok || !('code' in real.error) || real.error.code !== 'ENOENT') throw new Error('Briefy cannot safely resolve your ambient Codex home. Restore that path before setting up its separate login.');
    tail.unshift(basename(at));
    at = dirname(at);
  }
  return join(at, ...tail);
};

/** A selected account is never the ambient/default login, nor an alias of it. No credential file is inspected. */
export const codexProfile = (id: string, o: { readonly home?: string; readonly env?: Env; readonly create?: boolean } = {}): Result<string, string> => {
  if (!/^[a-z0-9][a-z0-9-]{0,47}$/u.test(id)) return err('Choose a profile name using lowercase letters, numbers and hyphens.');
  const home = o.home ?? homedir();
  const profile = join(home, NATIVE_PROFILES, 'codex', id);
  const prepared = attempt(() => {
    directParents(profile);
    const ambient = ambientPath(codexHome(o.env, home));
    if (ambient === profile || ambient.startsWith(`${profile}/`) || profile.startsWith(`${ambient}/`)) throw new Error('Choose a Briefy profile outside your own Codex home.');
    const folder = privateNativeFolder(profile, o);
    if (!folder.ok) throw new Error(folder.error);
    return profile;
  });
  return prepared.ok ? ok(prepared.value) : err(prepared.error.message);
};

const HOME_HASH_LENGTH = 12;

/** The person's existing profile stays put; other Briefy homes share an id only when their real paths match. */
export const briefyCodexProfile = async (o: { readonly home?: string; readonly env?: Env; readonly create?: boolean } = {}): Promise<Result<string, string>> => {
  const home = o.home ?? homedir(), env = o.env ?? process.env;
  const person = join(home, '.briefy'), briefy = env['BRIEFY_HOME'] ?? person;
  if (briefy.trim() === '' || !isAbsolute(briefy)) return err('Set BRIEFY_HOME to an absolute directory before setting up its native Codex login.');
  const id = await tryCatch(async () => {
    if (briefy === person) return 'briefy';
    const real = await realpath(briefy);
    if (!(await stat(real)).isDirectory()) throw new Error('BRIEFY_HOME must name a directory.');
    return `home-${createHash('sha256').update(real).digest('hex').slice(0, HOME_HASH_LENGTH)}`;
  });
  return id.ok ? codexProfile(id.value, { ...o, home, env }) : err(`Cannot resolve BRIEFY_HOME for its native Codex login: ${id.error.message}`);
};

/** A variable as both CLIs read theirs: empty is unset. */
const named = (env: Env, name: string): string | null => {
  const value = env[name];
  return value === undefined || value === '' ? null : value;
};

/** Codex's home. */
export const codexHome = (env: Env = process.env, home: string = homedir()): string => named(env, 'CODEX_HOME') ?? join(home, '.codex');

/** Claude Code's home. */
export const claudeHome = (env: Env = process.env, home: string = homedir()): string => named(env, 'CLAUDE_CONFIG_DIR') ?? join(home, '.claude');

/** Every installed CLI's own home, as each reads it. */
export const cliHomes = (): readonly string[] => [codexHome(), claudeHome()];

/** Claude Code's switch that keeps its login where it is while its settings and sessions move (2.1.289 to 2.1.295, read
 *  from the binary: `O$` names the Keychain item by it, `Pw` the `.credentials.json` folder). */
const SECURE_STORAGE = 'CLAUDE_SECURESTORAGE_CONFIG_DIR';

/** **A CLI Briefy starts in a folder of its own still finds your login** (task row 106): Claude Code's own switch for
 *  that, set to where your own `claude` keeps its login — the default store (`''`, which the CLI reads as "not moved" and
 *  hands on to its own teammates as such), the folder you moved it to with `CLAUDE_CONFIG_DIR`, or what you set the switch
 *  to yourself. Measured on 2.1.295 with `claude auth status --json`: a folder of its own alone said `loggedIn: false`;
 *  with the switch, `true` on your Max login — no copy, no new sign-in, and Briefy never reads it. A test run's walled
 *  home stays walled: its `CLAUDE_CONFIG_DIR` is what the switch names. */
export const sharedLogin = (env: Env = process.env): Readonly<Record<string, string>> => ({ [SECURE_STORAGE]: env[SECURE_STORAGE] ?? named(env, 'CLAUDE_CONFIG_DIR')?.normalize('NFC') ?? '' });

/** Each walled CLI's home variable, and its folder's name under the walled root. */
const WALLS = { CODEX_HOME: 'codex', CLAUDE_CONFIG_DIR: 'claude' } as const;

/** **No login of the developer's** (task row 83): each CLI's home an empty folder under `root`, for a run that must sign
 *  in nowhere — the unit tests (`vitest.config.ts`) and every eval set but the vendor one (`scripts/evals.sh`). Paths
 *  only (S192): made here, every tool that loads `vitest.config.ts` — knip, an editor — left a root no teardown takes away
 *  (545 of them, 1.6 GB, on 2026-10-17). Whoever runs walled makes the folders first with `raiseWalls`. */
export const walledHomes = (root: string): Readonly<Record<string, string>> => ({
  ...Object.fromEntries(Object.entries(WALLS).map(([name, dir]) => [name, join(root, dir)])),
  // …and Claude Code's login switch on that same walled folder: `sharedLogin` keeps a switch already set, so one inherited
  // from a worker's session — empty for the default store, or a real login's folder — went past the wall.
  [SECURE_STORAGE]: join(root, WALLS.CLAUDE_CONFIG_DIR),
  // …and no key of the developer's (task row 106: a key alone runs Codex now): set empty, so unset to every reader.
  OPENAI_API_KEY: '',
  ANTHROPIC_API_KEY: '',
});

/** Makes the folders `walledHomes` named in `env`, before a walled run starts: Codex refuses a CODEX_HOME that does not
 *  exist. A home left unset would be the developer's own, so that is refused before any folder is made. */
export const raiseWalls = (env: Env): void => {
  const unset = Object.keys(WALLS).filter((name) => named(env, name) === null);
  if (unset.length > 0) throw new Error(`${unset.join(', ')} not walled: walledHomes names each for every walled run`);
  for (const name of Object.keys(WALLS)) mkdirSync(env[name] ?? '', { recursive: true });
};
