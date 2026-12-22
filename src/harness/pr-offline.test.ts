// A PR's push that GitHub dropped waits for GitHub as an outage does; a refusal and a remote that is not there never
// wait — saying them is the cure (proof run 15: the Users PR's push, never tried again, never opened).
import { describe, expect, it, vi } from 'vitest';
import { err, ok } from '../core/result.js';
import { afterRemote, hostUrl, remoteErr, whenGithubAnswers } from './pr-offline.js';

const HOST = 'https://github.com';

describe('what a failed git or gh call may do now', () => {
  const answers = ({ up }: { readonly up: boolean }) => ({ everyMs: 0, probe: vi.fn(() => Promise.resolve(up)) });

  it('waits while the host is silent, and goes once more where it answers', async () => {
    expect(await afterRemote(remoteErr('push failed: x'), HOST, answers({ up: false }))).toBe('wait');
    expect(await afterRemote(remoteErr('push failed: x'), HOST, answers({ up: true }))).toBe('again');
  });

  it('never asks for a failure the remote had no part in, whatever its words', async () => {
    const net = answers({ up: false });
    expect(await afterRemote(err('push failed: could not resolve host: github.com'), HOST, net)).toBeNull();
    expect(await afterRemote(ok('pushed'), HOST, net)).toBeNull();
    expect(net.probe).not.toHaveBeenCalled();
  });

  it('asks the host the remote names, and GitHub where that is no host of the internet', () => {
    expect(['git@github.com:o/r.git', 'https://git.corp.example/o/r.git', 'ssh://git@github.com/o/r', '../r.git', 'git@github-work:o/r.git', ''].map(hostUrl)).toEqual([HOST, 'https://git.corp.example', HOST, HOST, HOST, HOST]);
  });
});

/** A clock that moves ten minutes each time it is read, so a two-hour outage passes in a few probes. */
const TEN_MINUTES = 600_000;
/** Probes that fail before GitHub answers: two hours of that clock. */
const OUTAGE_PROBES = 12;

describe('a PR that waits for GitHub', () => {
  // Proof run 17 (2026-09-26): the network was gone 18:34–20:31; an hour's cap said "the PR waits for /pr", and two
  // finished PRs were typed by hand once it was back.
  it('opens when GitHub answers, however long it was gone, and never hands the PR back', async () => {
    let clock = 0;
    const now = vi.spyOn(Date, 'now').mockImplementation(() => (clock += TEN_MINUTES));
    let probes = 0;
    const said: string[] = [];
    try {
      await new Promise<void>((resolve) => {
        whenGithubAnswers(
          () => {
            resolve();
            return Promise.resolve(ok('opened PR #4'));
          },
          (line) => said.push(line),
          { host: HOST, net: { everyMs: 0, probe: () => Promise.resolve((probes += 1) > OUTAGE_PROBES) } },
        );
      });
    } finally {
      now.mockRestore();
    }
    expect(probes).toBe(OUTAGE_PROBES + 1);
    expect(said).toEqual([]);
  });
});

