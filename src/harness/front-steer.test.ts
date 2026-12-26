// A line for the answer in flight (task row 81): handed to the turn where the front's path can take it, left queued
// where it cannot. Where it stands in the conversation is the path's own stream's to say (`turn.steered`).
import { describe, expect, it } from 'vitest';
import type { Provider, SaidLine } from '../providers/types.js';
import { err, ok } from '../core/result.js';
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
    const inbox: SaidLine[] = [], provider: Provider = { ...path(null), toolMode: 'dispatch' };
    expect([await steered({ provider, live: true, inbox }, 'also the docs', undefined, 'r1'), await steered({ provider, live: false, inbox }, 'late'), inbox]).toEqual([true, false, [{ text: 'also the docs', ref: 'r1' }]]);
  });

  it('is taken back while the answer has not read it, and is not once it has', async () => {
    const inbox: SaidLine[] = [], heard: string[] = [], provider: Provider = { ...path(null), toolMode: 'dispatch' };
    const { steer, unsteer } = steering({ into: () => ({ provider, live: true, inbox }), fits: () => Promise.resolve(true), kept: (l) => { heard.push(`+${l}`); }, gone: (l) => { heard.push(`-${l}`); } });
    // Sent and taken back at once: the taking back waits for the line to land.
    const [took, back] = await Promise.all([steer('also the docs'), unsteer('also the docs')]);
    expect([took, back, inbox, heard]).toEqual([ok(true), ok(true), [], ['+also the docs', '-also the docs']]);
    await steer('and the tests');
    inbox.splice(0);
    expect(await unsteer('and the tests')).toEqual(ok(false));
    // A path that holds the line itself gives it back, where the model has not read it.
    const own = steering({ into: () => ({ provider: { ...path(true), unsteer: (l) => Promise.resolve(l === 'waits') }, live: true }), fits: () => Promise.resolve(true), kept: () => undefined, gone: (l) => { heard.push(`own-${l}`); } });
    expect([await own.unsteer('waits'), await own.unsteer('read'), heard.at(-1)]).toEqual([ok(true), ok(false), 'own-waits']);
  });

  it('keeps every other sender out of a checked terminal’s own turn, and lets that terminal in', async () => {
    const inbox: SaidLine[] = [], provider: Provider = { ...path(null), toolMode: 'dispatch' };
    let here = true;
    const { steer, unsteer } = steering({ into: () => ({ provider, live: true, here, inbox }), fits: () => Promise.resolve(true), kept: () => undefined, gone: () => undefined });
    for (const who of ['window', 'child', 'program', undefined] as const) {
      expect(await steer('from elsewhere', who)).toEqual(ok(false));
      expect(await unsteer('from elsewhere', who)).toEqual(err('the answer running now belongs to the terminal on this machine: only that terminal can take a line back from it'));
    }
    expect([await steer('mine', 'here'), inbox, await unsteer('mine', 'here'), inbox.length]).toEqual([ok(true), [], ok(true), 0]);
    // Any other turn takes a line from wherever it took one before.
    here = false;
    expect([await steer('from a window', 'window'), inbox]).toEqual([ok(true), [{ text: 'from a window' }]]);
  });

  it('answers `turn.steer` with whether the line was taken', async () => {
    const handler = steerHandler((input) => Promise.resolve(ok(input === 'yes')));
    expect(await handler({ input: 'yes' })).toEqual({ ok: true, value: true });
    expect(await handler({ input: 'no' })).toEqual({ ok: true, value: false });
    expect(await handler({})).toMatchObject({ ok: false });
  });

  it('hands the path the id its sender gave the line', async () => {
    const heard: unknown[] = [], provider: Provider = { ...path(true), steer: (...line) => { heard.push(line); return Promise.resolve(true); } };
    const { steer } = steering({ into: () => ({ provider, live: true }), fits: () => Promise.resolve(true), kept: () => undefined, gone: () => undefined });
    await steerHandler(steer)({ input: 'also the docs', ref: 'r1' });
    expect(heard).toEqual([['also the docs', 'r1']]);
  });
});
