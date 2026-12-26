// The daemon kill/restarts as tests, a part in each `restart-daemon-<part>.test.ts`: CI cuts the suite by file
// (`scripts/test-shards.ts`), so only a file of its own lets a part run beside the others.
// A part kills a daemon once at every point by name. With `BRIEFY_RESTARTS=all` the parts share the seeded hundred instead:
// CI sets it weekly, on a run with macOS and for a release.
import { expect } from 'vitest';
import { tempDir } from '../workers/fixture.js';
import { onHost } from '../workers/jail-fixture.js';
import { proveRestarts, seededRuns, type Run } from './restart-crash-fixture.js';
import { PROCESS_CUTS } from './restart-proof-fixture.js';

const PARTS = 2;
export const CRASH_PARTS: readonly number[] = Array.from({ length: PARTS }, (_, i) => i + 1);
/** What each kill/restart pair is asked twice: once by the daemon killed, once by the one after it. */
const BOTH = 2;
const LIMIT_MS = 900_000;

/** A part's kill/restarts. A setting nobody wrote for is refused: read as the short run, it would pass for the hundred. */
export const runsOf = (part: number, asked = process.env['BRIEFY_RESTARTS'] ?? ''): readonly Run[] => {
  if (asked === '') return PROCESS_CUTS.map((cut, i) => ({ cut, seed: (part - 1) * PROCESS_CUTS.length + i + 1 }));
  if (asked !== 'all') throw new Error(`BRIEFY_RESTARTS is '${asked}': it is 'all' or unset`);
  const whole = seededRuns(), share = whole.length / PARTS;
  return whole.slice((part - 1) * share, part * share);
};

export const survivesCrashes = (part: number): void => {
  const runs = runsOf(part), share = runs.length;
  onHost(`loses nothing over ${String(share)} kill/restarts of an owned daemon, at ${PROCESS_CUTS.join(', ')} (part ${String(part)} of ${String(PARTS)})`, async () => {
    const proof = await proveRestarts(await tempDir(), runs);
    expect(proof.completedRestarts).toBe(share);
    expect(proof.runs).toEqual(runs);
    expect(proof.cuts).toEqual(Object.fromEntries(PROCESS_CUTS.map((cut) => [cut, runs.filter((run) => run.cut === cut).length])));
    expect(Object.entries(proof.cuts).filter(([, count]) => count === 0)).toEqual([]);
    expect(proof.counts).toMatchObject({
      unownedRequests: 0, duplicatePrimaryOwners: 0, lostRecordedStates: 0, completionEvidenceViolations: 0,
    });
    expect(proof.counts.recordedStateChecks).toBeGreaterThan(share);
    expect(proof.counts.terminalStateChecks).toBeGreaterThan(share);
    expect(proof.counts.duplicateAttempts).toBeGreaterThanOrEqual(BOTH * share);
    expect(proof.counts.bootRepairs).toBeGreaterThan(0);
    expect(proof.counts.queuedReasonChecks).toBeGreaterThan(share);
    expect(proof.counts.ownerNegativeControls).toBeGreaterThanOrEqual(BOTH * share);
    expect(proof.counts.taskOwnerNegativeControls).toBe(BOTH * share);
    expect(proof.counts.ownershipChecks).toBeGreaterThan(share);
    expect(proof.counts.completionEvidenceChecks).toBeGreaterThan(share);
    process.stdout.write(`${JSON.stringify(proof)}\n`);
  }, LIMIT_MS);
};
