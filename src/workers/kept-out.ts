// What a worker is never given of the person's environment, known by its values: a secret by where it came from.
import { lstat } from 'node:fs/promises';
import { delimiter, isAbsolute } from 'node:path';
import { z } from 'zod';
import { err, ok, tryCatch, type Result } from '../core/result.js';
import { followable, keptOutNow, useKeptOut, type Known } from '../core/secrets.js';
import { workerEnv } from './env.js';

/** A path, or a list of them, that is on disk: the name of a place a worker can look at, never what it holds. */
const placeOnDisk = async (value: string): Promise<boolean> => {
  const pieces = value.split(delimiter).filter((p) => p !== '');
  const there = await Promise.all(pieces.map(async (p) => isAbsolute(p) && (await tryCatch(() => lstat(p))).ok));
  return pieces.length > 0 && there.every(Boolean);
};

/** **The values of `base` no worker is given**, by the variable that held them: a secret by where it came from, so
 *  whatever its format. Left out: one a worker is given anyway, inside a value it gets, a place on disk, and one too
 *  short or wordy to follow (`core/secrets.ts followable`). */
export const keptOutOf = async (base: NodeJS.ProcessEnv = process.env): Promise<readonly Known[]> => {
  const given = Object.values(workerEnv(base));
  const out = Object.entries(base).filter((e): e is [string, string] => typeof e[1] === 'string').filter(([, value]) => followable(value) && !given.some((g) => g.includes(value)));
  const places = await Promise.all(out.map(([, value]) => placeOnDisk(value)));
  return out.filter((_e, i) => places[i] !== true).map(([name, value]) => ({ said: `the value of ${name}`, value, variable: name }));
};

/** Learnt from the environment the daemon started in. */
export const learnKeptOut = async (base: NodeJS.ProcessEnv = process.env): Promise<void> => { useKeptOut(await keptOutOf(base)); };

/** **A shell's environment, handed over** (`env.shell`, sent by `start.ts connectHere`): what it keeps out of workers
 *  joins what the daemon's own start did, so a secret exported after the daemon started is followed too. Nothing is
 *  forgotten until the daemon stops. */
export const takeShellEnv = async (params: unknown): Promise<Result<number, string>> => {
  const given = z.record(z.string(), z.string()).safeParse(params);
  if (!given.success) return err('env.shell needs {VARIABLE: value}');
  const shell = await keptOutOf(given.data);
  // Read after the wait, so two shells handed over at once both count.
  const before = keptOutNow(), seen = new Set(before.map((k) => `${k.variable ?? ''}\0${k.value}`));
  const added = shell.filter((k) => !seen.has(`${k.variable ?? ''}\0${k.value}`));
  useKeptOut([...before, ...added]);
  return ok(added.length);
};
