// Whether the CLI's own sandbox may be on: read in the user's settings, a project's and an organization's.
import { afterEach, describe, expect, it, vi } from 'vitest';
import { join } from 'node:path';
import { ownSandbox } from './claude-switches.js';
import { tempDir, writeTree } from './fixture.js';

const ON = JSON.stringify({ sandbox: { enabled: true } });
const OFF = JSON.stringify({ sandbox: { enabled: false, filesystem: { denyRead: ['~/'] } }, permissions: { deny: ['Read(./.env)'] } });
const SWITCHED = 'on by the setting sandbox.enabled', UNREAD = 'whose settings could not be read';
const PROFILE = 'user/com.anthropic.claudecode.plist';

afterEach(() => { vi.unstubAllEnvs(); });

/** How it is on, with these files: `user/` holds the user's settings and a configuration profile, which says `profile`. */
const boxed = async (files: Readonly<Record<string, string>>, profile: () => Promise<string> = () => Promise.resolve('{}')): Promise<string | undefined> => {
  const root = await tempDir();
  await writeTree(root, files);
  vi.stubEnv('CLAUDE_CONFIG_DIR', join(root, 'user'));
  return ownSandbox([join(root, 'project')], { managed: join(root, 'managed'), profiles: () => [join(root, 'user')], profileJson: profile });
};

describe('the CLI’s own sandbox', () => {
  it.each(['user/settings.json', 'user/remote-settings.json', 'project/.claude/settings.json', 'project/.claude/settings.local.json', 'managed/managed-settings.json', 'managed/managed-settings.d/10-tools.json'])('is on by the switch in %s, and off by whatever else is set there', async (file) => {
    expect([await boxed({ [file]: ON }), await boxed({ [file]: OFF })]).toEqual([SWITCHED, undefined]);
  });

  it('is on by the switch in a configuration profile', async () => {
    const said = (text: string): Promise<string | undefined> => boxed({ [PROFILE]: 'a property list' }, () => Promise.resolve(text));
    expect([await said(ON), await said(OFF)]).toEqual([SWITCHED, undefined]);
  });

  it.each([
    ['a file is no JSON', { 'managed/managed-settings.d/10.json': '{' }], ['a program makes an organization’s settings', { 'managed/managed-settings.json': JSON.stringify({ policyHelper: { path: '/opt/policy' } }) }],
    ['an entry is no file', { 'managed/managed-settings.d/10.json/inner': OFF }], ['a profile cannot be read', { [PROFILE]: 'a property list' }],
  ])('may be on where %s, which is not said of the setting', async (_where, files) => {
    const profile = (): Promise<string> => Promise.reject(new Error('no such tool'));
    expect(await boxed(files, profile)).toBe(UNREAD);
    expect(await boxed({ ...files, 'user/settings.json': ON }, profile)).toBe(SWITCHED);
  });

  it('is off where nothing is set, or a file of the CLI’s settings is empty', async () => {
    expect([await boxed({}), await boxed({ 'user/settings.json': '' })]).toEqual([undefined, undefined]);
  });
});
