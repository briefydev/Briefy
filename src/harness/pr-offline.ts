// **A PR that could not reach GitHub opens by itself when GitHub answers** (the owner, 2026-09-25: "it should work
// automatically when internet is back"). `/pr 101` in the outage ended "gh pr create failed … error connecting to
// api.github.com", and nothing tried again; full-auto's own PRs were held in the same words. Now the row says the PR
// waits, GitHub is asked every few seconds, and the same PR is made the moment it answers.
import type { Result } from '../core/result.js';
import { sleep } from '../core/time.js';
import { offline } from '../workers/reach.js';
import { NET, type Net } from './offline.js';

const GITHUB = 'github';

export const PR_WAITS = 'GitHub did not answer — the PR waits for the network and opens by itself when it is back';

/** **A push GitHub dropped on its side** — a connection cut mid-push, a 5xx, a ref update that lost a race, or nothing
 *  said but "failed to push some refs" (proof run 15: the Users PR's push, minutes after the machine was back online,
 *  never tried again and never opened). Waiting cures it as it cures an outage. Never a refusal, a missing remote or a
 *  push that is not a fast-forward: those are the repo's answer, and saying them is the cure. */
const CUT = /RPC failed|remote end hung up|unexpected disconnect|early EOF|connection (?:was )?(?:reset|closed)|empty reply from server|SSL_ERROR_SYSCALL|operation timed out|\b(?:HTTP(?:\/[\d.]+)?|error:?) 5\d\d\b|internal server error|bad gateway|service unavailable/iu;
const LOST = /failed to update ref|cannot lock ref|failed to push some refs to '[^']*'$/iu;

/** Whether a PR's failure is the network's or GitHub's own, which waiting cures. */
export const prOffline = (error: string): boolean => offline(error) || (error.startsWith('push failed:') && (CUT.test(error) || LOST.test(error)));
/** The same of a repair's read of its PR branch and its push, in a network's own words alone: a hook that refuses silently is
 *  heard as "failed to push some refs" too, and a repair is tried again on every read. */
export const repairOffline = (error: string): boolean => offline(error) || (/^(?:push|remote read) failed:/u.test(error) && CUT.test(error));

/** The act again once GitHub answers, and again while the network is what fails it; what it says when it is made is
 *  its own. `say` is the row's line for an ending that is not. **However long the network is gone**, as a task waits
 *  (`offline.ts`): an hour's cap dropped the wait with "the PR waits for /pr", and proof run 17's two-hour outage
 *  (18:34–20:31, 2026-09-26) left two finished PRs to be typed by hand once the network was back. One probe every
 *  few seconds, shared by every PR that waits (`NET`). */
export const whenGithubAnswers = (again: () => Promise<Result<string, string>>, say: (line: string) => void, net: Net = NET): void => {
  const wait = async (): Promise<void> => {
    for (;;) {
      await sleep(net.everyMs);
      if (!(await net.probe(GITHUB))) continue;
      const r = await again();
      if (r.ok) return;
      if (!offline(r.error)) {
        say(`the PR did not open — ${r.error}`);
        return;
      }
    }
  };
  void wait();
};
