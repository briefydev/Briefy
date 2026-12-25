// What the daemon tells the holder of a session with no sandbox about the secrets it knows, and when the holder keeps it.
import { afterEach, describe, expect, it } from 'vitest';
import { digestedIn, digestsOf, dropDigests } from '../core/known-digests.js';
import { ok } from '../core/result.js';
import { useKeptOut } from '../core/secrets.js';
import { KNOWN, knownHeld, tellKnown } from './keeper-known.js';

const VALUE = 'a-value-of-the-persons', SAID = 'the value of THEIR_WORD';
const theirs = (value = VALUE): void => { useKeptOut([{ said: SAID, value, variable: 'THEIR_WORD' }]); };
/** A holder that keeps what it is told. */
const holder = () => {
  const told: unknown[] = [], at = { live: true };
  return { told, at, peer: { live: () => at.live, call: (method: string, value?: unknown) => { told.push([method, value]); return Promise.resolve(ok(null)); } } };
};
const list = (): unknown => digestsOf([{ said: SAID, value: VALUE }], [], 'its key');
afterEach(() => { useKeptOut([]); dropDigests(); });

describe('the daemon', () => {
  it('tells the holder of a session with no sandbox at its start and at each change, never a value, until it ends', () => {
    const one = holder(), session = { runs: true };
    theirs();
    tellKnown(one.peer, () => session.runs);
    const names: unknown = expect.arrayContaining(['THEIR_WORD']);
    expect(one.told).toEqual([[KNOWN, expect.objectContaining({ names })]]);
    theirs('another-value-of-theirs');
    session.runs = false;
    theirs('one-after-its-session');
    expect(one.told).toHaveLength(2);
    expect(JSON.stringify(one.told)).not.toMatch(/a-value-of-the-persons|another-value-of-theirs/u);
  });

  it('gives each holder a key of its own', () => {
    const two = [holder(), holder()];
    theirs();
    for (const { peer, at } of two) { tellKnown(peer, () => true); at.live = false; }
    const [one, other] = two.map(({ told }) => JSON.stringify(told));
    expect(one).not.toBe(other);
  });
});

describe('the holder', () => {
  it('takes a list only while a session with no sandbox is held or a program it left can push, and drops it after', () => {
    const at = { wanted: false }, known = knownHeld(() => at.wanted);
    expect([known.take(list()).ok, digestedIn(VALUE)]).toEqual([false, undefined]);
    at.wanted = true;
    expect([known.take(list()).ok, digestedIn(VALUE)]).toEqual([true, SAID]);
    known.look();
    expect(digestedIn(VALUE)).toBe(SAID);
    at.wanted = false;
    known.look();
    expect(digestedIn(VALUE)).toBeUndefined();
  });

  it('answers a list it cannot read with one fixed sentence that repeats nothing of it', () => {
    const known = knownHeld(() => true);
    known.take(list());
    expect([known.take({ key: 'its-key', names: ['A_NAME'] }), digestedIn(VALUE)]).toEqual([{ ok: false, error: 'this is no list of known secrets' }, SAID]);
  });
});
