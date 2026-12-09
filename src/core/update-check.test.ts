import { describe, expect, it } from 'vitest';
import { DEFAULT_CONFIG } from './config.js';
import { CHECK_EVERY_MS, dueForCheck, greeting, LADDER_MS, newer, noticed, updateLine, upgradedLine } from './update-check.js';

const s0 = DEFAULT_CONFIG.update;
const DAY = 86_400_000;
/** How this copy upgrades (`harness/install.ts upgradeWith`), as the caller says it. */
const HOW = 'the way it was installed';

describe('a newer Briefy, said once (T30)', () => {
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

  // The ladder as a table over timestamps: shown at t, silent until t + 1 d; shown, silent 2 d; then a week each.
  it('says the line once, then snoozes it a day, two, a week — and a newer release starts over', () => {
    const t = 1_000_000;
    let s = noticed(s0, '0.2.0', t);
    expect(s).toMatchObject({ latest: '0.2.0', checkedAt: t, snoozes: 0 });
    const rows: [number, string][] = [];
    for (const at of [t, t + 1, t + DAY, t + DAY + 1, t + 3 * DAY, t + 3 * DAY + 1, t + 10 * DAY, t + 17 * DAY]) {
      const r = updateLine(s, '0.1.0', at, HOW);
      rows.push([at - t, r.line]);
      s = r.next;
    }
    expect(rows).toEqual([
      [0, 'briefy 0.2.0 is out · the way it was installed'],
      [1, ''],
      [DAY, 'briefy 0.2.0 is out · the way it was installed'],
      [DAY + 1, ''],
      [3 * DAY, 'briefy 0.2.0 is out · the way it was installed'],
      [3 * DAY + 1, ''],
      [10 * DAY, 'briefy 0.2.0 is out · the way it was installed'],
      [17 * DAY, 'briefy 0.2.0 is out · the way it was installed'],
    ]);
    expect(LADDER_MS).toEqual([DAY, 2 * DAY, 7 * DAY]);
    // Snoozed for a week, 0.3.0 lands: said the next morning.
    const fresh = noticed(s, '0.3.0', t + 18 * DAY);
    expect(fresh).toMatchObject({ latest: '0.3.0', snoozes: 0, snoozedUntil: 0 });
    expect(updateLine(fresh, '0.1.0', t + 18 * DAY, HOW).line).toBe('briefy 0.3.0 is out · the way it was installed');
    // The same release seen again changes nothing but the clock.
    expect(noticed(s, '0.2.0', t + 19 * DAY)).toEqual({ ...s, checkedAt: t + 19 * DAY });
  });

  it('says nothing when this copy is the latest, when nothing is known, or when the check is off', () => {
    expect(updateLine(noticed(s0, '0.1.0', 5), '0.1.0', 5, HOW).line).toBe('');
    expect(updateLine(s0, '0.1.0', 5, HOW).line).toBe('');
    expect(updateLine({ ...noticed(s0, '0.2.0', 5), check: false }, '0.1.0', 5, HOW).line).toBe('');
  });

  it('says "updated to" once after an upgrade, never on the first run', () => {
    const first = upgradedLine(s0, '0.1.0');
    expect(first).toEqual({ line: '', next: { ...s0, ran: '0.1.0' } });
    const same = upgradedLine(first.next, '0.1.0');
    expect(same.line).toBe('');
    const up = upgradedLine(first.next, '0.2.0');
    expect(up).toEqual({ line: 'updated to 0.2.0', next: { ...s0, ran: '0.2.0' } });
    expect(upgradedLine(up.next, '0.2.0').line).toBe('');
  });

  it('greets with the upgrade and the newer release together, and moves both states on', () => {
    const s = { ...noticed(s0, '0.3.0', 0), ran: '0.1.0' };
    const g = greeting(s, '0.2.0', 0, HOW);
    expect(g.line).toBe('updated to 0.2.0 · briefy 0.3.0 is out · the way it was installed');
    expect(g.next).toMatchObject({ ran: '0.2.0', snoozes: 1, snoozedUntil: DAY });
    expect(greeting(g.next, '0.2.0', 1, HOW).line).toBe('');
  });
});
