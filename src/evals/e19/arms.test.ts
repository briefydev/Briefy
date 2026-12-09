// E19's arms reach the worker as the brief's own segments (T28): every source seeded lands under its heading, and
// the arm that withholds one lands without it and nothing else — proven on a scripted worker before a real one is
// paid to find out.
import { describe, expect, it } from 'vitest';
import { bootScripted, runOne, toolEvent } from '../kit.js';
import { stoppableWorker } from '../scripted.js';
import { fixture, FULL, LINE, leftOut, seed, SEGMENTS, segmentsOf, type Segment } from './arms.js';

const HEADING: Readonly<Record<Segment, string>> = { card: '## project card', recall: '## task rules', siblings: '## siblings', handoff: '## handoff' };
const ARMS = [FULL, ...SEGMENTS.map((s) => `e19-no-${s}`)];

/** The brief the worker was handed under one arm, word for word, and how many turns it was sent. The worker holds
 *  its first turn until the task is killed, so the brief is the first input and no verifier, send-back or second
 *  leg runs behind it: one worker turn per arm, not a whole task. */
const briefUnder = async (armId: string): Promise<{ readonly brief: string; readonly turns: number }> => {
  let heard: (input: string) => void = () => undefined;
  const first = new Promise<string>((resolve) => {
    heard = resolve;
  });
  let turns = 0;
  const reader = stoppableWorker(async function* send(stopped, _o, input) {
    turns += 1;
    heard(input);
    yield toolEvent('Read', { file_path: 'AGENTS.md' });
    await stopped;
  });
  const cwd = await fixture();
  const b = await bootScripted(reader, cwd);
  const options = await seed(b, cwd, armId);
  const running = runOne(b, armId, LINE, options);
  const brief = await first;
  expect(b.tasks.kill(armId).ok).toBe(true);
  await running;
  await b.stop();
  return { brief, turns };
};

describe('E19 arms', () => {
  it('names the segment each arm leaves out', () => {
    expect(segmentsOf(FULL)).toEqual(SEGMENTS);
    expect(segmentsOf('e19-no-siblings')).toEqual(['card', 'recall', 'handoff']);
    expect(leftOut('e19-no-card')).toBe('card');
    expect(leftOut(FULL)).toBeNull();
  });

  it.each(ARMS)('%s hands the worker exactly the segments it seeds', async (armId) => {
    const { brief, turns } = await briefUnder(armId);
    expect(turns).toBe(1);
    const has = new Set(segmentsOf(armId));
    for (const s of SEGMENTS) expect(brief.includes(HEADING[s]), `${armId}: ${HEADING[s]}`).toBe(has.has(s));
    expect(brief).toContain(LINE.split(';')[0] ?? LINE);
  });
});
