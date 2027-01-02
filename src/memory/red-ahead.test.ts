// A red merge is repeated only while both commits it was found at still stand; a newer one at other tips, or one that
// kept no tips, says nothing of the commits there are now.
import { describe, expect, it } from 'vitest';
import { asStamped } from '../core/events.js';
import { redAgain } from '../core/words.js';
import { redAhead } from './red-ahead.js';

const red = (seq: number, o: { readonly taskId?: string; readonly tip?: string; readonly from?: string; readonly checks?: readonly string[] } = {}) =>
  asStamped({ type: 'merge.red', taskId: o.taskId ?? '1', into: 'main', checks: [...(o.checks ?? ['test'])], ...(o.tip === undefined ? {} : { tip: o.tip }), ...(o.from === undefined ? {} : { from: o.from }) }, { seq });
const AT = { tip: 'a1', from: 'b1' };

describe('a red merge ahead of /merge', () => {
  it('is said with its checks while both tips stand', () => {
    expect(redAhead([red(1, { ...AT, checks: ['test', 'lint'] })], '1', AT)).toBe(redAgain('1', ['test', 'lint']));
  });

  it('says nothing once either tip moved, for a red kept without tips, or for another task', () => {
    expect([
      redAhead([red(1, AT)], '1', { ...AT, tip: 'a2' }),
      redAhead([red(1, AT)], '1', { ...AT, from: 'b2' }),
      redAhead([red(1)], '1', AT),
      redAhead([red(1, { ...AT, taskId: '2' })], '1', AT),
      redAhead([red(1, AT)], '1', { tip: '', from: '' }),
    ]).toEqual(['', '', '', '', '']);
  });

  it('reads only the newest: a later red at other tips says nothing of the earlier one', () => {
    expect(redAhead([red(1, AT), red(2, { tip: 'a2', from: 'b1' })], '1', AT)).toBe('');
  });
});
