// The four Flights cases share one real worker session and one flow cache.
import type { Goals } from '../../browser/goals.js';
import { ok } from '../../core/result.js';
import { localDate } from '../../core/time.js';
import type { Outcome } from '../../drive/drive.js';
import type { DriveOnce, DriveRoute, WorkerDrive } from '../../drive/worker.js';
import { asOutcome } from '../kit.js';

const FORTNIGHT_MS = 1_209_600_000;
// All four requests share one future date, including when the run crosses midnight.
const DEPARTURE = localDate(Date.now() + FORTNIGHT_MS);
const search = (route: string): string => `search one-way flights from ${route} on ${DEPARTURE} for one adult in economy and show the results`;
const FIRST = search('Zürich to London');
const ROUTINE = search('Paris to Rome');
const PROVEN = search('Berlin to Madrid');
const START = 'https://www.google.com/travel/flights';
export const FLIGHT_REQUEST = [FIRST, FIRST, ROUTINE, PROVEN].join('; ');

export type Run = { readonly outcome: Outcome; readonly turns: number; readonly requestMs: number };
type Runs = { readonly first: Run; readonly kept: Run; readonly routine: Run; readonly proven: Run };
type Measurement = { readonly runs: Runs; readonly plans: readonly string[]; readonly totalMs: number };

/** The outer clock includes acquiring and releasing the CLI lease; each request includes open and first read. */
export const flightRuns = async (route: DriveRoute, makeGoals: (worker: WorkerDrive, once: DriveOnce) => Goals, trace?: (line: string) => void): Promise<Measurement> => {
  const started = performance.now();
  const plans: string[] = [];
  const result = await route(async (worker) => {
    const once: DriveOnce = async (prompt, tokens, ms, kind) => {
      const answer = await worker.once(prompt, tokens, ms, kind);
      if (!prompt.startsWith('Before a step')) plans.push(answer.ok ? answer.value : `(no answer: ${answer.error})`);
      return answer;
    };
    const goals = makeGoals(worker, once);
    const one = async (label: string, goal: string): Promise<Run> => {
      trace?.(`${label} started: ${goal}`);
      const before = plans.length;
      const began = performance.now();
      const outcome = asOutcome(await goals.do(goal, START));
      const requestMs = performance.now() - began;
      trace?.(`${label} finished: ${outcome.line}`);
      return { outcome, turns: plans.length - before, requestMs };
    };
    const first = await one('e118-first', FIRST);
    const kept = await one('e118-kept', FIRST);
    const routine = await one('e118-routine', ROUTINE);
    const proven = await one('e118-proven', PROVEN);
    return ok({ first, kept, routine, proven });
  });
  if (!result.ok) throw new Error(`E118 worker route failed: ${result.error}`);
  return { runs: result.value, plans, totalMs: performance.now() - started };
};
