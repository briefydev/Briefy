// For tests of what a session with no sandbox takes from the user's own setup of its CLI.
import { randomUUID } from 'node:crypto';
import { mkdirSync, realpathSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { z } from 'zod';
import { expect, vi } from 'vitest';
import type { RoomDoor, RoomSpawn, SpawnOptions, Worker } from './adapter.js';
import { NO_RULES } from './claude-settings.js';
import { pinFromRepo } from './daemon-git.js';
import type { heardFirst } from './first-hook.js';
import { gitIn, rawSpawn, tempDir, tempRepo } from './fixture.js';
import { roomOnlyAdapters } from './index.js';
import { unjailed } from './jail.js';
import type { OwnStart } from './own-start.js';
import { TerminalEnvironment } from './terminal-env.js';

/** Files put under a folder, by their path in it. */
export const written = (root: string, files: Readonly<Record<string, string>>): void => {
  for (const [name, text] of Object.entries(files)) {
    mkdirSync(dirname(join(root, name)), { recursive: true });
    writeFileSync(join(root, name), text);
  }
};
/** The door of a CLI that opens as a tab alone. */
export const tabDoor = (id: string): RoomDoor => {
  const door = roomOnlyAdapters().find((each) => each.capability.id === id)?.room;
  if (door === undefined) throw new Error(`${id} has no sessions`);
  return door;
};
/** The user's own folder of a CLI, with these settings. */
export const settingsFolder = async (settings: unknown, more: Readonly<Record<string, string>> = {}): Promise<string> => {
  const home = await tempDir();
  written(home, { 'settings.json': JSON.stringify(settings), ...more });
  return home;
};
/** Why a tab of the CLI has the sandbox by its version, for each of these found on the PATH. */
export const boxedByVersion = async (id: string, versions: readonly string[]): Promise<readonly unknown[]> => {
  const bin = await tempDir(), found: unknown[] = [];
  vi.stubEnv('PATH', `${bin}:${process.env['PATH'] ?? ''}`);
  for (const version of versions) {
    writeFileSync(join(bin, id), `#!/bin/sh\necho ${version}\n`, { mode: 0o755 });
    const cli = await tabDoor(id).ready();
    found.push(cli.ok ? cli.value.boxed : cli);
  }
  return found;
};
/** A repo, and a linked checkout of it the way Briefy cuts one (pinned). */
export const cutCheckout = async (): Promise<{ readonly repo: string; readonly checkout: string }> => {
  const repo = realpathSync(await tempRepo()), checkout = join(realpathSync(await tempDir()), 'room-1');
  gitIn(repo, ['worktree', 'add', '-q', '--detach', checkout]);
  expect((await pinFromRepo(checkout, repo)).ok).toBe(true);
  return { repo, checkout };
};
/** Settings of the user's, the project's and their terminal's, and why they give a session the sandbox, or null. */
export type BoxedCase = { readonly what: string; readonly user?: unknown; readonly project?: unknown; readonly env?: Readonly<Record<string, string>>; readonly why: RegExp | null };
/** Checks a door's `boxes` in a repo whose settings file is `at`, for a user whose own settings `env` already names. */
export const boxedAsSaid = async (boxes: NonNullable<RoomDoor['boxes']>, o: { readonly repo: string; readonly at: string; readonly env: Readonly<Record<string, string>> }, { project = {}, env = {}, why }: BoxedCase): Promise<void> => {
  written(o.repo, { [o.at]: JSON.stringify(project) });
  expect(await boxes({ repo: o.repo, env: { ...o.env, ...env } })).toEqual(why === null ? null : expect.stringMatching(why));
};
/** Nothing of theirs but their hooks. */
export const OWN: OwnStart = { trusts: null, hooks: true, rules: NO_RULES, memory: null, hooksClosed: null, said: [] };
/** Runs a CLI's start up to its first hook, with a line in the run's log at each end: how long that took is for a person to
 *  judge the wait by. */
export const firstHook = async <T>(cli: string, start: () => Promise<T>): Promise<T> => {
  const line = (what: string): void => { process.stdout.write(`first hook · ${cli} · ${what} · ${new Date().toISOString()}\n`); };
  line('started');
  try { const worker = await start(); line('heard'); return worker; } catch (cause) { line('not heard'); throw cause; }
};
/** The names of the hooks in a CLI's settings, by event. */
export const hookNames = (settings: unknown): Readonly<Record<string, readonly string[]>> => {
  const { hooks } = z.object({ hooks: z.record(z.string(), z.array(z.object({ hooks: z.array(z.object({ name: z.string() })) }))) }).parse(settings);
  return Object.fromEntries(Object.entries(hooks).map(([event, sets]) => [event, sets.flatMap((set) => set.hooks.map(({ name }) => name))]));
};
/** What a start of a session's program is given, where nobody closes it and nobody is asked. */
export const opensIn = (door: Pick<RoomDoor, 'open'>, waitMs: number, spawn: Pick<SpawnOptions, 'cwd' | 'workerId' | 'vendorHome' | 'environment'>): Parameters<typeof heardFirst>[0] =>
  ({ door, waitMs, options: { ...rawSpawn({ cwd: spawn.cwd, onPermission: () => Promise.resolve('deny') }), ...spawn }, at: { closes: new AbortController().signal, shows: () => undefined } });
/** A new session of the CLI at `file`, on no login. */
export const newSession = (file: string, own: OwnStart = OWN): RoomSpawn => ({ session: randomUUID(), resume: false, cli: { file, version: '', note: '' }, token: null, told: () => undefined, own });
/** Checks that a session's program still runs, and ends it. */
export const runsUntilClosed = async (worker: Worker): Promise<void> => {
  expect(worker.screen?.live()).toBe(true);
  await worker.close();
};

/** Readies the door's home for a session with no sandbox in this checkout: what its row says, or why it needs the sandbox. */
export const readied = async (cli: string, cwd: string, env: NodeJS.ProcessEnv): Promise<unknown> => {
  const home = await tempDir();
  return tabDoor(cli).prepare?.({ home, cwd, file: '/cli', jail: unjailed(), reads: () => true, own: OWN, environment: TerminalEnvironment.from(env) });
};
