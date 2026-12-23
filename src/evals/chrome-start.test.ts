import { describe, expect, it } from 'vitest';
import { NO_ANSWER } from '../browser/cdp.js';
import { err, ok, type Result } from '../core/result.js';
import { chromeStarted } from './chrome-start.js';

/** A browser whose starts end as listed, and how many were made. */
const starts = (...ends: readonly Result<string, string>[]): { readonly start: () => Promise<Result<string, string>>; readonly made: () => number } => {
  let made = 0;
  return { start: () => Promise.resolve(ends[made++] ?? err('started too often')), made: () => made };
};

describe('chromeStarted', () => {
  it('starts a browser that did not answer in time once more, and says so', async () => {
    const said: string[] = [];
    const s = starts(err(`/usr/bin/chrome: ${NO_ANSWER}`), ok('up'));
    expect(await chromeStarted(s.start, (l) => said.push(l))).toEqual(ok('up'));
    expect(said).toEqual([`  browser: start retried, 1 of 1 · /usr/bin/chrome: ${NO_ANSWER}`]);
  });

  it('fails where the second start does not answer either', async () => {
    const s = starts(err(NO_ANSWER), err(NO_ANSWER), ok('up'));
    expect(await chromeStarted(s.start, () => undefined)).toEqual(err(NO_ANSWER));
    expect(s.made()).toBe(2);
  });

  it('never starts again after any other failure, nor after a start that worked', async () => {
    for (const end of [err('/usr/bin/chrome: the pipe closed'), ok('up')]) {
      const said: string[] = [];
      const s = starts(end);
      expect(await chromeStarted(s.start, (l) => said.push(l))).toEqual(end);
      expect([s.made(), said]).toEqual([1, []]);
    }
  });
});
