// A worker's private vendor home (R20 review, B3): the vendor CLI keeps its state under one directory, and that directory
// was readable and writable by every worker — the other vendor's included. Each spawn now gets its own, under Briefy's
// home. Every vendor name stays inside src/workers (R18).
//
// **No login of yours in it** (task row 106, 2026-10-09). Until this row each home was seeded with a copy of your own
// sign-in — Claude Code's from the Keychain, Codex's `auth.json`, Copilot's and Cursor's config — and Anthropic's terms
// forbid exactly that: "developers may not collect, store, or intermediate Claude.ai credentials or session tokens"
// (code.claude.com/docs/en/legal-and-compliance). Now each CLI reaches its login its own vendor's way: Claude Code reads
// yours itself (`login-homes.ts sharedLogin`), Codex runs on Briefy's own Sign in with ChatGPT token or your key, and the
// others on a key you made for their agents (`harness/room-login.ts`). What earlier versions put in a home is removed
// from every home once (`login-sweep.ts`).
import { existsSync, mkdirSync, readFileSync, rmSync } from 'node:fs';
import { readdir, readFile, rm } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { paths } from '../core/paths.js';
import { attempt, err, ok, tryCatch, type Result } from '../core/result.js';
import { codexHome } from '../providers/login-homes.js';
import type { AdapterId } from './adapter.js';
import { FACTS_DIR } from './browser-asks.js';
import { sandboxCopy, seeAdministered } from './codex-copy.js';
import { answersOf } from './hooks.js';
import { foldersMade, writeMade } from './room-home.js';
import { notLink, putAwayAsync, realFoldersAsync } from './jail-paths.js';
import { jailWritten } from './jail-written.js';

/** Where each CLI keeps its state in a home of its own: the folder under it. `settings`: a file of your own CLI's that
 *  is no login and that a worker reads as you set it — Codex's `config.toml` (your model, your servers), in
 *  the sandbox without what signs you in to a model provider (`codex-copy.ts`). `gone`: what a home was given before and is never again — removed at each seeding, so a room reopened on a home made then holds no
 *  copy (Gemini's Google sign-in, task row 26; OpenCode's and Amp's key files, task row 49). */
type Seed = { readonly dir: string; readonly settings?: { readonly from: () => string; readonly file: string }; readonly gone?: readonly string[] };
const SEEDS: Readonly<Partial<Record<AdapterId, Seed>>> = {
  'claude-code': { dir: '.claude' },
  // Claude Code on your key (task row 126): the same home, no sign-in in it.
  'claude-code-key': { dir: '.claude' },
  codex: { dir: '.codex', settings: { from: () => join(codexHome(), 'config.toml'), file: 'config.toml' } },
  'codex-native': { dir: '.codex' },
  gemini: { dir: '.gemini', gone: ['oauth_creds.json', 'google_accounts.json', 'gemini-credentials.json'].map((file) => join('.gemini', file)) },
  copilot: { dir: '.copilot' },
  cursor: { dir: '.cursor' },
  opencode: { dir: join('.local', 'share', 'opencode'), gone: [join('data', 'opencode', 'auth.json')] },
  amp: { dir: join('.local', 'share', 'amp'), gone: [join('data', 'amp', 'secrets.json')] },
  // Aider keeps no login of its own; its room still needs a home it can write its histories into.
  aider: { dir: '.aider' },
  kilo: { dir: join('.local', 'share', 'kilo') },
  pi: { dir: join('.pi', 'agent') },
  droid: { dir: '.factory' },
  qwen: { dir: '.qwen' },
  kimi: { dir: '.kimi-code' },
  grok: { dir: '.grok' },
  crush: { dir: join('.local', 'share', 'crush') },
  goose: { dir: join('.config', 'goose') },
};

/** **The login copies earlier versions left in a home** (task row 106): Claude Code's, Codex's, Copilot's and Cursor's,
 *  by the names they were written under — removed once from every home, a Copilot or Cursor home's own config with it
 *  (the CLI writes its own again). */
export const COPIED_LOGINS: Readonly<Partial<Record<AdapterId, readonly string[]>>> = {
  'claude-code': ['.credentials.json'],
  codex: ['auth.json', 'briefy-room-ca.pem'],
  copilot: ['config.json'],
  cursor: ['cli-config.json'],
};

/** How the CLI of a home runs: in the sandbox, unless it is known to be `open`. */
type Runs = { readonly open?: boolean };
/** A home freshly seeded: what it lost removed, your settings copied in — your own, for its owner alone. */
export const seedHome = (home: string, adapter: AdapterId, { open = false }: Runs = {}): void => {
  const seed = SEEDS[adapter];
  for (const file of seed?.gone ?? []) {
    const target = join(home, file);
    foldersMade(dirname(target));
    rmSync(target, { force: true });
  }
  const settings = seed?.settings;
  if (settings === undefined) return;
  const from = settings.from();
  const read = attempt(() => readFileSync(from, 'utf8'));
  if (!read.ok) return;
  const text = open ? read.value : sandboxCopy(read.value);
  writeMade(join(home, settings.file), text);
};

/** **What a worker's CLI fetched for plugins no worker runs** (task row 86), by the folders it fetched them into. A Codex
 *  worker starts with plugins off (`codex.ts`, task row 83) and a Claude worker clones no marketplace (`claude-home.ts`),
 *  but each home made before kept its copy, and a worker's id — so its home — is used again for good: 293 MB across
 *  142 homes on 2026-10-07. Never a room's home: a room is your CLI as you run it. */
const WORKER_PLUGINS: Readonly<Record<string, readonly string[]>> = { codex: ['plugins', 'cache'], 'claude-code': ['plugins'] };
const WORKER_HOME = /^(.+)-\d+$/u;

/** Cleanup visits real child directories only. A linked root or child can be a vendor-owned native profile. */
export const vendorHomes = async (vendor: string): Promise<readonly string[]> => {
  if (!notLink(vendor)) return [];
  const homes = await tryCatch(() => readdir(vendor, { withFileTypes: true }));
  return homes.ok ? homes.value.filter((home) => home.isDirectory()).map((home) => home.name) : [];
};

/** Remove those folders from every worker's home under `vendor` (`$BRIEFY_HOME/vendor`); the homes it cleared. */
export const forgetWorkerPlugins = async (vendor: string): Promise<readonly string[]> => {
  const cleared: string[] = [];
  for (const home of await vendorHomes(vendor)) {
    const there = (WORKER_PLUGINS[WORKER_HOME.exec(home)?.[1] ?? ''] ?? []).map((dir) => join(vendor, home, dir)).filter((dir) => existsSync(dir));
    if (there.length === 0) continue;
    await Promise.all(there.map((dir) => rm(dir, { recursive: true, force: true })));
    cleared.push(home);
  }
  return cleared;
};

/** Native task legs get separate facts namespaces even if a worker id is reused; rooms retain their homes. */
export const vendorHomeFor = (workerId: string, adapter: AdapterId, assignment?: string, runs: Runs = {}): string | null => {
  if (SEEDS[adapter] === undefined) return null;
  const home = join(paths.home, 'vendor', adapter === 'codex-native' && assignment !== undefined ? `${workerId}-${assignment}` : workerId);
  foldersMade(home);
  seedHome(home, adapter, runs);
  return home;
};

/** Your settings as they are, or null where you have none. */
const settingsText = async (from: string): Promise<string | null> => {
  const read = await tryCatch(() => readFile(from, 'utf8'));
  if (read.ok) return read.value;
  if ('code' in read.error && read.error.code === 'ENOENT') return null;
  throw read.error;
};

/** **A chat's own home for its CLI** (`providers/codex-jail.ts`), made without blocking the daemon: your settings copied
 *  in as a sandboxed worker's are, never your login. The CLI writes in it from inside the sandbox, which pins the home itself,
 *  so every folder down to it is made a folder of its own and the settings are written as a jail-written file is: never
 *  through a link or a second name left in their place. */
export const chatHomeFor = async (name: string, adapter: AdapterId): Promise<Result<string, string>> => {
  const vendor = join(paths.home, 'vendor'), home = join(vendor, name), settings = SEEDS[adapter]?.settings;
  const made = await tryCatch(async () => {
    await realFoldersAsync(vendor, home);
    const text = settings === undefined ? null : await settingsText(settings.from());
    if (settings === undefined || text === null) return;
    await putAwayAsync(join(home, settings.file), { file: true });
    await seeAdministered();
    const wrote = await jailWritten(home).write(settings.file, sandboxCopy(text));
    if (!wrote.ok) throw wrote.error;
  });
  return made.ok ? ok(home) : err(`Briefy could not make the chat’s Codex home: ${made.error.message}`);
};

/** A worker's home and the folder its hooks and asks write into, made, for the jail to pin: the daemon reaches into
 *  that folder by its path (`jail-written.ts`), so neither may be moved, removed or replaced from inside. */
export const factsHeld = (home: string | null): readonly string[] => {
  if (home === null) return [];
  const facts = join(home, FACTS_DIR);
  foldersMade(facts);
  return [home, facts];
};

/** The jail's line for a worker's home (task row 116): the folder the daemon answers its hooks in, made — a jail is drawn
 *  around what is there — or none for a worker with no home. */
export const answersFor = (home: string | null): { readonly answers?: string } => {
  if (home === null) return {};
  const answers = answersOf(join(home, FACTS_DIR));
  mkdirSync(answers, { recursive: true });
  return { answers };
};
