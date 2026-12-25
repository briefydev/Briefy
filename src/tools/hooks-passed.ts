// **The hooks a line of the git tool went past, named on its answer**: a commit that reads as if its pre-commit had passed
// is no proof of anything. No hook file runs there (`git-shut.ts`), nor a hook the git settings name whose program a
// shell line could change (`git-programs.ts`).
import { access, constants } from 'node:fs/promises';
import { join } from 'node:path';
import { tryCatch } from '../core/result.js';
import { programsOf } from '../harness/git-programs.js';
import { SHUT } from '../harness/git-shut.js';
import { gitIn } from '../workers/worktree.js';
import { gitPlaces } from './held-places.js';

/** The hooks git would have run for a verb, by its own names for them (`git help hooks`). */
const HOOKS_OF: ReadonlyMap<string, readonly string[]> = new Map([
  ['commit', ['pre-commit', 'prepare-commit-msg', 'commit-msg', 'post-commit']],
  ['merge', ['pre-merge-commit', 'prepare-commit-msg', 'commit-msg', 'post-merge']],
  ['push', ['pre-push']],
]);
const PLACED: ReadonlySet<string> = new Set([...HOOKS_OF.values()].flat());
const YOURS = 'run what it checks yourself, and do not say it passed';

/** The hooks that git's options `replaced` (`git-programs.ts overrideOf`), by their names in the settings. */
const replacedIn = (options: readonly string[]): readonly string[] =>
  [...new Set(options.flatMap((option) => /^hook\.(.+)\.command=true$/iu.exec(option)?.[1] ?? []))];
const settingsSaid = (hooks: readonly string[]): string =>
  hooks.length === 0 ? '' : `\nnot run: ${hooks.join(', ')}. No hook runs in this tool whose program a command here could change: ${YOURS}`;
/** …of the options a submodule's line ran with, each of which may be a hook of any submodule it entered. */
export const replacedSaid = (options: readonly string[]): string => settingsSaid(replacedIn(options).map((name) => `hook.${name}.command`));

const filesPassed = async (repo: string, events: readonly string[]): Promise<string> => {
  const places = events.length === 0 ? null : await gitPlaces(repo);
  if (!places?.ok) return '';
  const { hooks } = places.value;
  const there = await Promise.all(events.map(async (name) => ((await tryCatch(() => access(join(hooks, name), constants.X_OK))).ok ? [name] : [])));
  const found = there.flat();
  return found.length === 0 ? '' : `\nnot run: this repo’s own ${found.join(', ')} (in ${hooks}). No hook file runs in this tool: ${YOURS}`;
};

const OFF = /^(?:false|no|off|0)$/iu;
/** Those the settings name, with what each is set for: one for this verb, or for an event no verb above places. */
const settingsPassed = async (repo: string, events: readonly string[]): Promise<string> => {
  const listed = await gitIn(repo, ['config', '--list', '-z'], { closed: SHUT });
  const set = (listed.ok ? listed.value.split('\0') : []).filter((entry) => entry.startsWith('hook.'));
  if (set.length === 0) return '';
  const valuesOf = (key: string): readonly string[] => set.flatMap((entry) => (entry.startsWith(`${key}\n`) ? [entry.slice(key.length + 1)] : []));
  return settingsSaid(replacedIn((await programsOf(repo)).overrides).flatMap((name) => {
    const all = valuesOf(`hook.${name}.event`);
    // An empty event takes back those before it.
    const mine = all.slice(all.lastIndexOf('') + 1).filter((event) => events.includes(event) || !PLACED.has(event));
    return mine.length === 0 || OFF.test(valuesOf(`hook.${name}.enabled`).at(-1) ?? '') ? [] : [`hook.${name}.command, set for ${mine.join(' and ')}`];
  }));
};

/** What a line that went through, by its `verb`, says of the hooks it went past; '' where there is none. */
export const hooksPassed = async (repo: string, verb: string): Promise<string> => {
  const events = HOOKS_OF.get(verb) ?? [];
  const [files, settings] = await Promise.all([filesPassed(repo, events), settingsPassed(repo, events)]);
  return `${files}${settings}`;
};
