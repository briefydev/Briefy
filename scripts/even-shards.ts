// Which of CI's side-by-side test jobs runs a file (`--shard=i/n`, `ci.yml tests`). vitest gives each job as many files,
// whatever they take, and the run is as long as its slowest job: here each file goes to the job with the least to do.
import { relative } from 'node:path';
import { BaseSequencer, type TestSpecification } from 'vitest/node';

/** Seconds a file's tests take on CI's Linux runner, for the files that take ten or more. They only decide the job a file
 *  runs in: an old number, or a file that is not here, makes the jobs less even and leaves none out. */
const SECONDS: Readonly<Record<string, number>> = {
  'src/browser/backend-chrome.test.ts': 12,
  'src/browser/hand-acts.test.ts': 23,
  'src/browser/page-world.test.ts': 50,
  'src/cli.test.ts': 38,
  'src/core/import-boundary.test.ts': 14,
  'src/core/lifecycle.test.ts': 33,
  'src/drive/drive.test.ts': 12,
  'src/engine/board-drive.test.ts': 15,
  'src/engine/cockpit-drive.test.ts': 20,
  'src/harness/ask-in-auto.test.ts': 20,
  'src/harness/brief.test.ts': 26,
  'src/harness/budget.test.ts': 16,
  'src/harness/check-lane.test.ts': 11,
  'src/harness/credit.test.ts': 67,
  'src/harness/declared-ratchet.test.ts': 19,
  'src/harness/delegated.test.ts': 20,
  'src/harness/diff-base-sites.test.ts': 25,
  'src/harness/disposition.test.ts': 12,
  'src/harness/dry-run.test.ts': 25,
  'src/harness/five-repos.test.ts': 20,
  'src/harness/forced-park.test.ts': 79,
  'src/harness/front-news.test.ts': 35,
  'src/harness/gate-run.test.ts': 36,
  'src/harness/goal-check.test.ts': 28,
  'src/harness/goals.test.ts': 12,
  'src/harness/integrate.test.ts': 14,
  'src/harness/kept-saved.test.ts': 11,
  'src/harness/kill.test.ts': 16,
  'src/harness/land-fix.test.ts': 88,
  'src/harness/landing.test.ts': 39,
  'src/harness/lands-on.test.ts': 10,
  'src/harness/limits.test.ts': 63,
  'src/harness/login-refused.test.ts': 11,
  'src/harness/merge-after.test.ts': 37,
  'src/harness/merge-blocker.test.ts': 31,
  'src/harness/merge-card.test.ts': 91,
  'src/harness/merge-into.test.ts': 44,
  'src/harness/merge-way.test.ts': 30,
  'src/harness/no-change.test.ts': 46,
  'src/harness/parking.test.ts': 25,
  'src/harness/pause.test.ts': 58,
  'src/harness/pr-auto.test.ts': 12,
  'src/harness/pr-crash-points.test.ts': 12,
  'src/harness/pr-open.test.ts': 40,
  'src/harness/pr-publication.test.ts': 38,
  'src/harness/pr-watch.test.ts': 158,
  'src/harness/progress.test.ts': 212,
  'src/harness/race-cross.test.ts': 12,
  'src/harness/readied.test.ts': 44,
  'src/harness/receipts.test.ts': 136,
  'src/harness/reclaim.test.ts': 134,
  'src/harness/reject.test.ts': 14,
  'src/harness/relay-watch.test.ts': 10,
  'src/harness/reported-work.test.ts': 48,
  'src/harness/repos.test.ts': 13,
  'src/harness/restart-daemon-1.test.ts': 96,
  'src/harness/restart-daemon-2.test.ts': 93,
  'src/harness/restart-daemon-3.test.ts': 90,
  'src/harness/restart-daemon-4.test.ts': 95,
  'src/harness/restart.test.ts': 99,
  'src/harness/results.test.ts': 168,
  'src/harness/resume-taken.test.ts': 99,
  'src/harness/review-flight.test.ts': 37,
  'src/harness/review.test.ts': 28,
  'src/harness/room-branch.test.ts': 21,
  'src/harness/room-turns.test.ts': 20,
  'src/harness/rooms.test.ts': 78,
  'src/harness/rotation.test.ts': 19,
  'src/harness/row-news.test.ts': 13,
  'src/harness/silent-restart.test.ts': 34,
  'src/harness/tell-card.test.ts': 29,
  'src/harness/tell-queued.test.ts': 57,
  'src/harness/throwaway.test.ts': 17,
  'src/harness/turn-clock.test.ts': 50,
  'src/harness/turn-queue.test.ts': 13,
  'src/harness/turn.test.ts': 12,
  'src/harness/verify.test.ts': 145,
  'src/made-rule.test.ts': 24,
  'src/memory/migrate.test.ts': 27,
  'src/providers/acp-models.test.ts': 20,
  'src/providers/codex-thread.test.ts': 17,
  'src/providers/turn-check.test.ts': 26,
  'src/test-policy.test.ts': 15,
  'src/tools/git.test.ts': 13,
  'src/tools/shell.test.ts': 53,
  'src/ui/draft-speed.test.ts': 12,
  'src/ui/screens/cockpit-board.test.ts': 12,
  'src/ui/screens/strip-pin.test.ts': 11,
  'src/workers/browser.test.ts': 12,
  'src/workers/check-door.test.ts': 15,
  'src/workers/check-files.test.ts': 10,
  'src/workers/env.test.ts': 10,
  'src/workers/installed-programs.test.ts': 17,
  'src/workers/pool.test.ts': 115,
  'src/workers/reap.test.ts': 24,
  'src/workers/room-terminal.test.ts': 14,
  'src/workers/turn-clock-key.test.ts': 36,
  'src/workers/worktree.test.ts': 38,
};
/** What any other file takes, its imports included; a file above takes its imports on top as well. */
const OTHER = 2;
const IMPORTS = 1;

const secondsOf = (file: string): number => (SECONDS[file] === undefined ? OTHER : SECONDS[file] + IMPORTS);

/** The files of job `index` of `count`, counted from one. Longest first, each to the job with the least so far; the order
 *  the files come in does not count, so every job cuts the same suite the same way and each file is in exactly one. */
export const evenShard = (files: readonly string[], { index, count }: { readonly index: number; readonly count: number }, seconds: (file: string) => number = secondsOf): readonly string[] => {
  const jobs = Array.from({ length: count }, (): { load: number; readonly files: string[] } => ({ load: 0, files: [] }));
  const longest = files.map((file) => ({ file, takes: seconds(file) })).sort((a, b) => b.takes - a.takes || (a.file < b.file ? -1 : 1));
  for (const { file, takes } of longest) {
    const next = jobs.reduce((least, job) => (job.load < least.load ? job : least));
    next.load += takes;
    next.files.push(file);
  }
  return jobs[index - 1]?.files ?? [];
};

export default class EvenShards extends BaseSequencer {
  override shard(specs: TestSpecification[]): Promise<TestSpecification[]> {
    const { root, shard } = this.ctx.config;
    if (shard === undefined) return Promise.resolve(specs);
    const fileOf = (spec: TestSpecification): string => relative(root, spec.moduleId).replaceAll('\\', '/');
    const mine = new Set(evenShard([...new Set(specs.map(fileOf))], shard));
    return Promise.resolve(specs.filter((spec) => mine.has(fileOf(spec))));
  }
}
