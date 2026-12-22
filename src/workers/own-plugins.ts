// **Your own plugins in your agent's room** (task row 87) — mods among them, the first CLI's plugins that "modify deeper
// behavior" (2.1.287). A room's CLI reads its private home and the jail hides yours, where the plugin registry's paths
// point (`own-config.ts`), so each plugin you enabled for yourself is copied whole into the room's home and named to the
// CLI by `--plugin-dir`. Proven on 2.1.292 (2026-10-07), with the room's own flags: "Loaded inline plugin from path: …",
// and a mod's "hooks module … loaded (worker, environment 1, tier user)" — in a session, once its folder is trusted, as
// in your own CLI.
//
// **A plugin that can decide a tool call stays out.** The CLI runs managed hooks, then every hooks module, then the
// settings hooks (its own types, 2.1.286: "[managed settings hooks, ...hooks modules, the other settings hooks]"), and
// the room's never-rule hook is a settings hook: a mod hooking `tool.call`, `tool.check`, `classic.PreToolUse` or `*`
// would answer a call before a never-rule could ask, and so would a plugin's own PreToolUse or PermissionRequest
// command hook beside it. Such a plugin is left out and the room's first line names it. What a mod hooks is the CLI's
// own word (`claude plugin validate --json`, its `gatingHooks`; 0.67 s a plugin, so once per install), never a reading
// of its source; a plugin it cannot vouch for stays out too.
//
// **A plugin whose marketplace holds its manifest** (`"strict": false`: 14 of the official marketplace's 315, most of them
// language servers — your swift-lsp among them) has none in its own folder, and `--plugin-dir` reads that as "a folder
// of plugins (nothing at its top marks it)": nothing loads. Its marketplace entry, less the three fields only a
// marketplace reads (`source`, `category`, `strict`), is written as the manifest of the copy — proven on 2.1.292:
// `validate` passes it, and "Loaded 1 LSP server(s) from plugin: swift-lsp". Each install is made ready once, in
// Briefy's own home (`your-plugins/`), and vetted there; every room clones it from there.
import { execFile } from 'node:child_process';
import { constants, cpSync, mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { stat } from 'node:fs/promises';
import { join } from 'node:path';
import { promisify } from 'node:util';
import { paths } from '../core/paths.js';
import { isObject } from '../core/schema.js';
import { attempt, tryCatch } from '../core/result.js';
import { claudeHome } from '../providers/login-homes.js';
import { notLink } from './jail-paths.js';
import { workerEnv } from './env.js';
import { objectAt, objectIn } from './own-config.js';

/** A plugin you enabled: its id (`name@marketplace`), where it is installed, and — where its folder has none — the
 *  manifest its marketplace holds for it. */
export type OwnPlugin = { readonly id: string; readonly dir: string; readonly manifest?: Readonly<Record<string, unknown>> };
/** Your plugins as a room takes them: the ones it carries, and the ones it left out, with why. */
export type Vetted = { readonly carried: readonly OwnPlugin[]; readonly out: readonly { readonly id: string; readonly why: string }[] };

/** Where a room's copies go in its home: replaced whole at every open, so a plugin you disabled goes with it. */
const COPIES = 'your-plugins';
/** The gating hooks that answer a tool call, as `validate` names them; `*` reaches every one. */
const DECIDING: ReadonlySet<string> = new Set(['tool.call', 'tool.check', 'classic.PreToolUse', 'classic.PermissionRequest', 'classic.*', '*']);
/** A plugin's own command hooks that answer a tool call. */
const DECIDING_COMMANDS = ['PreToolUse', 'PermissionRequest'];
const VALIDATE_MS = 30_000;
const OUTPUT_BYTES = 4_000_000;

const run = promisify(execFile);

const isList = (v: unknown): v is readonly unknown[] => Array.isArray(v);
/** A value that should be a list, as one: anything else is none. */
const listed = (v: unknown): readonly unknown[] => (isList(v) ? v : []);

const MANIFEST = join('.claude-plugin', 'plugin.json');
/** The fields only a marketplace reads. */
const MARKETPLACE_ONLY: ReadonlySet<string> = new Set(['source', 'category', 'strict']);

/** The manifest a marketplace holds for `name@marketplace`: its entry, less what only a marketplace reads — or null. */
const listedManifest = async (dir: string, id: string): Promise<Readonly<Record<string, unknown>> | null> => {
  const [name, market] = id.split('@');
  const where = (await objectIn(join(dir, 'plugins', 'known_marketplaces.json')))?.[market ?? ''];
  const location = isObject(where) ? where['installLocation'] : undefined;
  const listing = typeof location === 'string' ? await objectIn(join(location, '.claude-plugin', 'marketplace.json')) : null;
  const entry = listed(listing?.['plugins']).find((e) => isObject(e) && e['name'] === name);
  return isObject(entry) ? Object.fromEntries(Object.entries(entry).filter(([key]) => !MARKETPLACE_ONLY.has(key))) : null;
};

/** Where a plugin is installed for you — the registry's user-scope entry — or null. */
const installedAt = async (entries: unknown): Promise<string | null> => {
  const mine = listed(entries).find((e) => isObject(e) && e['scope'] === 'user');
  const path = isObject(mine) ? mine['installPath'] : undefined;
  return typeof path === 'string' && (await tryCatch(() => stat(path))).ok ? path : null;
};

/** Each plugin you enabled for yourself, where it is installed: your settings say which, the registry says where — in
 *  the home your own CLI keeps (`login-homes.ts claudeHome`: `CLAUDE_CONFIG_DIR`, else `~/.claude`). */
export const enabledPlugins = async (dir: string = claudeHome()): Promise<readonly OwnPlugin[]> => {
  const [settings, registry] = await Promise.all([objectIn(join(dir, 'settings.json')), objectIn(join(dir, 'plugins', 'installed_plugins.json'))]);
  const enabled = settings?.['enabledPlugins'], installed = registry?.['plugins'];
  if (!isObject(enabled) || !isObject(installed)) return [];
  const each = await Promise.all(Object.entries(enabled).map(async ([id, on]): Promise<readonly OwnPlugin[]> => {
    const at = on === true ? await installedAt(installed[id]) : null;
    if (at === null) return [];
    const manifest = (await tryCatch(() => stat(join(at, MANIFEST)))).ok ? null : await listedManifest(dir, id);
    return [manifest === null ? { id, dir: at } : { id, dir: at, manifest }];
  }));
  return each.flat();
};

/** What `validate --json` printed — on a refusal too, which it prints and exits non-zero on. */
const validated = async (cli: string, dir: string): Promise<string> => {
  try {
    return (await run(cli, ['plugin', 'validate', '--json', dir], { env: workerEnv(), timeout: VALIDATE_MS, maxBuffer: OUTPUT_BYTES })).stdout;
  } catch (e) {
    return isObject(e) && typeof e['stdout'] === 'string' ? e['stdout'] : '';
  }
};

/** The gating hooks a report lists, each by the hook it is. */
const gatingIn = (report: unknown): readonly string[] => {
  const parts = isObject(report) ? [report['manifest'], ...listed(report['contents'])] : [];
  return parts.flatMap((p) => (isObject(p) ? listed(p['gatingHooks']) : [])).flatMap((g) => (isObject(g) && typeof g['hook'] === 'string' ? [g['hook']] : []));
};

/** A plugin's own command hooks file: the default one. */
const commandHooks = (dir: string): readonly string[] => {
  const hooks = objectAt(join(dir, 'hooks', 'hooks.json'))?.['hooks'];
  return isObject(hooks) ? Object.keys(hooks) : [];
};

/** Why a plugin may not ride in a room, or null where it may. */
export const whyOut = (report: unknown, commands: readonly string[]): string | null => {
  if (!isObject(report)) return 'the CLI could not check it';
  const hook = gatingIn(report).find((h) => DECIDING.has(h)) ?? commands.find((c) => DECIDING_COMMANDS.includes(c));
  return hook === undefined ? null : `its ${hook} hook would answer a tool call before a never-rule could ask`;
};

/** A folder name for an id: `frontend-design@market` → `frontend-design_market`. */
const folderOf = (id: string): string => id.replace(/[^\w.-]/gu, '_');

/** An install made ready to load by `--plugin-dir`, in `root`: its folder cloned, and its marketplace's manifest
 *  written where it has none. */
const readied = (p: OwnPlugin, root: string): string => {
  if (!notLink(root)) throw new Error('Plugin staging must use a directory of its own.');
  const to = join(root, folderOf(p.id));
  rmSync(to, { recursive: true, force: true });
  cpSync(p.dir, to, { recursive: true, mode: constants.COPYFILE_FICLONE });
  if (p.manifest !== undefined) {
    mkdirSync(join(to, '.claude-plugin'), { recursive: true });
    writeFileSync(join(to, MANIFEST), JSON.stringify(p.manifest));
  }
  return to;
};

/** Each install's folder made ready and its verdict, kept while the daemon runs: its path names its version. */
const verdicts = new Map<string, { readonly dir: string; readonly why: string | null }>();

const vet = async (cli: string, p: OwnPlugin, root: string): Promise<{ readonly dir: string; readonly why: string | null }> => {
  const known = verdicts.get(p.dir);
  if (known !== undefined) return known;
  const made = attempt(() => readied(p, root));
  if (!made.ok) return { dir: p.dir, why: 'it could not be copied' };
  const printed = await validated(cli, made.value);
  const report = attempt((): unknown => JSON.parse(printed));
  const verdict = { dir: made.value, why: whyOut(report.ok ? report.value : null, commandHooks(made.value)) };
  verdicts.set(p.dir, verdict);
  return verdict;
};

let last: Vetted = { carried: [], out: [] };

/** Your plugins vetted for a room by the CLI that runs it — at its check, before every open (`claude-room.ts ready`).
 *  `dir`: your CLI's home; `root`: where each install is made ready. */
export const vetPlugins = async (cli: string, o: { readonly dir?: string; readonly root?: string } = {}): Promise<Vetted> => {
  const root = o.root ?? join(paths.home, COPIES);
  const verdict = await Promise.all((await enabledPlugins(o.dir)).map(async (p) => ({ id: p.id, ...(await vet(cli, p, root)) })));
  last = { carried: verdict.flatMap((v) => (v.why === null ? [{ id: v.id, dir: v.dir }] : [])), out: verdict.flatMap((v) => (v.why === null ? [] : [{ id: v.id, why: v.why }])) };
  return last;
};

/** The room's first line on what stayed out, '' where nothing did. */
export const leftOutNote = (v: Vetted): string => v.out.map((o) => `${o.id} left out: ${o.why}`).join(' · ');

/** The plugins last vetted, copied into a room's home — cloned, where the disk can — and the flags that name them. */
export const pluginFlags = (home: string, carried: readonly OwnPlugin[] = last.carried): readonly string[] => {
  const copies = join(home, COPIES);
  rmSync(copies, { recursive: true, force: true });
  return carried.flatMap((p) => {
    const to = join(copies, folderOf(p.id));
    const copied = attempt(() => { cpSync(p.dir, to, { recursive: true, mode: constants.COPYFILE_FICLONE }); });
    return copied.ok ? ['--plugin-dir', to] : [];
  });
};
