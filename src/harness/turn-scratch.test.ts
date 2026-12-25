// What earlier turns left: folders of a process that is gone, and one an earlier Briefy left in the shared temp folder.
import { existsSync, mkdirSync, readdirSync, symlinkSync, utimesSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { afterEach, expect, it, vi } from 'vitest';
import { tempDir, until } from '../workers/fixture.js';
import { readyTurns, turnsFolder } from '../workers/jail-turn.js';
import { endTurn, turnFolder, turnScratch } from './turn-scratch.js';

afterEach(() => { vi.unstubAllEnvs(); });

/** A project, and a temp folder of the test's own with the parent of the turns' folders in it. */
const placed = async (): Promise<{ readonly temp: string; readonly cwd: string }> => {
  const temp = await tempDir();
  vi.stubEnv('TMPDIR', temp);
  await readyTurns();
  return { temp, cwd: await tempDir() };
};

it('removes the folders whose process is gone, and leaves one a process still there made and one the project links into', async () => {
  const { cwd } = await placed();
  // Past the highest number any system gives a process.
  const gone = '99999999', at = (name: string): string => join(turnsFolder(), name);
  for (const name of [`${gone}-left`, `${gone}-linked`, `${String(process.pid)}-stays`]) { mkdirSync(at(name)); writeFileSync(join(at(name), 'a.txt'), 'a'); }
  writeFileSync(join(at(`${gone}-linked`), '.briefy-linked-from'), cwd);
  symlinkSync(join(at(`${gone}-linked`), 'a.txt'), join(cwd, 'a.txt'));
  turnFolder(cwd, 't1');
  expect(await until(() => !existsSync(at(`${gone}-left`)), 5000)).toBe(true);
  expect(readdirSync(turnsFolder()).sort()).toEqual([`${gone}-linked`, `${String(process.pid)}-stays`].sort());
  await endTurn(cwd, 't1');
});

it('takes no link for the turn’s folder', async () => {
  const { cwd } = await placed(), elsewhere = await tempDir();
  symlinkSync(elsewhere, turnFolder(cwd, 't1'));
  expect(await turnScratch(cwd, 't1')).toBeNull();
  await endTurn(cwd, 't1');
  expect(existsSync(elsewhere)).toBe(true);
});

it('moves an earlier Briefy’s folder a day old out of the temp folder, and leaves one of today', async () => {
  const { temp, cwd } = await placed(), old = join(temp, 'briefy-turn-old'), today = join(temp, 'briefy-turn-today'), then = new Date(Date.now() - 2 * 86_400_000);
  for (const dir of [old, today]) mkdirSync(dir);
  utimesSync(old, then, then);
  turnFolder(cwd, 't1');
  expect(await until(() => !existsSync(old), 5000)).toBe(true);
  expect(existsSync(today)).toBe(true);
  await endTurn(cwd, 't1');
});
