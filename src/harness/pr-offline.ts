// **A PR that could not reach GitHub opens by itself when GitHub answers** (the owner, 2026-09-25: "it should work
// automatically when internet is back"). `/pr 101` in the outage ended on GitHub's silence, and nothing tried again;
// full-auto's own PRs were held in the same words. Now the row says the PR waits, GitHub is asked every few seconds, and
// the same PR is made the moment it answers.
//
// Neither git nor `gh` says as data why the other side failed it, so their words are never read for it: the act is marked
// (`remoteErr`), and the host itself is asked.
import { causeIn, faulted } from '../core/fault.js';
import { err, type Result } from '../core/result.js';
import { sleep } from '../core/time.js';
import { NET, type Net } from './offline.js'; import { isOff, type Off } from '../core/cut-off.js';

export const PR_WAITS = 'GitHub did not answer — the PR waits for the network and opens by itself when it is back';

/** A git or `gh` call that failed on what the remote did, in its own words. */
export const remoteErr = (said: string): ReturnType<typeof err<string>> => faulted(said, { cause: { kind: 'remote' } });

/** The address to ask, off a remote's or a pull request's own. GitHub's where that names no host of the internet: a folder,
 *  or an SSH config's own name for one, which would never answer. */
export const hostUrl = (at: string): string => {
  const host = /^git@([\w.-]+):/u.exec(at)?.[1] ?? (URL.canParse(at) ? new URL(at).hostname : '');
  return `https://${host.includes('.') ? host : 'github.com'}`;
};

/** What a failed act may do now: `wait` while its host is silent, `again` where the host answers and may only have
 *  dropped that one call, null where the remote is not what failed it. */
export const afterRemote = async (r: Result<unknown, string>, host: string, net: Net = NET): Promise<'wait' | 'again' | null> => {
  if (causeIn(r)?.kind !== 'remote') return null;
  return (await net.probe(host)) ? 'again' : 'wait';
};

/** The act again once its host answers, and again while the host is what fails it; what it says when it is made is
 *  its own. `say` is the row's line for an ending that is not. However long the network is gone, as a task waits
 *  (`offline.ts`): one probe every few seconds, shared by every PR that waits (`NET`). Once `off` gives a reason the wait
 *  is over, and `again` says it. */
export const whenGithubAnswers = (again: () => Promise<Result<string, string>>, say: (line: string) => void, at: { readonly host: string; readonly net?: Net | undefined; readonly off?: Off | undefined }): void => {
  const net = at.net ?? NET;
  const wait = async (): Promise<void> => {
    for (;;) {
      await sleep(net.everyMs);
      if (!isOff(at.off) && !(await net.probe(at.host))) continue;
      const r = await again();
      if (r.ok) return;
      if ((await afterRemote(r, at.host, net)) !== 'wait') {
        say(`the PR did not open — ${r.error}`);
        return;
      }
    }
  };
  void wait();
};
