// Whether an organization's settings on the machine set the CLI's telemetry up already.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { mkdir, writeFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { telemetrySet } from './claude-telemetry.js';
import { tempDir } from './fixture.js';

const SET = JSON.stringify({ env: { OTEL_METRICS_EXPORTER: 'otlp' } }), OTHER = JSON.stringify({ env: { EDITOR: 'vi' } });
const PROFILE = 'com.anthropic.claudecode.plist';

beforeEach(async () => { vi.stubEnv('CLAUDE_CONFIG_DIR', await tempDir()); });
afterEach(() => { vi.unstubAllEnvs(); });

/** A machine of its own with these files on it, and each profile that was read as JSON. */
const machine = async (files: Readonly<Record<string, string>>, profileJson: () => Promise<string> = () => Promise.resolve('{}')): Promise<{ readonly set: boolean; readonly read: readonly string[] }> => {
  const root = await tempDir(), read: string[] = [];
  for (const [name, text] of Object.entries(files)) {
    await mkdir(dirname(join(root, name)), { recursive: true });
    await writeFile(join(root, name), text);
  }
  const set = await telemetrySet({}, { managed: join(root, 'managed'), profiles: () => [join(root, 'all'), join(root, 'user')], profileJson: (path) => { read.push(path.slice(root.length + 1)); return profileJson(); } });
  return { set, read };
};

describe('telemetry that an organization sets up', () => {
  it.each([
    ['nowhere', {}, false], ['in its file', { 'managed/managed-settings.json': SET }, true], ['not in its file, which names something else', { 'managed/managed-settings.json': OTHER }, false],
    ['in settings that a program of the organization makes', { 'managed/managed-settings.json': JSON.stringify({ policyHelper: { path: '/opt/policy' } }) }, true],
    ['in settings for one system', { 'managed/managed-settings.json': JSON.stringify({ policyHelpers: { macos: { defaultSettings: { env: { OTEL_METRICS_EXPORTER: 'otlp' } } } } }) }, true],
    ['in one of its drop-in files', { 'managed/managed-settings.json': OTHER, 'managed/managed-settings.d/10-tools.json': OTHER, 'managed/managed-settings.d/20-telemetry.json': SET }, true],
    ['not in a file of that folder the CLI does not read', { 'managed/managed-settings.d/telemetry.txt': SET }, false],
    ['in a file that is no JSON, which counts as one that does', { 'managed/managed-settings.d/10.json': '{' }, true],
    ['in an entry of that folder that cannot be read, which counts as one that does', { 'managed/managed-settings.d/10.json/inner': SET }, true],
  ])('is found %s', async (_where, files, set) => {
    expect((await machine(files)).set).toBe(set);
  });

  it.each([[SET, true], [OTHER, false]])('is found in the copy the CLI keeps of the settings served to it: %s', async (text, set) => {
    await writeFile(join(process.env['CLAUDE_CONFIG_DIR'] ?? '', 'remote-settings.json'), text);
    expect((await machine({})).set).toBe(set);
  });

  it('is found in a configuration profile, of the machine or of the user, by what it holds as JSON', async () => {
    for (const folder of ['all', 'user']) {
      const path = join(folder, PROFILE);
      expect(await machine({ [path]: 'a property list' }, () => Promise.resolve(SET))).toEqual({ set: true, read: [path] });
      expect(await machine({ [path]: 'a property list' }, () => Promise.resolve(OTHER))).toEqual({ set: false, read: [path] });
      expect(await machine({ [path]: 'a property list' }, () => Promise.reject(new Error('no such tool')))).toEqual({ set: true, read: [path] });
    }
    expect((await machine({})).read).toEqual([]);
  });
});
