// A line for the answer in flight (task row 81): handed to the turn where the front's path can take it, left queued
// where it cannot. Where it stands in the conversation is the path's own stream's to say (`turn.steered`).
import { describe, expect, it } from 'vitest';
import type { Provider } from '../providers/types.js';
import { steered, steerHandler, steering } from './front-steer.js';

const path = (takes: boolean | null): Provider => ({
  id: 'codex-thread',
  toolMode: 'managed',
  keepsHistory: true,
  stream: async function* () {
    await Promise.resolve();
    yield* [];
  },
  ...(takes === null ? {} : { steer: () => Promise.resolve(takes) }),
  close: () => Promise.resolve(),
});

describe('a line for the answer in flight', () => {
  it('goes to the turn where one is answering and its path takes lines', async () => {
    expect(await steered({ provider: path(true), live: true }, 'only the failing ones')).toBe(true);
  });

  it('stays queued where nothing answers, where the path cannot steer, or where the turn refused it', async () => {
    expect(await steered({ provider: path(true), live: false }, 'x')).toBe(false);
    expect(await steered({ provider: path(null), live: true }, 'x')).toBe(false);
    expect(await steered({ provider: path(false), live: true }, 'x')).toBe(false);
  });

  it('waits in the inbox of a turn whose tools Briefy runs, for its next round, and only while one is running', async () => {
    const inbox: string[] = [], provider: Provider = { ...path(null), toolMode: 'dispatch' };
    expect([await steered({ provider, live: true, inbox }, 'also the docs'), await steered({ provider, live: false, inbox }, 'late'), inbox]).toEqual([true, false, ['also the docs']]);
  });

  it('is taken back while the answer has not read it, and is not once it has', async () => {
    const inbox: string[] = [], heard: string[] = [], provider: Provider = { ...path(null), toolMode: 'dispatch' };
    const { steer, unsteer } = steering({ into: () => ({ provider, live: true, inbox }), fits: () => Promise.resolve(true), kept: (l) => { heard.push(`+${l}`); }, gone: (l) => { heard.push(`-${l}`); } });
    // Sent and taken back at once: the taking back waits for the line to land.
    const [took, back] = await Promise.all([steer('also the docs'), unsteer('also the docs')]);
    expect([took, back, inbox, heard]).toEqual([true, true, [], ['+also the docs', '-also the docs']]);
    await steer('and the tests');
    inbox.splice(0);
    expect(await unsteer('and the tests')).toBe(false);
    // A path that holds the line itself gives it back, where the model has not read it.
    const own = steering({ into: () => ({ provider: { ...path(true), unsteer: (l) => Promise.resolve(l === 'waits') }, live: true }), fits: () => Promise.resolve(true), kept: () => undefined, gone: (l) => { heard.push(`own-${l}`); } });
    expect([await own.unsteer('waits'), await own.unsteer('read'), heard.at(-1)]).toEqual([true, false, 'own-waits']);
  });

  it('answers `turn.steer` with whether the line was taken', async () => {
    const handler = steerHandler((input) => Promise.resolve(input === 'yes'));
    expect(await handler({ input: 'yes' })).toEqual({ ok: true, value: true });
    expect(await handler({ input: 'no' })).toEqual({ ok: true, value: false });
    expect(await handler({})).toMatchObject({ ok: false });
  });
});
