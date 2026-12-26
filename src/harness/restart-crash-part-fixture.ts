// One part of the seeded daemon kill/restarts, as a test: `restart-daemon-<part>.test.ts` each run one.
// CI cuts the suite by file (`scripts/test-shards.ts`), so only a file of its own lets a part run beside the others.
import { expect } from 'vitest';
import { tempDir } from '../workers/fixture.js';
import { onHost } from '../workers/jail-fixture.js';
import { proveRestarts, RESTARTS, runsIn } from './restart-crash-fixture.js';

const PARTS = 4;
export const CRASH_PARTS: readonly number[] = Array.from({ length: PARTS }, (_, i) => i + 1);
/** What each kill/restart pair is asked twice: once by the daemon killed, once by the one after it. */
const BOTH = 2;
const LIMIT_MS = 900_000;

export const survivesCrashes = (part: number): void => {
  const at = { part, of: PARTS };
  const share = RESTARTS / PARTS;
  onHost(`completes ${String(share)} seeded owned-daemon kill/restarts with zero invariant violations (part ${String(part)} of ${String(PARTS)})`, async () => {
    const proof = await proveRestarts(await tempDir(), at);
    expect(proof.completedRestarts).toBe(share);
    expect(proof.runs).toEqual(runsIn(at));
    expect(Object.values(proof.cuts).reduce((sum, count) => sum + count, 0)).toBe(share);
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
