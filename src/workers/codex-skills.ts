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
import { readdirSync } from 'node:fs';
import { mkdir, readdir, readlink, symlink, unlink } from 'node:fs/promises';
import { homedir } from 'node:os';
import { basename, join } from 'node:path';
import { log } from '../core/log.js';
import { attempt, tryCatch } from '../core/result.js';
import { onPath } from '../providers/cli-bins.js';
import { textIn } from './room-home.js';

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
      .filter((file) => commandsOf(textIn(file) ?? '').some((c) => !found(c)));
  });

/** Those skills off, as one `-c` for the room's command line; nothing where none is. */
export const skillsOff = (files: readonly string[]): readonly string[] =>
  files.length === 0 ? [] : ['-c', `skills.config=[${files.map((f) => `{path = ${JSON.stringify(f)}, enabled = false}`).join(', ')}]`];

/** A link of Briefy's own in a worker's Codex home: one pack's skills. */
const PACK_LINK = 'briefy-';

/** **The repo's packs, as skills of a Codex worker's home**: `<home>/skills/briefy-<pack>` links to each pack's
 *  `skills` folder, and a link of Briefy's to a pack no longer handed is taken away. A link that cannot be made is
 *  said in the daemon's log and the turn goes on without it, as a plugin folder the first CLI cannot read would. */
export const packSkills = async (home: string | null, packs: readonly string[]): Promise<void> => {
  if (home === null) return;
  const skills = join(home, 'skills');
  const wanted = new Map(packs.map((dir) => [`${PACK_LINK}${basename(dir)}`, join(dir, 'skills')]));
  const linked = await tryCatch(async () => {
    await mkdir(skills, { recursive: true });
    const stale = (await readdir(skills, { withFileTypes: true })).filter((entry) => entry.isSymbolicLink() && entry.name.startsWith(PACK_LINK) && !wanted.has(entry.name));
    await Promise.all(stale.map((entry) => unlink(join(skills, entry.name))));
    await Promise.all([...wanted].map(async ([name, target]) => {
      const link = join(skills, name), was = await tryCatch(() => readlink(link));
      if (was.ok && was.value === target) return;
      if (was.ok) await unlink(link);
      await symlink(target, link);
    }));
  });
  if (!linked.ok) log(`packs: ${home} could not be handed its skills — ${linked.error.message}`);
};
