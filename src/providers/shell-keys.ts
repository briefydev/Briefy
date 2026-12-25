// **Your shell's API keys, handed to a daemon already running** (2026-12-11, an outside review of how Briefy reads
// logins). A daemon keeps the environment of the shell that first started it, so a key exported after that read "none"
// until `briefy restart`, while `briefy doctor` in the same shell said it was found. Every `briefy` on this machine now
// hands the key variables of its own shell as it connects (`start.ts connectHere`), and the daemon uses the newest
// (`keys.ts handShellKeys`) — the way an editor's command line passes its environment to the window already open.
//
// They leave the shell only over this machine's own socket (a screen on another machine, `--host`, never sends them),
// and never a key whose shell sends that vendor's calls to another server: that key is the other server's. The rest of
// the shell's environment goes the same way (`shellEnvOf`), held in the daemon's memory alone: to know what in it is a
// secret, and as the environment of the lines typed there (`workers/terminal-env.ts`). This file reads nothing else, so every client can load it.

/** Where a key that is on comes from, as every surface says it (`/models`, the picker, settings, `briefy doctor`): a shell's
 *  wins over a pasted one, so the one in use is never a guess. */
export const KEY_FROM = { env: 'from your shell', sealed: 'pasted with /key' } as const;

/** Each key variable Briefy reads for a vendor (`keys.ts KEYS`), and the variable that would send it to another server. */
export const SHELL_KEYS = {
  anthropic: { env: 'ANTHROPIC_API_KEY', elsewhere: 'ANTHROPIC_BASE_URL' },
  openai: { env: 'OPENAI_API_KEY', elsewhere: 'OPENAI_BASE_URL' },
} as const;

const set = (value: string | undefined): value is string => value !== undefined && value !== '';

/** The keys a shell hands over: each one set whose vendor's calls go to that vendor itself. */
export const shellKeysIn = (env: Readonly<Record<string, string | undefined>>): Readonly<Record<string, string>> =>
  Object.fromEntries(Object.values(SHELL_KEYS).flatMap((k) => {
    const key = env[k.env];
    return set(key) && !set(env[k.elsewhere]) ? [[k.env, key]] : [];
  }));

/** A shell's environment as it is handed over: each variable it has, an empty one too, which a program can read otherwise than one not set. */
export const shellEnvOf = (env: Readonly<Record<string, string | undefined>>): Readonly<Record<string, string>> =>
  Object.fromEntries(Object.entries(env).filter((e): e is [string, string] => e[1] !== undefined));
