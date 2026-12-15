// **The CLI versions proved on this machine** (the owner, 2026-11-28). A route's controls are tested on the versions
// Briefy ships a record of (`adapter.ts TESTED_ON`), and a CLI that updates itself is past that record within days: the
// plan card's first answer put the dial at full-auto and every task was held on a version one patch newer. The plan
// asks to "establish action interception, cancellation, usage reporting" for each version, not to wait for a release
// that lists it. So a version outside the shipped range is proved where it runs — by Briefy's own check of its controls
// (`harness/route-proof.ts`), or by work that ran on it with someone there to answer — and the proof is kept here, in
// the home, one file. Unattended work on a version with no proof is held as before (`route-versions.ts`).
import { mkdir, readFile, rename, writeFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { z } from 'zod';
import { paths } from '../core/paths.js';
import { attempt, tryCatch } from '../core/result.js';
import { oneAtATime } from '../core/serialize.js';

/** How a version was proved: Briefy's own check of the route's controls, or attended work that held. */
type ProvenBy = 'check' | 'work';
const proofSchema = z.object({ at: z.number(), by: z.enum(['check', 'work']) });
const failedSchema = z.object({ at: z.number(), why: z.string(), /** How long it stands; a day where none is said. */ forMs: z.number().optional() });
const keptSchema = z.object({
  /** `<route> <version>` → how and when it was proved. */
  proven: z.record(z.string(), proofSchema).default({}),
  /** `<route> <version>` → the last check of it that did not pass, and why: not asked again within a day. */
  failed: z.record(z.string(), failedSchema).default({}),
  /** `<route> <version>` → the attended tasks that held on it so far. */
  worked: z.record(z.string(), z.number()).default({}),
});
type Kept = z.infer<typeof keptSchema>;
const EMPTY: Kept = { proven: {}, failed: {}, worked: {} };
const INDENT = 2;
const without = <T>(of: Readonly<Record<string, T>>, key: string): Record<string, T> => Object.fromEntries(Object.entries(of).filter(([k]) => k !== key));

/** Where the proofs are kept: one file in Briefy's home. */
const provenFile = (): string => join(paths.home, 'proven-cli.json');
const keyOf = (route: string, version: string): string => `${route} ${version}`;

/** Off the daemon's loop, as every file call of its is (`daemon-loop.test.ts`): a file that is not there, or cannot be
 *  parsed, holds no proof. */
const read = async (file: string): Promise<Kept> => {
  const text = await tryCatch(() => readFile(file, 'utf8'));
  const parsed = text.ok ? attempt(() => keptSchema.safeParse(JSON.parse(text.value))) : null;
  return parsed?.ok === true && parsed.value.success ? parsed.value.data : EMPTY;
};
/** Written beside its name and renamed onto it: a reader never finds half a file. A home that cannot be written keeps
 *  no proof, and the version is checked again — never read as proved. */
const write = async (file: string, kept: Kept): Promise<void> => {
  await tryCatch(async () => {
    await mkdir(dirname(file), { recursive: true });
    await writeFile(`${file}.new`, `${JSON.stringify(kept, null, INDENT)}\n`);
    await rename(`${file}.new`, file);
  });
};
/** A change reads the file and writes it back: one at a time for a file, so two tasks ending together lose neither's. */
const changing = <T>(file: string, change: () => Promise<T>): Promise<T> => oneAtATime(`proven:${file}`, change);

/** How a version of a route's CLI was proved on this machine, or null where it was not. */
export const provenHere = async (route: string, version: string, file: string = provenFile()): Promise<{ readonly at: number; readonly by: ProvenBy } | null> =>
  (await read(file)).proven[keyOf(route, version)] ?? null;

type Proof = { readonly route: string; readonly version: string; readonly by: ProvenBy; readonly at: number };
const proved = async (o: Proof, file: string): Promise<void> => {
  const kept = await read(file), key = keyOf(o.route, o.version);
  await write(file, { proven: { ...kept.proven, [key]: { at: o.at, by: o.by } }, failed: without(kept.failed, key), worked: without(kept.worked, key) });
};
/** The version is proved from now on: its failures and its count are forgotten with it. */
export const keepProven = (o: Proof, file: string = provenFile()): Promise<void> => changing(file, () => proved(o, file));

/** How long a check that did not pass stands before the version is checked again: a day. */
const AGAIN_MS = 86_400_000;
/** Why the last check of this version did not pass, while that still stands; null where none does. `held`: a control
 *  did not hold. **That stands until the version is proved**: after a day it is `due` a new check, and one that proves
 *  nothing leaves it standing (`keepFailed`) — a version seen broken never runs unasked on "could not tell" (a fresh
 *  read, 2026-12-08). Otherwise the check proved nothing either way, which holds no task and lapses. */
export const failedHere = async (o: { readonly route: string; readonly version: string; readonly now: number }, file: string = provenFile()): Promise<{ readonly why: string; readonly held: boolean; readonly due: boolean } | null> => {
  const failed = (await read(file)).failed[keyOf(o.route, o.version)];
  if (failed === undefined) return null;
  const due = o.now - failed.at >= (failed.forMs ?? AGAIN_MS);
  return due && failed.forMs !== undefined ? null : { why: failed.why, held: failed.forMs === undefined, due };
};
/** `forMs`: how long it stands — a check that proved nothing either way is asked again far sooner than a control that did not hold. */
export const keepFailed = (o: { readonly route: string; readonly version: string; readonly why: string; readonly at: number; readonly forMs?: number | undefined }, file: string = provenFile()): Promise<void> =>
  changing(file, async () => {
    const kept = await read(file), key = keyOf(o.route, o.version), was = kept.failed[key];
    // A check that proved nothing never takes the place of a control seen broken: that one stands, from now.
    const stands = o.forMs !== undefined && was !== undefined && was.forMs === undefined;
    await write(file, { ...kept, failed: { ...kept.failed, [key]: stands ? { at: o.at, why: was.why } : { at: o.at, why: o.why, ...(o.forMs === undefined ? {} : { forMs: o.forMs }) } } });
  });

/** How many attended tasks must hold on a version before their work is its proof: the shipped record took a version on
 *  eight, and once on a walk of seventeen (`adapter.ts TESTED_ON`); three is enough to not be one lucky task. */
export const WORK_PROVES = 3;
/** One more attended task held on this version: proved by work at `WORK_PROVES`. True where this one proved it. */
export const workedOn = (o: { readonly route: string; readonly version: string; readonly at: number }, file: string = provenFile()): Promise<boolean> =>
  changing(file, async () => {
    const kept = await read(file), key = keyOf(o.route, o.version);
    // A control seen broken is not proved whole by work nobody watched it do: it stands until its own check holds.
    const broken = kept.failed[key];
    if (kept.proven[key] !== undefined || (broken !== undefined && broken.forMs === undefined)) return false;
    const count = (kept.worked[key] ?? 0) + 1;
    if (count < WORK_PROVES) {
      await write(file, { ...kept, worked: { ...kept.worked, [key]: count } });
      return false;
    }
    await proved({ ...o, by: 'work' }, file);
    return true;
  });
