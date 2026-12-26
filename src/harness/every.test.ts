// Work on a clock (`every.ts`): the words read as a time, the latest time due found on this machine's clock, and a
// line filed once when its time comes — once, however many times the daemon slept through.
import { describe, expect, it, vi } from 'vitest';
import * as configFile from '../core/config.js';
import { paths } from '../core/paths.js';
import { err } from '../core/result.js';
import { writeFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { NO_CLIENT, WITHDRAWN } from './ask.js';
import { dueWithin, lastDue, runSchedules, scheduleCommand, schedulePreview, whenOf } from './every.js';

vi.mock('../core/paths.js', async (real) => (await import('../core/paths-fixture.js')).ownConfig(real));

// A config of this file's own: what it archives is no other test's to meet.
Object.assign(paths, { config: join(paths.home, 'config-every-test.json') });

/** 2026-09-26 (a Saturday) at local hh:mm. */
const at = (hh: number, mm = 0, day = 26): number => new Date(2026, 8, day, hh, mm).getTime();

describe('a time in words', () => {
  it('reads hour, night, week, day and a weekday, with or without a clock', () => {
    expect(whenOf(['hour', 'x'])).toEqual({ when: { kind: 'hour' }, used: 1 });
    expect(whenOf(['night'])).toEqual({ when: { kind: 'day', at: 120 }, used: 1 });
    expect(whenOf(['day', '06:30', 'x'])).toEqual({ when: { kind: 'day', at: 390 }, used: 2 });
    expect(whenOf(['Monday', 'bump'])).toEqual({ when: { kind: 'weekday', day: 1, at: 540 }, used: 1 });
    expect(whenOf(['someday'])).toBeNull();
  });

  it('was last due at the latest such time at or before now', () => {
    expect(lastDue({ kind: 'hour' }, at(5, 40))).toBe(at(5));
    expect(lastDue({ kind: 'day', at: 120 }, at(5, 40))).toBe(at(2));
    expect(lastDue({ kind: 'day', at: 390 }, at(5, 40))).toBe(at(6, 30, 25));
    expect(lastDue({ kind: 'weekday', day: 1, at: 540 }, at(5, 40))).toBe(at(9, 0, 21));
  });

  it('is due within a wait when its next time falls in it, or its last one has not run yet', () => {
    const night = { folder: '/r', when: 'night', line: 'x', last: at(2) };
    const fifteen = 15 * 60_000;
    // A schedule set for tonight is not work now: the daemon may idle out, and it runs once at the next start.
    expect(dueWithin([night], fifteen, at(12))).toBe(0);
    expect(dueWithin([night], fifteen, at(1, 50, 27))).toBe(1);
    expect(dueWithin([{ ...night, last: at(2, 0, 25) }], fifteen, at(12))).toBe(1);
    expect(dueWithin([night, { ...night, when: 'someday' }], fifteen, at(1, 50, 27))).toBe(1);
  });
});

it('previews the daemon time zone and next run without creating a schedule', () => {
  const result = schedulePreview('day 06:30', at(7));
  expect(result.valid).toBe(true);
  expect(result.text).toContain(Intl.DateTimeFormat().resolvedOptions().timeZone);
  expect(result.text).toContain(new Date(at(6, 30, 27)).toLocaleString());
  expect(schedulePreview('day 06:30 extra brief', at(7)).valid).toBe(false);
  expect(schedulePreview('', at(7)).valid).toBe(false);
});

const yes = (): Promise<string> => Promise.resolve('schedule');

describe('a line on a clock', () => {
  // It runs with nobody there and spends each time: `/every day the build breaks` set one with no question asked.
  it('is set only by a yes on one card that says the line, the time and that each run spends', async () => {
    const folder = `/every-card-${String(Date.now())}`;
    const cards: (readonly [string, readonly string[]])[] = [];
    for (const answer of ['cancel', NO_CLIENT, WITHDRAWN, '']) {
      const ask = (text: string, options: readonly string[]): Promise<string> => { cards.push([text, options]); return Promise.resolve(answer); };
      expect(await scheduleCommand(folder, ['day', '06:30', 'the', 'build', 'breaks'], { ask, now: at(7) })).toBe('nothing was scheduled');
    }
    expect(cards[0]).toEqual([`Run “the build breaks” every day 06:30, as if you typed it each time, first at ${new Date(at(6, 30, 27)).toLocaleString()}? Each run spends usage, until /every off.`, ['schedule', 'cancel']]);
    expect(await scheduleCommand(folder, [], { ask: yes })).toContain('nothing here runs on a clock');
    // Listing, taking off and a line it cannot read set nothing, and ask nothing.
    const never = (): Promise<string> => Promise.reject(new Error('no card is due'));
    expect(await scheduleCommand(folder, ['off', '1'], { ask: never })).toContain('there is no 1');
    expect(await scheduleCommand(folder, ['sometimes', 'x'], { ask: never })).toContain('usage: /every');
  });

  it('is set, listed and taken off by folder; a new one waits for its next time', async () => {
    const folder = `/every-${String(Date.now())}`;
    expect(await scheduleCommand(folder, ['night', 'keep', 'dependencies', 'fresh'], { ask: yes, now: at(5) })).toContain('every night: “keep dependencies fresh”');
    expect(await scheduleCommand(folder, [], { ask: yes })).toBe('1. every night: keep dependencies fresh');
    expect(await scheduleCommand(`${folder}-other`, [], { ask: yes })).toContain('nothing here runs on a clock');
    expect(await scheduleCommand(folder, ['off', '1'], { ask: yes })).toBe('off: every night: keep dependencies fresh');
    expect(await scheduleCommand(folder, ['sometimes', 'x'], { ask: yes })).toContain('usage: /every');
  });

  it('is filed once when its time comes, however many times it was missed', async () => {
    const folder = `/every-run-${String(Date.now())}`;
    await scheduleCommand(folder, ['hour', 'triage', 'new', 'issues'], { ask: yes, now: at(3, 10) });
    const filed: string[] = [];
    let now = at(3, 30);
    const clock = runSchedules({ folder, file: () => (line) => { filed.push(line); return Promise.resolve('→ filed'); }, now: () => now, everyMs: 3_600_000 });
    await clock.tick();
    expect(filed).toEqual([]);
    now = at(7, 5);
    await clock.tick();
    await clock.tick();
    expect(filed).toEqual(['triage new issues']);
    clock.stop();
  });

  /** A folder with one hourly line of its own, and a clock on it at 07:05, long past the line's time. */
  const overdue = async (name: string, file?: (line: string) => Promise<string>): Promise<{ readonly folder: string; readonly filed: string[]; readonly clock: () => ReturnType<typeof runSchedules> }> => {
    const folder = `/every-${name}-${String(Date.now())}`;
    const filed: string[] = [];
    await scheduleCommand(folder, ['hour', 'the', 'first', 'line'], { ask: yes, now: at(3, 10) });
    const filing = (line: string): Promise<string> => { filed.push(line); return file?.(folder) ?? Promise.resolve('→ filed'); };
    return { folder, filed, clock: () => runSchedules({ folder, file: () => filing, now: () => at(7, 5), everyMs: 3_600_000 }) };
  };
  const ticked = async (...clocks: readonly ReturnType<typeof runSchedules>[]): Promise<void> => {
    await Promise.all(clocks.map((c) => c.tick()));
    for (const c of clocks) c.stop();
  };

  /** One look, and what has been filed by then. */
  const runs = async (o: Awaited<ReturnType<typeof overdue>>, filed: readonly string[]): Promise<void> => {
    await ticked(o.clock());
    expect(o.filed).toEqual(filed);
  };
  /** Held while this folder is out of the sidebar, filed once it is back. */
  const heldUntilBack = async (o: Awaited<ReturnType<typeof overdue>>, out: string, meanwhile: () => Promise<void> = () => Promise.resolve()): Promise<void> => {
    await configFile.writeConfig(paths.config, { archived: [out] });
    await meanwhile();
    await runs(o, []);
    await configFile.writeConfig(paths.config, { archived: [] });
    await runs(o, ['the first line']);
  };

  it('is filed once where two attachments of its folder look at the same moment', async () => {
    const o = await overdue('twice');
    await ticked(o.clock(), o.clock());
    expect(o.filed).toEqual(['the first line']);
  });

  it('is not filed once it was taken off, though the look had read it', async () => {
    const o = await overdue('off', (folder) => scheduleCommand(folder, ['off', '2'], { ask: yes }));
    await scheduleCommand(o.folder, ['hour', 'the', 'second', 'line'], { ask: yes, now: at(3, 10) });
    await runs(o, ['the first line']);
  });

  it('is not filed where its time could not be kept, or it would be filed again every minute', async () => {
    const o = await overdue('unkept');
    const refused = vi.spyOn(configFile, 'writeConfig').mockResolvedValueOnce(err('disk full'));
    await ticked(o.clock());
    expect(refused).toHaveBeenCalledTimes(1);
    expect(o.filed).toEqual([]);
    refused.mockRestore();
    await runs(o, ['the first line']);
  });

  it('waits while its folder is out of the sidebar, and says so', async () => {
    const o = await overdue('left');
    await heldUntilBack(o, o.folder, async () => { expect(await scheduleCommand(o.folder, [], { ask: yes })).toContain('out of the sidebar'); });
  });

  it('set from a subfolder by an earlier build still runs and can be taken off', async () => {
    const o = await overdue('sub');
    const clock = runSchedules({ folder: `${o.folder}-root`, cwd: o.folder, file: () => (line) => { o.filed.push(line); return Promise.resolve('→ filed'); }, now: () => at(7, 5), everyMs: 3_600_000 });
    await ticked(clock);
    expect(o.filed).toEqual(['the first line']);
    expect(await scheduleCommand(`${o.folder}-root`, ['off', '1'], { ask: yes, now: at(8), cwd: o.folder })).toBe('off: every hour: the first line');
  });

  it('kept under a subfolder of a folder out of the sidebar is not filed', async () => {
    const o = await overdue('inside/sub');
    await heldUntilBack(o, dirname(o.folder));
  });

  it('is not filed while the list of folders out of the sidebar cannot be read', async () => {
    const o = await overdue('torn');
    const whole = await configFile.readConfig(paths.config);
    await writeFile(paths.config, JSON.stringify({ ...whole, archived: 5 }));
    await runs(o, []);
    await writeFile(paths.config, JSON.stringify(whole));
    await runs(o, ['the first line']);
  });
});
