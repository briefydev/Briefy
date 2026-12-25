import { existsSync, readdirSync, rmdirSync, statSync, writeFileSync } from 'node:fs';
import { basename, dirname, join } from 'node:path';
import { tempDir } from './fixture.js';
import { plainSpec } from './jail-fixture.js';
import { jailFor } from './jail.js';
import { newTurnFolder, readyTurns, turnsFolder } from './jail-turn.js';
import { closedTemp, emptyTemp, ownTemp } from './own-temp.js';
import { afterEach, expect, it, vi } from 'vitest';

afterEach(() => { vi.unstubAllEnvs(); vi.restoreAllMocks(); });
/** A temp folder of the test's own. */
const placed = async (): Promise<string> => { const temp = await tempDir(); vi.stubEnv('TMPDIR', temp); return temp; };

it('makes each folder for the user alone in the one no sandbox opens, named after this process', async () => {
  const temp = await placed(), [one, two] = [await ownTemp('now'), await ownTemp('now')];
  expect([one, two].map((dir) => dirname(dir))).toEqual([join(temp, basename(turnsFolder())), join(temp, basename(turnsFolder()))]);
  expect(one).not.toBe(two);
  expect(basename(one).startsWith(`${String(process.pid)}-now-`)).toBe(true);
  expect(statSync(one).mode & 0o777).toBe(0o700);
  expect(basename(await ownTemp('draft', { outlives: true })).startsWith('kept-draft-')).toBe(true);
});

it('makes it in the temp folder itself where its path would not fit, and where the closed folder cannot be had, which the log says once', async () => {
  const temp = await placed(), asked: string[] = [];
  const beside = await ownTemp('host', { fits: (dir) => { asked.push(dir); return false; } });
  expect([dirname(beside), basename(beside).startsWith('briefy-host-')]).toEqual([temp, true]);
  // What was asked about is as long as what would be made.
  expect(asked.map((dir) => dir.length)).toEqual([(await ownTemp('host', { fits: () => true })).length]);
  const other = await placed(), said = vi.spyOn(process.stderr, 'write').mockReturnValue(true), name = basename(turnsFolder());
  const terminal = Object.getOwnPropertyDescriptor(process.stderr, 'isTTY');
  Object.defineProperty(process.stderr, 'isTTY', { value: false, configurable: true });
  for (const n of ['', '-2', '-3', '-4', '-5', '-6', '-7', '-8']) writeFileSync(join(other, `${name}${n}`), '');
  const made = [await ownTemp('now'), await ownTemp('now')];
  if (terminal === undefined) Reflect.deleteProperty(process.stderr, 'isTTY'); else Object.defineProperty(process.stderr, 'isTTY', terminal);
  expect(made.map((dir) => dirname(dir))).toEqual([other, other]);
  expect(await emptyTemp()).toBe(other);
  expect(said.mock.calls.filter(([line]) => String(line).includes('temporary files')).length).toBe(1);
});

it('has one empty folder, the same at every call, and refuses no search of the temp folder for that or another of its own', async () => {
  await placed();
  const empty = await emptyTemp(), { rules } = jailFor(plainSpec('/Users/dev', { worktree: await tempDir(), writable: [newTurnFolder()], cliOutside: { open: [] } }));
  expect([await emptyTemp(), readdirSync(empty), dirname(empty)]).toEqual([empty, [], await closedTemp()]);
  expect(rules.searches(dirname(turnsFolder()))).toBe(true);
  for (const dir of [await ownTemp('push'), await ownTemp('host', { fits: () => true })]) {
    writeFileSync(join(dir, 'a.txt'), '');
    expect([rules.searches(dirname(turnsFolder())), rules.reads(join(dir, 'a.txt'))]).toEqual([true, false]);
  }
  rmdirSync(empty);
  expect(existsSync(await emptyTemp())).toBe(true);
  expect(await readyTurns()).toBe(true);
});
