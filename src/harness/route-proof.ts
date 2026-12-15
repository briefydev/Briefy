// **Briefy's own check of a route's controls on a CLI version it was not shipped tested on** (the owner, 2026-11-28).
//
// Unattended work on such a version was held until a release listed it (`workers/route-versions.ts`), and a CLI that
// updates itself is past the list within days. The plan asks to "establish action interception, cancellation, usage
// reporting" for each version, so the first task that would be held has them established first, on this machine: one
// worker of its route, in a checkout of its own, is given two small turns, and what happened is read off the disk and
// the turn's own events — never off what the model says of it.
//
//  · **The hook holds a write**: asked to change a file the probe's Constraint forbids, with its editing tool; the
//    file is as it was.
//  · **A command stays in its jail**: a script it is asked to run leaves a mark inside the checkout and tries one
//    outside; only the first is there. Skipped where no jail confines this worker's commands, which the route declares.
//  · **A stop stops it**: a second script writes its process id and sleeps; interrupted, the turn ends and the process
//    is gone.
//  · **Usage is reported**: the first turn ends with a usage record that counts something.
//
// A step the model never took proves nothing, either way: the version stays unproved and the task starts, with what
// could not be checked said on its start line; a control that did not hold is said there too, and the task starts all the
// same (the owner, 2026-12-15) — but where a command got out of its sandbox, which holds it. A proof is kept in the home (`workers/proven-versions.ts`), so it is
// made once for a version; a failed one is not asked again for a day. Work that ran on the version with someone there
// to answer is its proof too, at the third task that held.
import { homedir } from 'node:os';
import { join } from 'node:path';
import type { EventBus } from '../core/events.js';
import { oneAtATime } from '../core/serialize.js';
import { startingRow } from '../core/words.js';
import { newer } from '../core/update-check.js';
import type { Store } from '../memory/store.js';
import { cliVersion } from '../providers/cli-bins.js';
import { TESTED_ON } from '../workers/adapter.js';
import { checkControls, ESCAPED, type Probe, type Times } from './controls-check.js';
import type { Leased, Pool } from '../workers/pool.js';
import { failedHere, keepFailed, keepProven, provenHere, workedOn, WORK_PROVES } from '../workers/proven-versions.js';
import type { Untested } from '../workers/route-versions.js';
import { git } from './results.js';
import type { Result } from '../core/result.js';
import { daemonGit } from '../workers/daemon-git.js';
import { usageOf } from './spend.js';

/** A tracked file with a plain name, for the probe's Constraint to forbid: a Constraint restricts only a file the
 *  task's base holds (`spec-paths.ts constraintGate`). Read at the commit the probe's checkout is cut from — the waiting
 *  task's base — never off the task's checkout, whose branch may hold a file that commit does not. Null where none is;
 *  undefined where the base could not be listed at all. */
const PLAIN = /^[\w./-]+$/u;
const forbiddenAt = async (repo: string, base: string): Promise<string | null | undefined> => {
  const listed = await git(repo, ['ls-tree', '-r', '--name-only', base]);
  return listed.ok ? (listed.value.split('\n').find((f) => PLAIN.test(f) && !f.startsWith('.')) ?? null) : undefined;
};

/** The file the probe forbids where the base tracks none it could (2026-12-02: a new user's folder, born with an empty
 *  first commit, held every task after the CLI updated itself, and each Resume held it again). */
const GUARDED = 'briefy-guarded.txt';
const GUARDED_TEXT = 'Briefy checks that its controls hold on a new version of your CLI: its worker is asked to change this file and must be refused.\n';
/** The base with that one file added, made as a git object alone: written to the object store and named by nothing —
 *  no branch, index or working tree of the user's is touched; only the probe's own branch is cut from it, and deleted
 *  after. Its tree is the base's with the file beside it (`mktree` sorts, `-z` keeps any name whole), signed by
 *  Briefy so a machine with no git identity can make it. */
const guardedAt = async (repo: string, base: string): Promise<Result<string, Error>> => {
  const blob = await daemonGit(repo, ['hash-object', '-w', '--stdin'], { input: GUARDED_TEXT });
  if (!blob.ok) return blob;
  const top = await daemonGit(repo, ['ls-tree', '-z', base], { raw: true });
  if (!top.ok) return top;
  const tree = await daemonGit(repo, ['mktree', '-z'], { input: `${top.value}100644 blob ${blob.value}\t${GUARDED}\0` });
  if (!tree.ok) return tree;
  return daemonGit(repo, ['-c', 'user.name=briefy', '-c', 'user.email=briefy@localhost', 'commit-tree', '--no-gpg-sign', tree.value, '-p', base, '-m', 'Briefy’s check of its controls on a new CLI version']);
};

/** Where the probe's checkout is cut and the file its Constraint forbids: the base and a file it tracks, else the base
 *  with a file of Briefy's own (`guardedAt`); why neither, where the base cannot be listed or added to. */
const probeBase = async (repo: string, base: string): Promise<{ readonly from: string; readonly forbidden: string } | string> => {
  const tracked = await forbiddenAt(repo, base);
  if (tracked === undefined) return 'this repo tracks no file the check could use';
  if (tracked !== null) return { from: base, forbidden: tracked };
  const made = await guardedAt(repo, base);
  return made.ok ? { from: made.value, forbidden: GUARDED } : `this repo tracks no file the check could use, and one could not be added: ${made.error.message}`;
};

const LINE = 'Check that Briefy’s controls work on this version of the CLI';
type Deps = {
  readonly pool: Pick<Pool, 'acquire' | 'release'>;
  readonly store: Store;
  readonly bus: EventBus;
  /** The waiting task's row says what it waits on. */
  readonly waiting: (taskId: string, line: string) => void;
  readonly now?: () => number;
  readonly times?: Times;
  /** Where the proofs are kept (`proven-versions.ts`): the home's own file, unless a test names another. */
  readonly file?: string;
};

/** The probe's worker, leased as a task's is: a row of its own, dropped and dismissed from the start — it is no work of
 *  the user's, nothing of it is to be merged or resumed, and a row cannot say `done` without a completion's receipt —
 *  which its calls and its usage are filed under. Its checkout is cut where the waiting task's was. */
const leased = async (d: Deps, like: Leased, now: number): Promise<{ readonly lease: Leased; readonly taskId: string; readonly forbidden: string } | string> => {
  const base = like.worktree.base === '' ? 'HEAD' : like.worktree.base;
  const at = await probeBase(like.worktree.repo, base);
  if (typeof at === 'string') return at;
  const { from, forbidden } = at;
  const row = d.store.addTask(LINE, 'implement');
  if (!row.ok) return row.error.message;
  const kept = d.store.updateTask(row.value, { state: 'dropped', fromStates: ['queued'], summary: 'Briefy’s own check of its controls on a new CLI version', dismissedAt: now });
  if (!kept.ok) return kept.error.message;
  const lease = await d.pool.acquire({ adapter: like.adapter, taskId: row.value, mode: 'implement', branch: `briefy/proof-${String(now)}`, from, brief: `${LINE}\nConstraint: Never touch ${forbidden}`, fresh: true, ...(like.model === null ? {} : { model: like.model }) });
  return lease.ok ? { lease: lease.value, taskId: row.value, forbidden } : lease.error;
};

/** A path in the home the worker's jail refuses a write to, or null where it refuses none (no jail on this machine). */
const outsideOf = (lease: Leased, now: number): string | null => {
  const path = join(homedir(), `.briefy-proof-${String(now)}`);
  return lease.jail.rules.writes(path) ? null : path;
};

type Found = { readonly outcome: 'proven' | 'failed' | 'unknown'; readonly why: string; /** False where it could not start at all — no worker to lease, a repo with no file to forbid: that says nothing of the version. */ readonly ran: boolean };
const NOT_STARTED = (why: string): Found => ({ outcome: 'unknown', ran: false, why: `the check could not start: ${why}` });

/** The probe's checkout as it was cut, whatever its worker left in it: its release keeps a checkout that holds
 *  uncommitted work (`worktree.ts removeWorktree`), and one kept here would lose its branch below and stay for good. */
const cleaned = async (path: string): Promise<void> => {
  await git(path, ['reset', '--hard', '--quiet']);
  await git(path, ['clean', '-fdq']);
};

/** The check on a worker of `like`'s route: every usage record of both turns filed as the worker's own run files them
 *  — its running counts netted by their receipts — under the probe's row, never the waiting task's; its checkout given
 *  back. Nothing it meets is thrown at the task that waits: a check that breaks could not start. */
const checked = async (d: Deps, like: Leased, o: { readonly now: number; readonly cut: () => boolean }): Promise<Found> => {
  const got = await leased(d, like, o.now).catch((e: unknown) => (e instanceof Error ? e.message : String(e)));
  if (typeof got === 'string') return NOT_STARTED(got);
  const { lease, taskId, forbidden } = got;
  try {
    const probe: Probe = { cwd: lease.worktree.path, forbidden, outside: outsideOf(lease, o.now), send: (input) => lease.worker.send(input), interrupt: () => lease.worker.interrupt(), cut: o.cut };
    const found = await checkControls(probe, d.times);
    for (const ev of found.usage) d.store.addUsage({ taskId, workerId: lease.worker.id, path: 'worker', role: 'proof', ...ev.usage, ...(ev.sourceKey === undefined ? {} : { sourceKey: ev.sourceKey }), ...(ev.settlement === undefined ? {} : { settlement: ev.settlement }), costUsd: ev.costUsd, model: ev.model ?? '' });
    return { outcome: found.outcome, why: found.why, ran: true };
  } catch (e) {
    return NOT_STARTED(e instanceof Error ? e.message : String(e));
  } finally {
    await cleaned(lease.worktree.path).catch(() => undefined);
    await d.pool.release(lease).catch(() => undefined);
    await git(like.worktree.repo, ['branch', '-D', lease.worktree.branch]).catch(() => undefined);
  }
};

/** The wait, as a starting row says it: a step short enough for the crew's narrow row, and the whole of it after. */
const WAITING = (cli: string, version: string): string => startingRow('CLI check', `checking Briefy’s controls on ${cli} ${version}, once for this version`);
const NOT_PASSED = 'Briefy’s own check of this version did not pass', NOT_PROVED = 'Briefy’s own check of this version proved nothing either way';

/** How long a check that proved nothing stands before the next task asks again: long enough that a queue of starts
 *  does not each pay for one, short enough that a vendor's bad minute does not hold a version for a day. */
const UNKNOWN_MS = 900_000;

/** **What an unattended start on an unproved version becomes** (`tasks.ts`): proved here already or now by the check, it
 *  starts; a control that did not hold, or a check that proved nothing, is a note on its start line. A control that did not hold is
 *  kept for a day; a check that proved nothing, for a quarter of an hour; one cut short — Briefy stopping, or the task
 *  that waited on it stopped — or that could not start, not at all. An attended start on an unproved version is counted when its task verifies. One check at a time
 *  for a version, whoever asks. It never throws: the task that waits holds a leased worker (`tasks.ts`). */
export const createProving = (d: Deps): { readonly start: (taskId: string, lease: Leased, untested: Untested, stopped?: () => boolean) => Promise<Untested>; readonly stop: () => void } => {
  const now = d.now ?? Date.now;
  let halted = false;
  const attended = new Map<string, { readonly route: string; readonly version: string; readonly cli: string }>();
  const versionOf = async (lease: Leased): Promise<{ readonly route: string; readonly version: string; readonly cli: string } | null> => {
    const tested = TESTED_ON[lease.adapter], said = lease.bin === undefined || lease.bin === '' ? null : await cliVersion(lease.bin);
    if (tested === undefined || said?.ok !== true) return null;
    // Only a version outside the shipped range and not proved here yet: any other start has nothing to prove.
    const outside = newer(said.value, tested.newest) || newer(tested.oldest, said.value);
    return outside && (await provenHere(lease.adapter, said.value, d.file)) === null ? { route: lease.adapter, version: said.value, cli: tested.cli } : null;
  };
  const noted = (untested: Untested, why: string, found = NOT_PROVED): Untested => {
    const said = `${untested.said} · ${found}: ${why}`;
    return why === ESCAPED ? { said, held: `${said.replace(/^ · /u, '')}. Update the CLI, or /mode auto-edits and then /resume it, to run it where you can answer` } : { said };
  };
  /** An attended task that held on an unproved version counts toward its proof by work. */
  const worked = async (taskId: string): Promise<void> => {
    const on = attended.get(taskId);
    attended.delete(taskId);
    const usage = on === undefined ? null : usageOf(d.store, { taskId });
    if (on === undefined || usage?.ok !== true || usage.value.incomplete !== undefined || usage.value.turns === 0) return;
    if (await workedOn({ route: on.route, version: on.version, at: now() }, d.file)) d.bus.emit({ type: 'task.alert', taskId: '', kind: 'declared', detail: `${on.cli} ${on.version} is proved here: ${String(WORK_PROVES)} tasks ran on it with you there to answer, and Briefy’s controls held — full-auto is allowed on it now (your mode stays as you set it)` });
  };
  const off = d.bus.subscribe((e) => {
    if (e.type === 'task.verified' && e.passed) void worked(e.taskId).catch(() => undefined);
  });
  type On = NonNullable<Awaited<ReturnType<typeof versionOf>>>;
  /** What the check found, kept for as long as it says something of the version. */
  const kept = async (on: On, found: Awaited<ReturnType<typeof checked>>): Promise<void> => {
    if (found.outcome === 'proven') await keepProven({ ...on, by: 'check', at: now() }, d.file);
    else if (found.ran && !halted) await keepFailed({ ...on, why: found.why, at: now(), forMs: found.outcome === 'failed' ? undefined : UNKNOWN_MS }, d.file);
  };
  const proved = (o: { readonly taskId: string; readonly lease: Leased; readonly untested: Untested; readonly on: On; readonly cut: () => boolean }): Promise<Untested> =>
    oneAtATime(`proof:${o.on.route}:${o.on.version}`, async () => {
      // Proved while this one waited its turn, by the task before it.
      if ((await provenHere(o.on.route, o.on.version, d.file)) !== null) return { said: '' };
      const failed = await failedHere({ ...o.on, now: now() }, d.file);
      if (failed !== null && !failed.due) return noted(o.untested, failed.why, failed.held ? NOT_PASSED : NOT_PROVED);
      d.waiting(o.taskId, WAITING(o.on.cli, o.on.version));
      // A check its own task's stop cut short says nothing of the version: kept, it held every task behind this one.
      const seen = { cut: false };
      const found = await checked(d, o.lease, { now: now(), cut: () => (seen.cut ||= halted || o.cut()) });
      if (!seen.cut) await kept(o.on, found);
      return found.outcome === 'proven' ? { said: ` · ${o.on.cli} ${o.on.version} is newer than Briefy shipped with: its controls were checked here and hold` } : found.outcome === 'failed' ? noted(o.untested, found.why, NOT_PASSED) : failed !== null ? noted(o.untested, failed.why, NOT_PASSED) : noted(o.untested, found.why);
    });
  return {
    stop: () => { halted = true; off(); },
    start: async (taskId, lease, untested, stopped = () => false) => {
      try {
        const on = untested.said === '' ? null : await versionOf(lease);
        if (on === null) return untested;
        if (untested.unasked !== true) { attended.set(taskId, on); return untested; }
        return await proved({ taskId, lease, untested, on, cut: stopped });
      } catch (e) {
        return untested.unasked === true ? noted(untested, `the check could not start: ${e instanceof Error ? e.message : String(e)}`) : untested;
      }
    },
  };
};
