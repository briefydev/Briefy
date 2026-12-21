// Task row 76: a fact that says when it stops holding stops then — and a rule's "until friday" is its end, not "on
// fridays". Read against a fixed moment, Tuesday 6 Oct 2026 10:00 where the test runs.
import { describe, expect, it, vi } from 'vitest';
import { freshStore, recording } from '../harness/fixture.js';
import { createCurator } from './curator.js';
import { endSaid } from './ends.js';

const NOW = new Date(2026, 9, 6, 10, 0).getTime();
/** Local midnight that ends the given day of October 2026. */
const endOfOct = (day: number): number => new Date(2026, 9, day + 1).getTime();
const DAY = 86_400_000;

describe('the end a line names', () => {
  it.each([
    ['staging is frozen until friday', endOfOct(9), 'until friday', 'staging is frozen'],
    ['skip the e2e suite this week', endOfOct(11), 'this week', 'skip the e2e suite'],
    ['the api is down until tomorrow.', endOfOct(7), 'until tomorrow', 'the api is down.'],
    ['no deploys until the end of the week', endOfOct(11), 'until the end of the week', 'no deploys'],
    ['use the mock bank till end of day', endOfOct(6), 'till end of day', 'use the mock bank'],
    ['payments are paused through the weekend', endOfOct(11), 'through the weekend', 'payments are paused'],
    ['the freeze holds until Oct 12', endOfOct(12), 'until Oct 12', 'the freeze holds'],
    ['the freeze holds until 14th october', endOfOct(14), 'until 14th october', 'the freeze holds'],
    ['the freeze holds until 2026-10-20', endOfOct(20), 'until 2026-10-20', 'the freeze holds'],
    ['the freeze holds for the rest of this month', new Date(2026, 10, 1).getTime(), 'for the rest of this month', 'the freeze holds'],
    ['the beta flag is on for today', endOfOct(6), 'for today', 'the beta flag is on'],
    ['read-only db until next week', endOfOct(11), 'until next week', 'read-only db'],
  ])('%s', (text, at, words, rest) => {
    expect(endSaid(text, NOW)).toEqual({ at, words, rest });
  });

  it('reads a forward span from the moment it was said', () => {
    expect(endSaid('cache is off for the next 3 days', NOW)?.at).toBe(NOW + 3 * DAY);
    expect(endSaid('cache is off for the next two weeks', NOW)?.at).toBe(NOW + 14 * DAY);
  });

  it('takes a weekday named on that day as the next one, and a date gone by as next year’s', () => {
    expect(endSaid('frozen until tuesday', NOW)?.at).toBe(endOfOct(13));
    expect(endSaid('frozen until jan 5', NOW)?.at).toBe(new Date(2027, 0, 6).getTime());
  });

  it.each([
    'wait until the server is ready before the e2e run',
    'the token is valid for 7 days',
    'keep this for now',
    'frozen until further notice',
    'this week’s report lists the sales',
    'the report covers this week\'s sales',
    'no deploys on fridays',
    'frozen until feb 30',
    'frozen until 2020-01-01',
  ])('names no end: %s', (text) => {
    expect(endSaid(text, NOW)).toBeNull();
  });
});

/** A fresh store and its curator, with the clock held at `NOW` while `f` runs. */
const atNow = <T>(f: (o: { readonly store: ReturnType<typeof freshStore>; readonly curator: ReturnType<typeof createCurator> }) => T): T => {
  vi.useFakeTimers({ now: NOW, toFake: ['Date'] });
  try {
    const store = freshStore();
    return f({ store, curator: createCurator(store, recording().bus, '/r') });
  } finally {
    vi.useRealTimers();
  }
};

describe('the curator keeps the end it reads', () => {
  const kept = (text: string, kind: 'project' | 'feedback' | 'rule', provenance: 'user' | 'worker' = 'user') =>
    atNow(({ store, curator }) => {
      const r = curator.propose({ text, kind, source: 'you', provenance });
      if (!r.ok) throw new Error(r.error);
      const row = store.memoryById(r.value.id);
      return { ack: r.value.ack, row: row.ok ? row.value : null };
    });

  it('ends a person’s fact on the day it names, and says the day', () => {
    const { ack, row } = kept('staging is frozen until friday', 'project');
    expect(row?.expiresAt).toBe(endOfOct(9));
    expect(ack).toBe('kept m1 · until 9 Oct');
    expect(kept('skip the e2e suite this week', 'feedback').row?.expiresAt).toBe(endOfOct(11));
  });

  it('keeps a person’s fact with no end for good, and says nothing more', () => {
    const { ack, row } = kept('the api speaks json', 'project');
    expect(row?.expiresAt).toBeNull();
    expect(ack).toBe('kept m1');
  });

  it('ends a worker’s fact at the sooner of its fourteen days and its own end', () => {
    expect(kept('the sandbox is down until friday', 'project', 'worker').row?.expiresAt).toBe(endOfOct(9));
    expect(kept('the sandbox is down for the next 30 days', 'project', 'worker').row?.expiresAt).toBe(NOW + 14 * DAY);
  });

  it('keeps a rule’s end as its end, not as a Friday condition', () => {
    const { ack, row } = kept('never merge to main until friday', 'rule');
    expect(row?.text).toBe('never merge to main');
    expect(row?.why).toBe('never merge to main until friday');
    expect(row?.expiresAt).toBe(endOfOct(9));
    expect(ack).toBe('kept everywhere: m1 never merge to main (refused by the judge; a card on any other merge) · until 9 Oct. Right? — say it again differently to correct it');
  });

  it('said again, it takes the end its words name now, and says the day', () => {
    atNow(({ store, curator }) => {
      const say = (text: string, kind: 'project' | 'rule'): string => {
        const r = curator.propose({ text, kind, source: 'you', provenance: 'user' });
        return r.ok ? r.value.ack : r.error;
      };
      expect(say('staging is frozen until friday', 'project')).toBe('kept m1 · until 9 Oct');
      vi.setSystemTime(new Date(2026, 9, 9, 10, 0));
      expect(say('staging is frozen until friday', 'project')).toBe('kept m1 · until 16 Oct');
      expect(store.memoryById(1).ok && store.memoryById(1)).toMatchObject({ value: { expiresAt: endOfOct(16) } });
      // A rule kept for good, said again with an end: the newest word holds, and it is read back with its day.
      expect(say('never merge to main', 'rule')).not.toContain('until');
      expect(say('never merge to main until monday', 'rule')).toContain('· until 12 Oct. Right?');
      // …and said again with none, it holds for good once more.
      expect(say('never merge to main', 'rule')).not.toContain('until');
      const rules = store.byKind('rule');
      expect(rules.ok && rules.value.map((m) => m.expiresAt)).toEqual([null]);
    });
  });

  it('still reads "on fridays" as the rule’s condition', () => {
    const { row } = kept('never merge to main on fridays', 'rule');
    expect(row?.text).toContain('on fridays');
    expect(row?.expiresAt).toBeNull();
  });
});
