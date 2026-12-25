// Whether Codex's own sandbox may keep git from a folder of Briefy's, by each config it is set in.
import { realpathSync } from 'node:fs';
import { join } from 'node:path';
import { afterEach, expect, it, vi } from 'vitest';
import { codexSandbox } from './codex-switches.js';
import { tempDir, writeTree } from './fixture.js';

const PLACES = ['at/config.toml', 'repo/.codex/config.toml', 'system/requirements.toml', 'system/config.toml', 'system/managed_config.toml'];

afterEach(() => { vi.unstubAllEnvs(); });

/** What is said of these files: `at/` is the user's, `repo/` the project's and `system/` an administrator's. */
const saidOf = async (files: Readonly<Record<string, string>>): Promise<string | undefined> => {
  const root = realpathSync(await tempDir());
  vi.stubEnv('CODEX_HOME', join(root, 'at'));
  await writeTree(root, files);
  return (await codexSandbox([join(root, 'repo', '.codex')], { system: join(root, 'system') }))?.replace(`${root}/`, '');
};

it.each(PLACES)('may, by a permission profile made or named in %s', async (file) => {
  const how = `with a permission profile set in ${file}`;
  expect(await saidOf({ [file]: '[permissions.mine]\nextends = ":workspace"\n' })).toBe(how);
  expect(await saidOf({ [file]: 'default_permissions = "mine"\n' })).toBe(how);
});

it.each(PLACES)('may, where %s cannot be read, which is not said of a profile', async (file) => {
  const how = `whose settings in ${file} could not be read`;
  expect(await saidOf({ [file]: '= no toml' })).toBe(how);
  expect(await saidOf({ [`${file}/inner`]: '' })).toBe(how);
});

it('does not where no file is there, or all keep to Codex’s own profiles', async () => {
  const own = 'default_permissions = ":workspace"\nsandbox_mode = "workspace-write"\n[sandbox_workspace_write]\nnetwork_access = true\n';
  expect(await saidOf({})).toBeUndefined();
  expect(await saidOf(Object.fromEntries(PLACES.map((file) => [file, own])))).toBeUndefined();
});
