// A project with a checkout of it the way Briefy cuts one, whose user's git reads a config and an ignore file of the test's.
import { existsSync, realpathSync } from 'node:fs';
import { mkdir, writeFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { vi } from 'vitest';
import { pinFromRepo } from './daemon-git.js';
import { gitIn, tempDir, tempRepo } from './fixture.js';

type Project = { readonly repo: string; readonly checkout: string; /** The user's own settings for the project. */ readonly file: string; /** The user's git ignore file. */ readonly ignore: string };
/** The environment is stubbed for every git after it, until `vi.unstubAllEnvs`. */
export const localProject = async (): Promise<Project> => {
  const repo = realpathSync(await tempRepo()), away = await tempDir(), checkout = join(away, 'worker-1'), config = join(away, 'gitconfig'), ignore = join(away, 'ignore');
  await writeFile(config, `[core]\n\texcludesFile = ${ignore}\n`);
  vi.stubEnv('GIT_CONFIG_GLOBAL', config);
  await keepTrust({});
  gitIn(repo, ['worktree', 'add', '-q', '--detach', checkout]);
  const pinned = await pinFromRepo(checkout, repo);
  if (!pinned.ok) throw pinned.error;
  return { repo, checkout, file: join(repo, '.claude', 'settings.local.json'), ignore };
};
/** What the user's own CLI keeps of the folders they trust, in a home of the test's until `vi.unstubAllEnvs`: the text as it
 *  is, or the folders by their paths. */
export const keepTrust = async (kept: string | Readonly<Record<string, unknown>>): Promise<void> => {
  const home = await tempDir();
  vi.stubEnv('CLAUDE_CONFIG_DIR', home);
  await writeFile(join(home, '.claude.json'), typeof kept === 'string' ? kept : JSON.stringify({ projects: kept }));
};
/** `settings` as the file holds them: the text as it is, or a value as JSON. */
export const keepLocal = async (file: string, settings: unknown): Promise<void> => {
  if (!existsSync(dirname(file))) await mkdir(dirname(file));
  await writeFile(file, typeof settings === 'string' ? settings : JSON.stringify(settings));
};
