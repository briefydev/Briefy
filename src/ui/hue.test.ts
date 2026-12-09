// T18 row 8: a worker's hue is a function of its id, and a crew never has two neighbours in one.
import { describe, expect, it } from 'vitest';
import { HUES, huesOf } from './hue.js';
import type { Ink } from './paint/model.js';

/** One worker's hue on its own: the crew's walk over a crew of one. */
const hueOf = (id: string): Ink => huesOf([id])[id] ?? 'hue0';

describe('a hue per worker', () => {
  it('is the same for the same id, on every call', () => {
    expect(hueOf('w-58')).toBe(hueOf('w-58'));
    expect(HUES).toContain(hueOf('w-58'));
    expect(new Set(Array.from({ length: 60 }, (_, i) => hueOf(`w-${String(i)}`))).size).toBe(HUES.length);
  });

  it('never gives two adjacent workers the same hue, and steps only the one that would repeat', () => {
    const ids = Array.from({ length: 40 }, (_, i) => `w-${String(i)}`);
    const hues = huesOf(ids);
    for (let i = 1; i < ids.length; i += 1) expect(hues[ids[i] ?? '']).not.toBe(hues[ids[i - 1] ?? '']);
    // A worker that did not collide keeps its own hue.
    const [first] = ids;
    expect(hues[first ?? '']).toBe(hueOf(first ?? ''));
    // Two ids with one hash bucket, side by side: the second steps to the next hue round.
    const same = ids.filter((id) => hueOf(id) === hueOf('w-0')).slice(0, 2);
    expect(same).toHaveLength(2);
    const pair = huesOf(same);
    expect(pair[same[0] ?? '']).toBe(hueOf('w-0'));
    expect(pair[same[1] ?? '']).toBe(HUES[(HUES.indexOf(hueOf('w-0')) + 1) % HUES.length]);
  });
});
