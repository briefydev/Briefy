// **Each red already on a task's base, filed once as its own fix** (S259; out of `recourse.ts`, which files it while it
// judges a refusal). A file a heal not yet ended names is not filed again, whichever task found it, and that heal is the
// one said — looked for again by `fileHeal` after the awaits, so a task side by side that filed it meanwhile is found.
// The heal names each file with the command that runs only them, and lands where the task lands: a goal task's base is a
// goal commit, which the default branch must never take by a heal.
//
// **The plan's rules, here as on the main watch** (2026-11-16 audit): the heal is charged to the request of the task that
// found it (`heal-charge.ts`), never an allowance of its own; it passes the main watch's own gate (`healHeld`: full-auto,
// in a repo that publishes — a bench 2026-11-16 filed one in a repo with no remote, for a red its own jail made) — else
// the red is said on the task and nothing is filed; a red the jail, or a tool or service it
// lacks, made is said as an environment limit; and one a heal already failed on waits for new evidence (`heal-rules.ts`).
import { err, ok, type Result } from '../core/result.js';
import type { StartTask } from '../tools/types.js';
import { defaultBranch } from '../workers/daemon-git.js';
import { SHORT, type Red } from './heal-line.js';
import type { TaskRunnerOptions } from './legs.js';
import { fileHeal, healerOf, healHeld, repeatedOf, subjectAt, withoutLimits } from './main-watch.js';
import type { Profile } from './modes.js';
import { evidenceLine, type Evidence } from './throw-probe.js';
import type { Check } from './verify.js';

/** What filing reads of the runner. `start`, `dial` or `publishes` absent (a test, an eval): nothing is filed. */
type Deps = Pick<TaskRunnerOptions, 'store' | 'bus' | 'repo' | 'dial' | 'publishes'> & { readonly start?: StartTask };
type Based = Extract<Evidence, { readonly kind: 'based' }>;

/** The test files a red check named it failed in. */
export const filesOf = (c: Check): readonly string[] => [...new Set([...(c.failing ?? []), ...(c.execution?.setupFailed ?? [])])];

/** A file's evidence in words, led by the heal its red already on the base is filed to: first, so a row cut short still
 *  names it. */
export const healedSaid =
  (heals: ReadonlyMap<string, string>) =>
  (e: Evidence): string => {
    const heal = heals.get(e.file);
    return `${heal === undefined ? '' : `#${heal} heals `}${evidenceLine(e)}`;
  };

/** A goal task's older row may not keep its landing yet. Resolve its goal before falling back to the default branch:
 *  an unknown goal branch is never permission to send its commits to main. An explicit landing still wins. */
export const healLanding = (store: Deps['store'], taskId: string): Result<string | null, string> => {
  const read = store.task(taskId);
  if (!read.ok) return err(`task #${taskId} could not be read: ${read.error.message}`);
  const row = read.value;
  if (row === null) return err(`task #${taskId} was not found`);
  if (row.landsOn !== null) return row.landsOn === '' ? err(`task #${taskId} lands on no branch`) : ok(row.landsOn);
  if (row.goalId === null) return ok(null);
  const goal = store.goal(row.goalId);
  if (!goal.ok) return err(`goal ${row.goalId}'s branch could not be read: ${goal.error.message}`);
  const branch = goal.value?.branch;
  return branch ? ok(branch) : err(`goal ${row.goalId} has no branch to repair`);
};

/** Each red test check, cut to the files no open heal has, with the probe's words for them. */
const redOf = (tests: readonly Check[], fresh: readonly Based[]): readonly Red[] => tests.flatMap((c) => {
  const mine = fresh.filter((e) => filesOf(c).includes(e.file));
  const [one] = mine;
  return one === undefined ? [] : [{ name: c.name, evidence: `${c.evidence}\n${mine.map(evidenceLine).join('\n')}`, alone: { files: mine.map((e) => e.file), run: one.run } }];
});

/** Past the landing: the environment limit and the dial, then the filing, charged to the task that found the red. */
const fileFound = async (o: Deps & { readonly start: StartTask }, at: { readonly taskId: string; readonly sha: string; readonly into: string | null }, found: readonly Red[]): Promise<ReadonlyMap<string, string> | null> => {
  const branch = at.into ?? (await defaultBranch(o.repo));
  const red = withoutLimits(o.bus, { branch, sha: at.sha, taskId: at.taskId }, found);
  if (red.length === 0) return null;
  // The main watch's own gate: full-auto, in a repo that publishes. Without a dial or a publish reader, neither holds.
  const held = await healHeld({ dial: o.dial ?? ((): Profile => 'manual'), publishes: o.publishes ?? (() => Promise.resolve(false)) });
  if (held !== '') {
    const files = red.flatMap((c) => c.alone?.files ?? []).join(', ');
    o.bus.emit({ type: 'task.alert', taskId: at.taskId, kind: 'declared', detail: `${branch} is red at ${at.sha.slice(0, SHORT)} before this change: ${files} — ${held}` });
    return null;
  }
  const subject = await subjectAt(o.repo, at.sha);
  const repeats = await repeatedOf(o.repo, o.store, { branch, sha: at.sha, red });
  return fileHeal({ cwd: o.repo, store: o.store, bus: o.bus, start: o.start }, { branch, sha: at.sha, subject, red, finder: at.taskId, repeats, ...(at.into === null ? {} : { into: at.into }) });
};

/** Each red already on the base (`based`) filed once as its own fix, from that base. Each based file, by the task id of
 *  the heal that has it. */
export const healed = async (o: Deps, taskId: string, tests: readonly Check[], evidence: readonly Evidence[]): Promise<ReadonlyMap<string, string>> => {
  const based = evidence.flatMap((e) => (e.kind === 'based' ? [e] : []));
  const open = new Map(based.flatMap((e) => {
    const heal = healerOf(o.store, e.file, tests.find((c) => filesOf(c).includes(e.file))?.evidence);
    return heal === null ? [] : [[e.file, heal] as const];
  }));
  const fresh = based.filter((e) => !open.has(e.file));
  const first = fresh[0];
  if (o.start === undefined || first === undefined) return open;
  const landing = healLanding(o.store, taskId);
  if (!landing.ok) {
    o.bus.emit({ type: 'task.alert', taskId, kind: 'declared', detail: `cannot file heal: ${landing.error}` });
    return open;
  }
  const heals = await fileFound({ ...o, start: o.start }, { taskId, sha: first.base, into: landing.value }, redOf(tests, fresh));
  return heals === null ? open : new Map([...open, ...heals]);
};
