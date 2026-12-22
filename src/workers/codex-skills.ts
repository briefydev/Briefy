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
import { readdirSync } from 'node:fs';
import { mkdir, readdir, readlink, symlink, unlink } from 'node:fs/promises';
import { homedir } from 'node:os';
import { basename, join, sep } from 'node:path';
import { log } from '../core/log.js';
import { attempt, tryCatch } from '../core/result.js';
import { onPath } from '../providers/cli-bins.js';
import { codexHome } from '../providers/login-homes.js';
import { writtenText } from './jail-written.js';
import { textIn } from './room-home.js';
import { laySkills, skillShares, type Laying } from './skill-links.js';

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

/** The folders of yours a Codex worker's jail reads (`WorkerAdapter.shares`): your skills, where they live. */
export const codexShares = async (from: string = homedir()): Promise<readonly string[]> => skillShares([...yourSkills(from).values()]);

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
  const lines = [...(linked.ok ? [] : [`the repo’s packs left out: ${linked.error.message}`]), ...laid.flat()];
  for (const line of lines) log(`skills, in a Codex worker: ${line}`);
  return lines;
};
