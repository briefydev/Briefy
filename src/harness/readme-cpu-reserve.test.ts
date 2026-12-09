// Goal g196 (task #2655, c396bb52e) taught the daemon to book a measured adapter's own CPU cores against the
// load-adjusted worker budget instead of cutting every worker's count by the same share of machine load
// (src/core/pressure.ts admission, src/core/semaphore.ts cpuFits, src/harness/limits.ts slowed). A user who reads
// the docs' "Under the hood" section relies on it to say why a worker is held and what changes that; these checks
// fail until the docs task adds that, in the docs' own words. The section moved from README.md to docs/how-it-works.md
// when the README was cut to a newcomer's five minutes (the owner, 2026-10-29).
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';

const README = readFileSync(fileURLToPath(new URL('../../docs/how-it-works.md', import.meta.url)), 'utf8');

/** The "Under the hood" details block: where the docs already explain what slows a new worker down. */
const underTheHood = (): string => {
  const start = README.indexOf('<summary><b>Under the hood</b>');
  const end = README.indexOf('</details>', start);
  if (start === -1 || end === -1) throw new Error('docs/how-it-works.md lost its "Under the hood" details block');
  return README.slice(start, end);
};

describe('the docs say what goal g196 added to worker CPU limiting', () => {
  it('names the new CPU hold on a queued row the way it already names a memory hold, so the reason stays visible', () => {
    // src/harness/limits.ts slowed() reports `CPU ${cores.toFixed(1)} cores a worker`, shown to the user as
    // `slowed: CPU 4.0 cores a worker` (proved by src/harness/cpu-budget.test.ts's gate.slotFor expectation).
    expect(underTheHood()).toMatch(/slowed: CPU [\d.]+ cores a worker/u);
  });

  it('says an adapter Briefy has not measured yet still meets the existing load cap, instead of leaving that case unsaid', () => {
    // src/core/pressure.ts admission() only skips loadShare for a start whose adapter has a measured `cores`
    // value; an unmeasured adapter keeps meeting loadShare exactly as before (the commit's "existing load cap").
    const block = underTheHood();
    expect(block).toMatch(/measured/iu);
    expect(block).toMatch(/unmeasured|not measured|no measurement|not yet measured/iu);
  });

  it("says a measured adapter's own CPU, not the whole machine's load, now decides whether its workers keep their slots", () => {
    // The whole point of the goal (its brief): a machine-wide load share used to cut every adapter's workers by
    // the same share; now a measured adapter is booked by what it actually spends (core/semaphore.ts cpuFits).
    const block = underTheHood();
    expect(block).toMatch(/adapter/iu);
    expect(block).toMatch(/measured/iu);
    expect(block).toMatch(/CPU|cores/iu);
  });
});
