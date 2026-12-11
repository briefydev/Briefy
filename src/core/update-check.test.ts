import { describe, expect, it } from 'vitest';
import { DEFAULT_CONFIG } from './config.js';
import { CHECK_EVERY_MS, dueForCheck, newer, notesOf, noticed, outOf, pillWords, updateShown } from './update-check.js';

const s0 = DEFAULT_CONFIG.update;
/** How this copy upgrades (`harness/install.ts upgradeWith`), as the caller says it. */
const HOW = 'the way it was installed';

describe('a newer Briefy (T30)', () => {
  it('reads versions as numbers by dot, a tag without its v', () => {
    expect(newer('0.2.0', '0.1.9')).toBe(true);
    expect(newer('0.10.0', '0.9.0')).toBe(true);
    expect(newer('1.0.0', '1.0.0')).toBe(false);
    expect(newer('v0.1.1', '0.1.0')).toBe(true);
  });

  it('asks once a day, and not at all when the check is off', () => {
    expect(dueForCheck(s0, 1000)).toBe(true);
    expect(dueForCheck({ ...s0, checkedAt: 1000 }, 1000 + CHECK_EVERY_MS - 1)).toBe(false);
    expect(dueForCheck({ ...s0, checkedAt: 1000 }, 1000 + CHECK_EVERY_MS)).toBe(true);
    expect(dueForCheck({ ...s0, check: false }, 1000)).toBe(false);
  });

  it('keeps the newest release seen, and an older or empty answer moves only the clock', () => {
    const s = noticed(s0, '0.2.0', 5);
    expect(s).toMatchObject({ latest: '0.2.0', checkedAt: 5 });
    expect(noticed(s, '0.1.0', 9)).toEqual({ ...s, checkedAt: 9 });
    expect(noticed(s, '', 9)).toEqual({ ...s, checkedAt: 9 });
  });

  it('shows a release out only where it is newer than this copy and the check is on', () => {
    const s = noticed(s0, '0.2.0', 5);
    expect(outOf(s, '0.1.0', HOW)).toEqual({ kind: 'out', version: '0.2.0', how: HOW });
    expect([outOf(s, '0.2.0', HOW), outOf(s, null, HOW), outOf(s0, '0.1.0', HOW), outOf({ ...s, check: false }, '0.1.0', HOW)]).toEqual([null, null, null, null]);
  });

  it('words every state of the pill short, and links its notes by tag', () => {
    const said = (['out', 'getting', 'restart', 'updated', 'failed'] as const).map((kind) => pillWords(updateShown.parse({ kind, version: '0.2.0' })));
    expect(said).toEqual(['0.2.0 available', 'updating to 0.2.0', '0.2.0 ready', 'updated to 0.2.0', 'update failed']);
    expect(notesOf('0.2.0')).toBe('https://github.com/briefydev/Briefy/releases/tag/v0.2.0');
  });
});
