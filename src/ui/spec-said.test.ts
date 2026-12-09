// A worker's spec lines in plain words (`spec-said.ts`): seen live on 2026-11-27 as the first words on a worker's pane.
import { describe, expect, it } from 'vitest';
import { WHEN_DONE } from '../harness/spec.js';
import { specSaid } from './spec-said.js';

describe('a worker’s spec lines, as a person reads them', () => {
  it('says an accept line as the start card does, and leaves every other line as it is', () => {
    const said = specSaid("Accept: WHEN scripts/soak.sh runs, THE SYSTEM SHALL print 'step N of 12'.\nOmission: WHEN percent is over 100, THE SYSTEM SHALL throw.\nInterface: add applyDiscount in discount.js.\nFirst, I'll read the files.");
    expect(said.split('\n')).toEqual(["Accept: when scripts/soak.sh runs: print 'step N of 12'.", 'Omission: when percent is over 100: throw.', 'Interface: add applyDiscount in discount.js.', "First, I'll read the files."]);
  });

  it('says an owner’s done-when line as its words alone', () => {
    expect(specSaid(`Accept: WHEN ${WHEN_DONE}, THE SYSTEM SHALL keep the old routes.`)).toBe('Accept: keep the old routes.');
  });

  // While it is written the line only grows: no keyword shows and then goes.
  it('shows none of the keyword that is still being written', () => {
    const whole = 'Accept: WHEN a retry is made, THE SYSTEM SHALL wait';
    const shown = Array.from({ length: whole.length + 1 }, (_, n) => specSaid(whole.slice(0, n)));
    expect(shown.filter((text) => /THE|SYS|SHA|WHEN/u.test(text))).toEqual([]);
    expect(shown.at(-1)).toBe('Accept: when a retry is made: wait');
    expect(specSaid('Accept: WHEN a, b')).toBe('Accept: when a, b');
    expect(specSaid('Spec: Accept: WHEN formatCents(1234) is called, THE')).toBe('Spec: Accept: when formatCents(1234) is called');
  });

  it('touches no words that only hold the word', () => {
    expect(specSaid('WHEN in doubt, THE SYSTEM SHALL ask.')).toBe('WHEN in doubt, THE SYSTEM SHALL ask.');
    expect(specSaid('I read the files.')).toBe('I read the files.');
  });
});
