// **Full-auto: done means merged** (row 1, decisions of 2026-09-24). Until now full-auto merged finished work into
// the owner's own checkout and never published it (`modes.ts`, plan §13). For a repo on GitHub that is half the
// job: the owner comes back to work that never left the machine. Now full-auto pushes, opens the PR, and the
// watch (`pr-watch.ts`) takes it the rest of the way — fixing red CI, comments and conflicts, then merging on
// GitHub when CI is green on the commit it pushed.
//
// It is Briefy that publishes, never a worker: a worker's push is still a card in every mode (`modes.ts OUTWARD`).
// And the owner's words win: "never push" keeps it local — the merge into the checkout, as before — and
// "never merge PRs to main" stops it at the open PR. The first time it publishes in a repo it says so, once.
import { err } from '../core/result.js';
import { ownAct, refusedOwn, rulesSay } from './judge.js';
import { gh as realGh } from './gh.js';
import { prTask, rearmWaitingPrs, sayPr, type PrDeps } from './pr-open.js';
import { git, mergeTask } from './results.js';
import type { AutoMerge } from './merge-wait.js';
import { reofferDeclared } from './declared-offer.js';
import { heldPushes } from './merge-push.js';
import { createPrWatch, type PrWatch, type PrWatchDeps } from './pr-watch.js';
import { doorsOf, filmer, keepFilmer } from './pr-video.js';
import { workerFilmer } from './pr-video-worker.js';
import type { Front } from './front.js';
import { createPrReviews } from './pr-review.js';
import { takeIssues } from './issues.js';
import { LINEAR_DOOR, takeLinear } from './linear.js';
import { linearTeamOf } from './linear-said.js';
import { watchMain } from './main-watch.js';
import { watchEdits } from './edited-after.js';
import { runSchedules } from './every.js';
import { originOf, repoOffers, type RepoOffers } from './goal-publish.js';
import { queueOn } from './merge-queue.js';
import { neverAskFor } from './never.js';
import { publishRepo, repoAct } from './publish-repo.js';
import { folderKey, repoKey } from '../core/same-path.js';
import type { Profile } from './modes.js';

const ON_GITHUB = /github\.com[:/]/u;

/** Does this repo publish? An `origin` on GitHub, a `gh` that is logged in, and no rule of the owner's that
 *  refuses a push. Asked each time: a rule written a minute ago counts now. The main watch's gate, and a task's probe's
 *  before it files a heal (`main-watch.ts healHeld`, wired in `boot.ts`). */
export const publishes = async (d: Pick<PrDeps, 'store' | 'gh'>, cwd: string): Promise<boolean> => {
  const origin = await git(cwd, ['config', '--get', 'remote.origin.url']);
  if (!origin.ok || !ON_GITHUB.test(origin.value)) return false;
  // Asked, not acted: a pending override is the push's own, not this question's.
  if (rulesSay(d.store, ownAct('push', 'to origin')).kind === 'deny') return false;
  return (await (d.gh ?? realGh)(cwd, ['auth', 'status'])).ok;
};

/** Whether full-auto's work goes out as a PR here: the repo publishes, and no merge queue stands before its main. */
const opensPr = async (d: PrDeps, cwd: string): Promise<boolean> => !(await queueOn(git, cwd)) && (await publishes(d, cwd));

const FIRST = 'full-auto now pushes and merges here — say "never push" to stop';

/** The disposition's merge, on full-auto: publish where the repo publishes, else `merge` as ever. No asker — full-
 *  auto raises no cards, so a rule that says "ask me before a PR" refuses rather than waits. With the repo's merge queue
 *  on, `merge` is the road: it puts the work in the queue (`merge-queue.ts`), and a PR GitHub merged would move main past
 *  it — PR #19 (2026-10-28 04:34) took a goal's 74 files to main with no full run, and main was red. */
const publishOrMerge = (d: PrDeps & { readonly repo: string; readonly lift: RepoOffers['lift'] }, cwd: string, merge: AutoMerge): AutoMerge => async (id, by) => {
  if (!(await opensPr(d, cwd))) return merge(id, by);
  // …and a pull request is a privileged effect as much as a merge (front-door E4): the dial the disposition took it on is
  // asked again before it opens, so full-auto turned off meanwhile opens none (`merge-wait.ts dialStill`).
  const off = by?.dial?.() ?? null;
  if (off !== null) return err(`not published — ${off}`);
  d.lift(id);
  const before = d.store.prsOf(d.repo);
  const opened = await prTask({ store: d.store, bus: d.bus, unattended: true, ...(d.gh === undefined ? {} : { gh: d.gh }) }, cwd, id, { video: 'auto' });
  if (!opened.ok) return err(`not published — ${opened.error}`);
  if (before.ok && before.value.length === 0) sayPr(d, id, FIRST);
  return opened;
};

/** A goal whose owner asked for a GitHub repo lands nowhere before there is one, nor here while it cannot be reached
 *  (`goal-publish.ts`). */
const unlessHeld = (why: (id: string) => Promise<string | null>, merge: AutoMerge): AutoMerge => async (id, by) => {
  const wait = await why(id);
  return wait === null ? merge(id, by) : err(wait);
};

/** Everything the PR road needs from a repo's boot, and the two things it hands back: the disposition's merge, and
 *  the watch to stop with the attachment. */
export type PrRoad = PrWatch & { readonly merge: AutoMerge; /** Repository publishing capability, independent of goal membership. */ readonly publishes: () => Promise<boolean>; /** Legacy callback: offer an owner-requested repo on a card with the queue off; always false for goal members. */ readonly perTask: (goalId: string) => Promise<boolean> };

export const createPrRoad = (d: Omit<PrWatchDeps, 'gh'> & { readonly dial: () => Profile; readonly gh?: PrWatchDeps['gh']; readonly front?: Front; readonly ownCalls?: () => boolean; readonly film?: Parameters<typeof workerFilmer>[1]; /** Whether PR films are on (`core/config.ts featureOn`); on where none says. */ readonly films?: () => boolean }): PrRoad => {
  const gh = d.gh ?? realGh;
  if (d.front !== undefined) {
    const video = { store: d.store, repo: d.repo, cwd: d.cwd, gh, doors: doorsOf(d.front), ...(d.ownCalls === undefined ? {} : { ownCalls: d.ownCalls }) };
    keepFilmer(d.repo, d.film === undefined ? filmer(video) : workerFilmer(video, d.film), d.films);
  }
  const watch = createPrWatch({ ...d, gh });
  // What an earlier merge here left to ask — a worker's `.briefy.json` kept out of it — asked again: a card does not
  // outlive the daemon, the ref it is kept in does (`declared-offer.ts`).
  void reofferDeclared({ git, repo: d.cwd, asker: d.asker, bus: d.bus });
  const own = { store: d.store, bus: d.bus, repo: d.repo, gh };
  // …and a PR that waited for the network when the daemon before this one stopped, taken up again (`rearmWaitingPrs`).
  rearmWaitingPrs(own, d.cwd, { dial: d.dial() });
  // …and a merge whose push to origin a restart cut off, said on its row with the `/merge` that finishes it (`merge-push.ts`).
  void heldPushes(own, d.cwd);
  // Every PR Briefy did not open, reviewed on GitHub where the owner turned it on (`pr-review.ts`).
  const reviews = createPrReviews({ gh, cwd: d.cwd, folder: repoKey(d.cwd), store: d.store, bus: d.bus, repo: d.repo, rungs: () => d.front?.ladder() ?? [], start: d.start, auto: d.auto, asker: d.asker });
  // Open issues labelled `briefy`, taken as work through the front's own door (`issues.ts`).
  const front = d.front;
  const issues = takeIssues({ gh, cwd: d.cwd, file: () => (front === undefined ? null : (line) => front.file(line, { goal: false })) });
  // The same, from the Linear team this folder is bound to (`linear.ts`): nothing is asked until a key and a team are.
  const linear = takeLinear({ key: () => d.store.doorOf(LINEAR_DOOR), team: () => linearTeamOf(repoKey(d.cwd)), file: () => (front === undefined ? null : (line) => front.file(line, { goal: false })) });
  // Lines on a clock, filed through the same door when their time comes (`every.ts`).
  const clock = runSchedules({ folder: folderKey(d.cwd, d.repo), cwd: repoKey(d.cwd), file: () => (front === undefined ? null : (line) => front.file(line)) });
  // Filing a heal reads the selected dial, including shadow; merging still reads `auto` in force.
  const main = watchMain({ cwd: d.cwd, store: d.store, bus: d.bus, start: d.start, dial: d.dial, publishes: () => publishes(own, d.cwd) });
  // What the owner changed after a task landed, said once a commit (`edited-after.ts`, S5).
  const edits = watchEdits({ cwd: d.cwd, store: d.store, bus: d.bus, repo: d.repo });
  const origin = async (): ReturnType<Parameters<typeof repoOffers>[0]['origin']> => {
    const at = await originOf(d.cwd);
    if (await queueOn(git, d.cwd)) return 'other';
    if (!at.ok) return 'unread';
    if (at.value === '') return 'none';
    return ON_GITHUB.test(at.value) && refusedOwn({ store: d.store }, 'push', 'to origin') === null ? 'github' : 'other';
  };
  const offers = repoOffers({ store: d.store, bus: d.bus, cwd: d.cwd, repo: d.repo, asker: d.asker, origin, quiet: () => neverAskFor(d.store, d.repo) !== null, refused: (words) => refusedOwn({ store: d.store }, 'push', repoAct(...words)), publish: (words) => publishRepo({ store: d.store, asker: d.asker, gh }, d.cwd, words), say: (detail) => { d.bus.emit({ type: 'task.alert', taskId: '', kind: 'pr', detail }); } });
  const here: AutoMerge = (id, by) => {
    offers.lift(id);
    return mergeTask({ store: d.store, bus: d.bus, asker: d.asker }, d.cwd, id, { ...by, auto: true });
  };
  let stopped = false;
  const stop = (): Promise<void> => { if (!stopped) { stopped = true; reviews.stop(); issues.stop(); linear.stop(); main.stop(); clock.stop(); edits.stop(); offers.stop(); } return watch.stop(); };
  // Preserve the queue's provisioning hold. With either setting, goal members wait for the judged goal landing.
  return { ...watch, stop, drain: stop, merge: unlessHeld(offers.waits, publishOrMerge({ ...own, lift: offers.lift }, d.cwd, unlessHeld(offers.unreached, here))), publishes: () => publishes(own, d.cwd), perTask: offers.perTask };
};
