// The skills a Codex room leaves off (task row 36): one whose `allowed-tools` names a command the room cannot run.
// Codex loads skills beside its home as well as in it — `~/.agents/skills` as yours, and the worktree's `.agents/skills`
// and `.codex/skills` as the repo's, an untrusted folder's too ("Skills still load", its own Folder access screen) —
// so the room's private home does not keep them out. Another app's skills land there: Superset wrote 13 into
// `~/.agents/skills`, and a room's Codex asked to open a site took its `superset-browser`, found no `superset`, then
// asked to install a desktop driver. Each was measured on 0.157.1 through `codex app-server`'s `skills/list`: those
// roots, and `-c skills.config=[{path, enabled = false}]` reading the skill as off while a `[[skills.config]]` of
// your own config stays as it was.
//
// **Briefy's packs reach a Codex worker in its home** (`packs.ts`): Codex reads `$CODEX_HOME/skills` as yours too
// (scope "user", measured on 0.166.0 and the SDK's own 0.160.0 through `skills/list`), and follows a link there, one
// folder deep, to a folder of skills. So each pack's `skills` folder is linked into the worker's private home as
// `skills/briefy-<pack>`: the same files the first CLI is handed as a plugin, read where the jail already lets them be
// read, and copied nowhere. A `-c skills.config` path names a skill to turn off; it adds none outside those roots.
//
// **Your own skills reach the worker where they live** (`handSkills`, `skill-links.ts`): those of your Codex home and
// of `~/.agents/skills`, each laid out in the worker's home as `skills/yours-codex/<skill>` and
// `skills/yours-agents/<skill>`, two folders deep as a pack's are. Its jail reads them and never writes them
// (`codexShares`). Measured on 0.177.1 through `skills/list`: each skill there is read as yours, and the `.system`
// folder your Codex keeps its own skills in is passed over, the worker's own taking its place.
//
// **A plugin you enabled comes as its skills** (`yourPlugins`): the plugins feature itself stays off in a worker, where it
// fetches a catalog into each home and loads a plugin's hooks, servers and apps as well. Measured on 0.166.0 through
// `skills/list`: Codex loads the plugins its config enables and no other in its cache, from the version named `local`,
// else the newest; and with the feature off it reads their skills laid out in the home as yours, by their own names.
import { readdirSync } from 'node:fs';
import { mkdir, readdir, readlink, realpath, rm, symlink, unlink } from 'node:fs/promises';
import { parse as parseToml } from 'smol-toml';
import { homedir } from 'node:os';
import { basename, join, normalize, sep } from 'node:path';
import { log } from '../core/log.js';
import { attempt, tryCatch } from '../core/result.js';
import { onPath } from '../providers/cli-bins.js';
import { isObject } from '../core/schema.js';
import { codexHome } from '../providers/login-homes.js';
import { objectIn } from './own-config.js';
import { wholeWritten, writtenText } from './jail-written.js';
import { textIn } from './room-home.js';
import { SKILL_DEEP, stampOf } from './setup-stamp.js';
import { laySkills, skillFiles, skillShares, type Laying, type Root } from './skill-links.js';

/** The folders Codex reads skills from, a room's worktree at `cwd`: yours, then the repo's. */
const roots = (cwd: string, home: string): readonly string[] => [join(home, '.agents', 'skills'), join(cwd, '.agents', 'skills'), join(cwd, '.codex', 'skills')];

/** The commands a skill's front matter allows itself, `Bash(superset browser:*)` → `superset`: a path or a variable
 *  (`bash ${CLAUDE_SKILL_DIR}/…` names `bash`) is the shell's to find, not a command of its own. */
export const commandsOf = (skill: string): readonly string[] => {
  const front = /^---\n([\s\S]*?)\n---/u.exec(skill)?.[1] ?? '';
  const allowed = /^allowed-tools:(.*(?:\n[ \t].*)*)/mu.exec(front)?.[1] ?? '';
  return [...allowed.matchAll(/Bash\(\s*([^\s:)]+)/gu)].map((m) => m[1] ?? '').filter((c) => c !== '' && !/[$/]/u.test(c));
};

/** Every skill under the roots whose allowed commands are not all on the room's PATH: the `SKILL.md` Codex keys it by. */
export const unrunnable = (cwd: string, home: string = homedir(), found: (command: string) => boolean = (c) => onPath(c) !== null): readonly string[] =>
  roots(cwd, home).flatMap((root) => {
    const dirs = attempt(() => readdirSync(root));
    return (dirs.ok ? dirs.value : [])
      .map((dir) => join(root, dir, 'SKILL.md'))
      .filter((file) => commandsOf((file.startsWith(`${cwd}${sep}`) ? writtenText(file) : textIn(file)) ?? '').some((c) => !found(c)));
  });

/** Those skills off, as one `-c` for the room's command line; nothing where none is. */
export const skillsOff = (files: readonly string[]): readonly string[] =>
  files.length === 0 ? [] : ['-c', `skills.config=[${files.map((f) => `{path = ${JSON.stringify(f)}, enabled = false}`).join(', ')}]`];

/** A link of Briefy's own in a worker's Codex home: one pack's skills. */
const PACK_LINK = 'briefy-';

/** Your skill folders, each by the folder that holds them in a worker's home, named apart from any pack's link: your
 *  own Codex home's, and the one Codex reads from your home, where skill installers keep theirs. */
const yourSkills = (from: string): ReadonlyMap<string, string> =>
  new Map([['yours-codex', join(codexHome(process.env, from), 'skills')], ['yours-agents', join(from, '.agents', 'skills')]]);

/** A plugin you enabled: its id, where it is installed, the folders its skills lie in, and what of it a worker does not load. */
type CodexPlugin = { readonly id: string; readonly dir: string; readonly skills: readonly string[]; readonly left: readonly string[] };
/** The version Codex takes of a plugin before any other: one installed from a folder of yours. */
const LOCAL = 'local';
/** Two versions in Codex's order: by their numbers, a release over its own pre-releases. */
const byVersion = (a: string, b: string): number => {
  const [one = '', ...before] = a.split('-'), [other = '', ...after] = b.split('-');
  return one.localeCompare(other, 'en', { numeric: true }) || Number(before.length === 0) - Number(after.length === 0) || a.localeCompare(b, 'en', { numeric: true });
};
/** What a Codex plugin holds beside its skills, by its manifest's field and by the file it lies in without one. */
const BESIDE: Readonly<Record<string, string>> = { hooks: 'hooks', mcpServers: '.mcp.json', apps: '.app.json' };

/** The folder of the version Codex loads of `name`, or null where none is installed. */
const installedAt = async (at: string): Promise<string | null> => {
  const entries = await tryCatch(() => readdir(at, { withFileTypes: true }));
  const versions = entries.ok ? entries.value.filter((e) => e.isDirectory()).map((e) => e.name).sort(byVersion) : [];
  const version = versions.find((v) => v === LOCAL) ?? versions.at(-1);
  return version === undefined ? null : join(at, version);
};

/** The folders a manifest names for its skills, as Codex reads them (0.166.0): each `./` path to a folder below the plugin's
 *  own, or the usual one where it names none so. */
const skillFolders = (said: unknown): readonly string[] => {
  const listed: readonly unknown[] = Array.isArray(said) ? said : [said];
  const named = listed.filter((path) => typeof path === 'string').filter((path) => path.startsWith('./') && !path.split('/').includes('..') && normalize(path) !== './');
  return named.length === 0 ? ['skills'] : named;
};

/** The plugin `id` as it is installed in your Codex home, or why it stays out. */
export const pluginAt = async (home: string, id: string): Promise<CodexPlugin | string> => {
  const [name = '', market = ''] = id.split('@');
  if ([name, market].some((part) => part === '' || part.startsWith('.') || basename(part) !== part)) return `your plugin ${id} left out: its name is no folder name`;
  const dir = await installedAt(join(home, 'plugins', 'cache', market, name));
  if (dir === null) return `your plugin ${id} left out: it is not installed`;
  const manifest = (await objectIn(join(dir, '.codex-plugin', 'plugin.json'))) ?? {}, entries = await readdir(dir);
  const skills = skillFolders(manifest['skills']).map((path) => join(dir, path));
  return { id, dir, skills, left: Object.entries(BESIDE).flatMap(([field, file]) => (field in manifest || entries.includes(file) ? [field] : [])) };
};

/** The plugins your Codex config enables, and a line for each that cannot come. */
const yourPlugins = async (from: string): Promise<{ readonly plugins: readonly CodexPlugin[]; readonly out: readonly string[] }> => {
  const home = codexHome(process.env, from);
  // Resolved first: yours may be a link into your dotfiles, which the checked read refuses.
  const config = await tryCatch(async (): Promise<unknown> => parseToml((await wholeWritten(await realpath(join(home, 'config.toml')))).toString('utf8')));
  const table = config.ok && isObject(config.value) && isObject(config.value['plugins']) ? config.value['plugins'] : {};
  const enabled = Object.entries(table).filter(([, p]) => isObject(p) && p['enabled'] === true).map(([id]) => id);
  const found = await Promise.all(enabled.map((id) => pluginAt(home, id)));
  return { plugins: found.filter((p) => typeof p !== 'string'), out: found.filter((p) => typeof p === 'string') };
};

const pluginRoots = (plugins: readonly CodexPlugin[]): readonly Root[] => plugins.flatMap((p) => p.skills.map((root) => ({ root, within: p.dir, whose: `your plugin ${p.id}’s skill` })));

/** The folders of yours a Codex worker's jail reads (`WorkerAdapter.shares`): your skills and your plugins', where they live. */
export const codexShares = async (from: string = homedir()): Promise<readonly string[]> =>
  skillShares([...yourSkills(from).values()], pluginRoots((await yourPlugins(from)).plugins));

/** The skills those folders hold, for a worker told of them (`native-skills.ts`), and what of yours stays out. */
export const yourSkillFiles = async (reads: Laying['reads'], from: string = homedir()): ReturnType<typeof skillFiles> => {
  const { plugins, out } = await yourPlugins(from);
  const read = await skillFiles([...[...yourSkills(from).values()].map((root) => ({ root })), ...pluginRoots(plugins)], reads);
  return { files: read.files, out: [...out, ...read.out] };
};

/** The stamp of the skills of yours a Codex worker's home is laid out from (`WorkerAdapter.setup`). */
export const codexSetup = async (_cwd: string, from: string = homedir()): Promise<string> => {
  const found = await yourPlugins(from);
  return stampOf(found, [...yourSkills(from).values(), ...found.plugins.flatMap((p) => p.skills)].map((at) => ({ at, deep: SKILL_DEEP })));
};

/** Your plugins' skills laid out in `to`, replaced whole, a folder to a plugin; returns what stays out, and why. */
const layPlugins = async (to: string, o: { readonly reads: Laying['reads']; readonly from: string }): Promise<readonly string[]> => {
  const { plugins, out } = await yourPlugins(o.from), gone = await tryCatch(() => rm(to, { recursive: true, force: true }));
  if (!gone.ok) return [`your plugins’ skills stay as an earlier worker left them: ${gone.error.message}`];
  const laid = await Promise.all(plugins.map(async (p) => [
    ...(await Promise.all(p.skills.map((root, i) => laySkills(root, join(to, i === 0 ? p.id : `${p.id}-${String(i + 1)}`), { reads: o.reads, within: p.dir, whose: `your plugin ${p.id}’s skill` })))).flat(),
    ...(p.left.length === 0 ? [] : [`your plugin ${p.id} loads its skills alone in a Codex worker; its ${p.left.join(', ')} load nothing there`]),
  ]));
  return [...out, ...laid.flat()];
};

/** The repo's packs as links in a worker's `skills`, a link of Briefy's to a pack no longer handed taken away. */
const linkPacks = async (skills: string, packs: readonly string[]): Promise<void> => {
  const wanted = new Map(packs.map((dir) => [`${PACK_LINK}${basename(dir)}`, join(dir, 'skills')]));
  await mkdir(skills, { recursive: true });
  const stale = (await readdir(skills, { withFileTypes: true })).filter((entry) => entry.isSymbolicLink() && entry.name.startsWith(PACK_LINK) && !wanted.has(entry.name));
  await Promise.all(stale.map((entry) => unlink(join(skills, entry.name))));
  await Promise.all([...wanted].map(async ([name, target]) => {
    const link = join(skills, name), was = await tryCatch(() => readlink(link));
    if (was.ok && was.value === target) return;
    if (was.ok) await unlink(link);
    await symlink(target, link);
  }));
};

/** **The repo's packs and your own skills, as skills of a Codex worker's home**: `<home>/skills/briefy-<pack>` links to
 *  each pack's `skills` folder, and your skills are laid out beside them as its jail reads them (`reads`). What cannot be
 *  handed is returned, to be said on the worker's first turn (`setup-said.ts`) as well as in the daemon's log, and the
 *  turn goes on without it, as a plugin folder the first CLI cannot read would. */
export const handSkills = async (home: string | null, packs: readonly string[], o: Pick<Laying, 'reads'> & { readonly from?: string }): Promise<readonly string[]> => {
  if (home === null) return [];
  const skills = join(home, 'skills');
  const linked = await tryCatch(() => linkPacks(skills, packs));
  const laid = await Promise.all([...yourSkills(o.from ?? homedir())].map(([name, root]) => laySkills(root, join(skills, name), { reads: o.reads })));
  const plugins = await layPlugins(join(skills, 'yours-plugins'), { reads: o.reads, from: o.from ?? homedir() });
  const lines = [...(linked.ok ? [] : [`the repo’s packs left out: ${linked.error.message}`]), ...laid.flat(), ...plugins];
  for (const line of lines) log(`skills, in a Codex worker: ${line}`);
  return lines;
};
