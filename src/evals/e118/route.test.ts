import { describe, expect, it, vi } from 'vitest';
import { err, ok } from '../../core/result.js';
import { NO_CLOCK } from '../../drive/clock.js';
import type { Outcome } from '../../drive/drive.js';
import { workerDrive, type DriveRoute } from '../../drive/worker.js';
import { FLIGHT_REQUEST, flightRuns } from './route.js';

const DONE: Outcome = { ...NO_CLOCK, done: true, line: 'done', why: '', findings: [], thoughtMs: 0, cost: { usd: 0, turns: 0 } };

describe('Flights on the calling worker route', () => {
  it('keeps four goals on one lease and counts only planner answers', async () => {
    let tick = 0;
    const time = vi.spyOn(performance, 'now').mockImplementation(() => tick);
    const worker = { ...workerDrive(), once: vi.fn(() => Promise.resolve(ok('plan'))) };
    const leased = vi.fn();
    const route: DriveRoute = async (work) => {
      leased(); tick += 20;
      const result = await work(worker);
      tick += 30;
      return result;
    };
    const goals: string[] = [];
    const trace: string[] = [];
    try {
      const measured = await flightRuns(route, (given, once) => {
        expect(given).toBe(worker);
        return {
          read: () => Promise.resolve(err('unused')),
          check: () => Promise.resolve(err('unused')),
          do: async (goal, url) => {
            goals.push(goal);
            expect(url).toBe('https://www.google.com/travel/flights');
            tick += 100;
            if (goals.length === 1) {
              await once('Plan this flight search', 100);
              await once('Before a step: check target', 100);
              await given.once('Validate the result', 100);
            }
            return ok(DONE);
          },
        };
      }, (line) => { trace.push(line); });
      expect(leased).toHaveBeenCalledTimes(1);
      expect(worker.once).toHaveBeenCalledTimes(3);
      expect(goals).toHaveLength(4);
      expect(goals[1]).toBe(goals[0]);
      expect(goals[2]).toContain('Paris to Rome');
      expect(goals[3]).toContain('Berlin to Madrid');
      const departures = goals.map((goal) => / on (\d{4}-\d{2}-\d{2}) for one adult in economy /u.exec(goal)?.[1]);
      expect(departures.every((date) => date !== undefined)).toBe(true);
      expect(new Set(departures).size).toBe(1);
      // A complete future-date request cannot stop merely because the fixture cannot answer questions.
      expect(Date.parse(departures[0] ?? '')).toBeGreaterThan(Date.now() + 7 * 24 * 60 * 60 * 1000);
      expect(FLIGHT_REQUEST).toBe(goals.join('; '));
      expect(trace.map((line) => line.split(':')[0])).toEqual([
        'e118-first started', 'e118-first finished', 'e118-kept started', 'e118-kept finished',
        'e118-routine started', 'e118-routine finished', 'e118-proven started', 'e118-proven finished',
      ]);
      expect(Object.values(measured.runs).map((r) => [r.outcome, r.turns, r.requestMs])).toEqual([
        [DONE, 1, 100], [DONE, 0, 100], [DONE, 0, 100], [DONE, 0, 100],
      ]);
      expect(measured.plans).toEqual(['plan']);
      expect(measured.totalMs).toBe(450);
    } finally { time.mockRestore(); }
  });

  it('reports an unavailable CLI route without starting browser work', async () => {
    const make = vi.fn();
    await expect(flightRuns(() => Promise.resolve(err('selected CLI is unavailable')), make)).rejects.toThrow('E118 worker route failed: selected CLI is unavailable');
    expect(make).not.toHaveBeenCalled();
  });
});
