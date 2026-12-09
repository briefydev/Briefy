import { afterEach, describe, expect, it, vi } from 'vitest';
import { homedir, tmpdir } from 'node:os';
import { mkdir, mkdtemp, readFile, rm, symlink, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import * as auth from '../../providers/auth.js';
import { paths } from '../../core/paths.js';
import { folderKey } from '../../core/same-path.js';
import { choices } from '../../harness/choices.js';
import { effortOf } from '../../harness/effort-dial.js';
import { startingFront } from '../../providers/front.js';
import { offlineCandidate } from '../../providers/offline.js';
import { e118RouteChoices, e118WorkerUp } from './worker.js';

afterEach(() => { vi.unstubAllEnvs(); vi.restoreAllMocks(); });

const explicitRoute = (): void => {
  vi.stubEnv('BRIEFY_EVAL_FRONT', 'front:fixture');
  vi.stubEnv('BRIEFY_EVAL_WORKER', 'codex:fixture');
  vi.stubEnv('BRIEFY_EVAL_NATIVE_CODEX', 'off');
  vi.stubEnv('BRIEFY_EVAL_EFFORT', 'high');
};

it('selects the exact front and effort from the canonical fixture folder before attachment', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'e118-route-'));
  const cwd = join(dir, 'repo'), alias = join(dir, 'alias');
  await mkdir(cwd);
  await symlink(cwd, alias, 'dir');
  try {
    const front = 'codex-native-thread:gpt-6.1-sol';
    const shared = await choices({ cwd: alias, db: ':memory:', preferred: front, ownCalls: 'on' });
    const folder = folderKey(cwd, cwd);
    const worker = 'codex-native:gpt-6.1-sol';
    await shared.save({ roles: { [folder]: { worker }, '/other': { front: 'other:kept' } }, efforts: { '/other': 'low' } });
    const candidate = { ...offlineCandidate(), id: front, model: 'gpt-6.1-sol' };
    const selected = () => startingFront([candidate], shared.config().roles[folder]?.['front'] ?? null, { ownCalls: true });
    expect(selected()?.candidate.id).toBe('none:no-model');
    await e118RouteChoices(shared, alias, { front, effort: 'high' });
    expect(selected()?.candidate.id).toBe(front);
    expect(effortOf(shared.config(), folder)).toBe('high');
    expect(shared.config().roles).toEqual({ [folder]: { worker, front }, '/other': { front: 'other:kept' } });
    expect(shared.config().efforts).toEqual({ [folder]: 'high', '/other': 'low' });
    expect(shared.config().front).toBeNull();
    expect(startingFront([], shared.config().roles[folder]?.['front'] ?? null, { ownCalls: true })?.candidate.id).toBe('none:no-model');
  } finally { await rm(dir, { recursive: true, force: true }); }
});

describe('E118 route setup refuses unsafe or unspecified inputs', () => {
  it.each(['BRIEFY_EVAL_FRONT', 'BRIEFY_EVAL_WORKER', 'BRIEFY_EVAL_NATIVE_CODEX', 'BRIEFY_EVAL_EFFORT'])('requires %s before auth detection', async (name) => {
    explicitRoute();
    vi.stubEnv(name, '');
    const detected = vi.spyOn(auth, 'detectAuth');
    await expect(e118WorkerUp()).rejects.toThrow(`E118 requires ${name}`);
    expect(detected).not.toHaveBeenCalled();
  });

  it('requires an explicit native-login choice and an exact worker model', async () => {
    explicitRoute();
    const detected = vi.spyOn(auth, 'detectAuth');
    vi.stubEnv('BRIEFY_EVAL_NATIVE_CODEX', 'auto');
    await expect(e118WorkerUp()).rejects.toThrow('BRIEFY_EVAL_NATIVE_CODEX must be on or off');
    vi.stubEnv('BRIEFY_EVAL_NATIVE_CODEX', 'off');
    vi.stubEnv('BRIEFY_EVAL_WORKER', 'codex');
    await expect(e118WorkerUp()).rejects.toThrow('BRIEFY_EVAL_WORKER must name an exact adapter:model');
    expect(detected).not.toHaveBeenCalled();
  });

  it.each(['', 'relative-home', join(homedir(), '.briefy')])('refuses non-isolated home %s before auth detection', async (home) => {
    explicitRoute();
    vi.stubEnv('BRIEFY_HOME', home);
    const detected = vi.spyOn(auth, 'detectAuth');
    await expect(e118WorkerUp()).rejects.toThrow(home === '' ? 'E118 requires BRIEFY_HOME' : 'E118 needs an isolated BRIEFY_HOME');
    expect(detected).not.toHaveBeenCalled();
  });

  it('leaves an existing socket path untouched and never detects auth', async () => {
    explicitRoute();
    const detected = vi.spyOn(auth, 'detectAuth');
    // This is the isolated test home's path. Exclusive creation cannot overwrite another owner.
    await writeFile(paths.socket, 'existing owner', { flag: 'wx' });
    try {
      await expect(e118WorkerUp()).rejects.toThrow('E118 refuses an existing socket path');
      expect(await readFile(paths.socket, 'utf8')).toBe('existing owner');
      expect(detected).not.toHaveBeenCalled();
    } finally { await rm(paths.socket); }
  });
});
