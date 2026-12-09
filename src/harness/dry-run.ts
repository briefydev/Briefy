// The dry run (task row 54): before a new install types its own first task, it can watch Briefy do one whole task —
// a real branch and worktree, the real sandbox, the repo's own check, a review and a merge — on a throwaway repo,
// with a scripted worker in place of the model so it costs nothing. Each stage says one line as it happens
// (`tour.step`), read off the real event, never on a timer: what the caption says is what just happened.
import { mkdir, rm, writeFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import type { Stamped } from '../core/events.js';
import { briefLine } from '../core/intent.js';
import { err, ok, type Result } from '../core/result.js';
import { insidePath, sameKey } from '../core/same-path.js';
import { taskRows, type Store } from '../memory/store.js';
import { NOTHING_SIGNED_IN } from '../providers/auth.js';
import { DEMO, dryRunAdapter, dryRunReview, PROBE, type Probed } from '../workers/dry-run.js';
import { gitIn } from '../workers/worktree.js';
import { fileTask } from './identity.js';
import { initRepo } from './init-repo.js';
import type { Booted, BootOptions } from './booted.js';
import { holdingsOf, releaseHoldings } from './repo-holdings.js';

/** How many stages the captions count: branch, tests, sandbox, check, review, ready, merged. */
const STAGES = 7;
/** The stages from the review on wait for the front's news turn about them: their captions belong under its reply. */
const READY_AT = 5;

export type DryRunDeps = {
  /** Where Briefy keeps its own things: the demo repo lives under it, never beside the person's code. */
  readonly home: string;
  /** The daemon's own attach, which hands this folder the boot `bootFor` names. */
  readonly attach: (cwd: string) => Promise<Result<Booted, string>>;
  /** The attachment stopped — its pool and its front. */
  readonly release: (folder: string) => Promise<void>;
  /** Its row out of the sidebar, the way `/repo archive` takes one. */
  readonly archive: (repo: string) => Promise<void>;
  /** The rows it ran, forgotten as it is put away (task row 107): a demo is no history of yours, and kept, its two ids
   *  made the first task you filed #3. */
  readonly store: Pick<Store, 'tasks' | 'forgetTasks'>;
  /** The dry run was watched to its end: the welcome card is never offered again. */
  readonly watched: () => Promise<void>;
};

export type DryRun = {
  /** Make the repo, attach it and file the one task: the folder the client moves to. */
  readonly start: () => Promise<Result<{ readonly folder: string; readonly taskId: string }, string>>;
  /** The boot the dry-run folder attaches with — the scripted worker and no model anywhere, so nothing a person
   *  types there or a report the daemon writes can spend. An ended run's folder boots signed out, with no worker at
   *  all; nothing for a folder outside the runs. */
  readonly bootFor: (cwd: string) => Partial<BootOptions>;
  /** Leave it: the attachment stops, its checkouts are given back, its rows forgotten and the repo is deleted. */
  readonly end: () => Promise<void>;
  /** At boot: a dry run a stopped daemon left behind is put away the same way — any known repo under the home's
   *  `dry-runs`, archived and deleted. **The archived ones too**: `putAway` archives the row first, so a daemon that
   *  stopped part way through left a row only that list still names. */
  readonly sweep: (known: { readonly repos: readonly string[]; readonly archived: readonly string[] }) => Promise<void>;
  /** Whether a repo is one of the dry run's — what the one-time tips stay out of. */
  readonly owns: (repo: string) => boolean;
};

type Stage = { readonly n: number; readonly text: string; readonly fail?: true };

/** The demo repo's one declared check, as `.briefy.json` names it and runs it. */
const DECLARED = 'test (sh test.sh)';
const started = (e: Stamped): Stage | null => (e.type === 'task.started' ? { n: 1, text: `#${e.taskId} got its own branch and worktree — nothing of yours is touched` } : null);
/** The dry run boots with tests first on to show it (`bootFor`); a real task runs without it unless `/tests` says so
 *  (`tests-mode.ts DEFAULT_TESTS`). The caption said only `(/tests on)`, which read as what every task gets. */
const TESTS_FIRST = 'tests first — off by default, `/tests on` turns it on: a second model writes the failing test before anyone builds';
const tested = (e: Stamped): Stage | null => (e.type === 'task.alert' && e.detail.startsWith('tester:') && e.detail.includes('before the build') ? { n: 2, text: TESTS_FIRST } : null);
const checked = (e: Stamped): Stage | null => {
  if (e.type !== 'task.verified') return null;
  return e.passed ? { n: 4, text: `your repo's own check decides "done": ${DECLARED} passed` } : { n: 4, text: 'the check failed — so the task is sent back, never called done', fail: true };
};
const reviewed = (e: Stamped): Stage | null => (e.type === 'task.reviewed' ? { n: 5, text: `a second opinion: ${reviewSaid(e.findings)}` } : null);
const merged = (e: Stamped): Stage | null => (e.type === 'task.merged' ? { n: 7, text: 'merged — that is the loop. Esc goes back to your project' } : null);

/** What an event of the dry run's own task says — `null` for an event that is not a stage, or not about it. */
const stageOf = (e: Stamped, taskId: string): Stage | null => ('taskId' in e && e.taskId === taskId ? (started(e) ?? tested(e) ?? checked(e) ?? reviewed(e) ?? merged(e)) : null);

const reviewSaid = (findings: readonly { readonly path: string; readonly line: number; readonly severity: string; readonly claim: string }[]): string => {
  const first = findings[0];
  return first === undefined ? 'no findings' : `${String(findings.length)} ${first.severity} at ${first.path}:${String(first.line)} — ${first.claim}${first.severity === 'nit' ? ' (a nit: it does not stop the merge)' : ''}`;
};

/** The sandbox's own last words — `Operation not permitted` — without the shell's prefix and the path it already named. */
const lastWords = (said: string): string => said.split(': ').at(-1) ?? said;

const READY: Stage = { n: 6, text: 'ready to take — press d to read the diff, then m to merge it' };
const NO_REVIEW: Stage = { n: 5, text: 'a second opinion: review is off on this machine — `/review on` has another model read every change' };

/** Captions in the order they belong. From the review on, a stage is news the front reports in a turn of its own —
 *  the review before the report that carries the [d] and [m] chips, the merge after `/merge`'s answer — so its
 *  caption waits for that news turn to end and lands as the last line, under it. Anything earlier is said at once. */
const inOrder = (say: (s: Stage) => void) => {
  const news = new Set<string>();
  let held: Stage[] = [];
  return {
    heard: (e: Stamped): void => {
      if (e.type === 'turn.started' && e.kind === 'event') news.add(e.turnId);
      if ((e.type !== 'turn.done' && e.type !== 'turn.error') || !news.delete(e.turnId)) return;
      for (const h of held) say(h);
      held = [];
    },
    place: (stage: Stage): void => {
      if (stage.n >= READY_AT) held.push(stage);
      else say(stage);
    },
  };
};

const sandboxSaid = (p: Probed): Stage =>
  p.refused ? { n: 3, text: `the worker tried to write ${PROBE.replace(/^.*\/(?=briefy-dry-run)/u, '~/')}, outside its folder — the sandbox refused: ${lastWords(p.said)}` } : { n: 3, text: `the sandbox is off here: ${p.said} — \`briefy doctor\` says why`, fail: true };

/** The demo repo, made fresh: its files, then one first commit. */
const makeRepo = async (folder: string): Promise<Result<string, string>> => {
  await rm(folder, { recursive: true, force: true });
  for (const [path, text] of Object.entries(DEMO.files)) {
    await mkdir(dirname(join(folder, path)), { recursive: true });
    await writeFile(join(folder, path), text);
  }
  const made = await initRepo(folder, { probed: true, takes: Object.keys(DEMO.files).length, skips: [], protected: [], risky: [], nested: [], ignore: '' }, 'fresh');
  if (!made.ok) return err(made.error);
  const head = await gitIn(folder, ['rev-parse', 'HEAD']);
  return head.ok ? ok(head.value) : err(head.error.message);
};

export const createDryRun = (d: DryRunDeps): DryRun => {
  // One folder per run, so a run's rows never meet the last one's; the name the sidebar shows is `dry-run`.
  const runs = join(d.home, 'dry-runs');
  const owns = (repo: string): boolean => insidePath(repo, runs);
  let folder = '';
  let told: (p: Probed) => void = () => undefined;
  let unsubscribe: () => void = () => undefined;

  /** The captions: each stage once, in the order it happened, on the folder's own bus. */
  const narrate = (b: Booted, taskId: string): void => {
    const said = new Set<number>();
    const say = (s: Stage): void => {
      if (said.has(s.n)) return;
      said.add(s.n);
      b.bus.emit({ type: 'tour.step', n: s.n, of: STAGES, text: s.text, fail: s.fail === true });
    };
    told = (p) => {
      say(sandboxSaid(p));
    };
    const line = inOrder(say);
    unsubscribe = b.bus.subscribe((e) => {
      const stage = stageOf(e, taskId);
      if (stage !== null) line.place(stage);
      // The report the daemon writes after the review carries the [d] and [m] chips: the cue comes under it.
      if (e.type === 'task.reviewed' && e.taskId === taskId) line.place(READY);
      // Review is a machine-wide choice, and off it files no review to wait for: the stage says so, and the cue follows.
      if (e.type === 'task.done' && e.taskId === taskId && b.tasks.reviewMode() === 'off') for (const st of [NO_REVIEW, READY]) line.place(st);
      if (e.type === 'task.merged' && e.taskId === taskId) void d.watched();
      line.heard(e);
    });
  };

  /** One repo put away: its row, its attachment, its checkouts and its folder. **The row goes first** (walk 6,
   *  2026-11-29): a listed row that is not attached is one a phone's call attaches (`phone-attach.ts`), and the row stayed
   *  listed from the release until the folder was deleted. The archive is a config write alone (`repo-rows.ts`), which
   *  the attachment never hears. */
  const putAway = async (repo: string): Promise<void> => {
    await d.archive(repo);
    await d.release(repo);
    await releaseHoldings(await holdingsOf(repo));
    d.store.forgetTasks(taskRows(d.store).filter((r) => r.repo !== null && sameKey(r.repo, repo)).map((r) => r.id));
    await rm(dirname(repo), { recursive: true, force: true });
  };

  const end = async (): Promise<void> => {
    unsubscribe();
    if (folder === '') return;
    const was = folder;
    folder = '';
    await putAway(was);
  };

  /** The live run's folder gets the scripted worker, on a dial that waits for the `m` its sixth caption asks for: on the
   *  default, full-auto, the task merged itself a second after the review and emptied the diff `d` had opened (E163, 2026-12-09).
   *  **Any other folder of the runs' boots signed out, with no worker** (walk 6, 2026-11-29): an ended run's repo that came back up booted on the real login and looked up models and quota for six minutes. Nothing booted there can spend. */
  const bootFor = (cwd: string): Partial<BootOptions> => {
    if (folder !== '' && sameKey(cwd, folder)) return { adapters: [dryRunAdapter((p) => {
      told(p);
    })], supervisor: [{ name: 'dry-run:tester', ask: (input) => Promise.resolve(ok(dryRunReview(input))) }], auth: NOTHING_SIGNED_IN, preferred: null, tests: 'on', dial: 'auto-edits' };
    return owns(cwd) ? { adapters: [], supervisor: [], auth: NOTHING_SIGNED_IN, preferred: null } : {};
  };

  return {
    bootFor,
    end,
    sweep: async (known) => {
      for (const repo of new Set([...known.repos, ...known.archived].filter(owns))) await putAway(repo);
    },
    owns,
    start: async () => {
      await end();
      folder = join(runs, String(Date.now()), 'dry-run');
      const base = await makeRepo(folder);
      if (!base.ok) return err(`the dry run could not make its repo: ${base.error}`);
      const booted = await d.attach(folder);
      if (!booted.ok) return err(`the dry run could not open its repo: ${booted.error}`);
      const b = booted.value;
      // **The task carries the done-when the tour says it has** (decision 26, 2026-11-16): Briefy's usual lines go in only
      // where a request asks for them, so the bare line left the tester no line to test (`tester.ts linesForTester`) and
      // the tour never reached its tests-first stage. One intent, filed and announced the same.
      const doneWhen = [`${DEMO.test.path} passes`, `${DECLARED} passes`];
      const brief = briefLine({ task: DEMO.line, constraints: [], doneWhen, mode: 'implement' });
      const filed = fileTask(b.store, { repoRoot: b.repo, base: base.value, brief, rulesHash: '', cardHash: '' }, 'implement');
      if (!filed.ok) return err(`the dry run could not file its task: ${filed.error.message}`);
      const taskId = filed.value.id;
      narrate(b, taskId);
      b.bus.emit({ type: 'tour.step', n: 0, of: STAGES, text: `a dry run: a scripted worker, no model, nothing spent. It types one line for you — "${DEMO.line}"`, fail: false });
      b.bus.emit({ type: 'task.created', taskId, brief, compiled: { task: DEMO.line, constraints: [], doneWhen, mode: 'implement' } });
      b.tasks.start(taskId, brief, 'implement');
      return ok({ folder, taskId });
    },
  };
};
