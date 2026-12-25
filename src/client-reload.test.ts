import { existsSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { basename, dirname, join } from 'node:path';
import { afterEach, expect, it, vi } from 'vitest';
import { readClientReload, replaceClient } from './client-reload.js';
import { reloadState, type ReloadState } from './engine/reload.js';
import { emptyCockpit } from './ui/cockpit-tree.js';
import { tempDir } from './workers/fixture.js';
import { turnsFolder } from './workers/jail-turn.js';

const execve = Object.getOwnPropertyDescriptor(process, 'execve');
afterEach(() => {
  vi.unstubAllEnvs();
  if (execve === undefined) Reflect.deleteProperty(process, 'execve'); else Object.defineProperty(process, 'execve', execve);
});

const KEPT = reloadState.parse({
  version: 1, folder: '/repo', draft: { text: 'fix the limiter', cursor: 3, anchor: null, pastes: {}, stashed: null }, selected: null, cockpit: emptyCockpit,
  edges: { width: 1, repos: 1, workers: 1, dock: 1, diff: null }, newTask: null, queue: [],
});
/** The client that starts next reads `file`, in a folder of the user's alone. */
const handed = async (dir: string, text: string): Promise<ReloadState | undefined> => {
  const file = join(dir, 'state.json');
  writeFileSync(file, text, { mode: 0o600 });
  vi.stubEnv('BRIEFY_CLIENT_RELOAD', file);
  return readClientReload();
};

it('hands the draft to the client that takes its place, from Briefy’s own temp folder or an earlier Briefy’s place, and takes no other', async () => {
  const temp = await tempDir();
  vi.stubEnv('TMPDIR', temp);
  const left: { file: string; text: string }[] = [];
  Object.defineProperty(process, 'execve', { configurable: true, value: (_file: string, _args: readonly string[], env: Record<string, string>) => {
    const file = env['BRIEFY_CLIENT_RELOAD'] ?? '';
    left.push({ file, text: readFileSync(file, 'utf8') });
    throw new Error('not replaced');
  } });
  expect(await replaceClient(KEPT)).toBe('Could not reload: not replaced. Press R to retry; your draft is kept.');
  const { file = '', text = '' } = left[0] ?? {};
  // A client that could not be replaced leaves nothing behind.
  expect([dirname(dirname(file)), existsSync(dirname(file))]).toEqual([join(temp, basename(turnsFolder())), false]);
  mkdirSync(dirname(file), { mode: 0o700 });
  expect((await handed(dirname(file), text))?.draft.text).toBe('fix the limiter');
  expect(existsSync(dirname(file))).toBe(false);
  expect((await handed(mkdtempSync(join(temp, 'briefy-client-reload-')), text))?.draft.text).toBe('fix the limiter');
  for (const elsewhere of [mkdtempSync(join(temp, 'other-')), mkdtempSync(join(turnsFolder(), '1-client-reload-')), mkdtempSync(join(await tempDir(), 'briefy-client-reload-'))]) {
    await expect(handed(elsewhere, text)).rejects.toThrow('invalid client reload path');
  }
});
