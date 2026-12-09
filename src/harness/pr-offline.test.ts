// A PR's push that GitHub dropped waits for GitHub as an outage does; a refusal and a remote that is not there never
// wait — saying them is the cure (proof run 15: the Users PR's push, never tried again, never opened).
import { describe, expect, it, vi } from 'vitest';
import { ok } from '../core/result.js';
import { prOffline, repairOffline, whenGithubAnswers } from './pr-offline.js';

describe('a PR failure that waiting cures', () => {
  it('is the network, or a push GitHub dropped on its side', () => {
    expect(prOffline('error connecting to api.github.com')).toBe(true);
    expect(prOffline("push failed: failed to push some refs to 'https://github.com/o/r.git'")).toBe(true);
    expect(prOffline('push failed: RPC failed; HTTP 502 curl 22 The requested URL returned error: 502')).toBe(true);
    expect(prOffline('push failed: ! [remote rejected] feat/x -> feat/x (failed to update ref)')).toBe(true);
  });

  it('is never a refusal, a push that is not a fast-forward, or a remote that is not there', () => {
    expect(prOffline('push failed: ! [rejected] feat/x -> feat/x (fetch first)')).toBe(false);
    expect(prOffline('push failed: ! [remote rejected] feat/x -> feat/x (protected branch hook declined)')).toBe(false);
    expect(prOffline('push failed: src/a.ts:512:3 error from the pre-push hook')).toBe(false);
    expect(prOffline("push failed: 'origin' does not appear to be a git repository")).toBe(false);
  });
});

describe('a repair’s failure that waiting cures', () => {
  it('is a connection cut or a 5xx, on its read or its push, and never a refusal with no network word', () => {
    const cut = ['The requested URL returned error: 502', 'the remote end hung up unexpectedly', 'Recv failure: Connection reset by peer', 'Could not resolve host: github.com'];
    for (const words of cut) expect([words, repairOffline(`push failed: ${words}`), repairOffline(`remote read failed: ${words}`)]).toEqual([words, true, true]);
    for (const words of ["failed to push some refs to 'https://github.com/o/r.git'", "couldn't find remote ref feat/x", '! [rejected] x -> x (fetch first)', 'src/a.ts:512:3 error']) {
      expect([words, repairOffline(`push failed: ${words}`), repairOffline(`remote read failed: ${words}`)]).toEqual([words, false, false]);
    }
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
          { everyMs: 0, probe: () => Promise.resolve((probes += 1) > OUTAGE_PROBES) },
        );
      });
    } finally {
      now.mockRestore();
    }
    expect(probes).toBe(OUTAGE_PROBES + 1);
    expect(said).toEqual([]);
  });
});

