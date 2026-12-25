// What the holder of a session with no sandbox recognises of the secrets Briefy knows.
import { afterEach, describe, expect, it } from 'vitest';
import { digestedIn, digestedNames, digestsOf, digestsRead, dropDigests, holdDigests, MOST_STRETCHES } from './known-digests.js';
import { knownIn, type Known } from './secrets.js';

const VALUE = 'kept/at home&never-shown', KNOWN: readonly Known[] = [{ said: 'the value of HOME_WORD', value: VALUE, variable: 'HOME_WORD' }, { said: 'the value of PIN', value: 'a-short-one' }];
const hold = (known = KNOWN, key = 'one key'): boolean => holdDigests(digestsOf(known, ['HOME_WORD', 'PIN'], key));
afterEach(dropDigests);

describe('a list of digests', () => {
  it('finds a value in each form that the reader with the values finds, at any depth, and says its name', () => {
    hold();
    const found = [VALUE, encodeURIComponent(VALUE), encodeURIComponent(VALUE).toLowerCase(), VALUE.replaceAll('/', '\\/')].map((form) => ({ command: ['send', { body: `x${form}y` }] }));
    const missed = [{ command: VALUE.toUpperCase() }, { command: VALUE.slice(1) }, { command: Buffer.from(VALUE).toString('base64') }, null];
    for (const call of [...found, ...missed]) expect(digestedIn(call)).toBe(knownIn(call, KNOWN.slice(0, 1))?.said);
    expect(found.map(digestedIn)).toEqual(found.map(() => 'the value of HOME_WORD'));
  });

  it('holds none of the values, and of a short one its variable’s name alone', () => {
    const list = digestsOf(KNOWN, ['HOME_WORD', 'PIN'], 'one key'), sent = JSON.stringify(list);
    for (const { value } of KNOWN) for (const form of [value, encodeURIComponent(value), JSON.stringify(value).slice(1, -1), Buffer.from(value).toString('base64')]) expect(sent).not.toContain(form);
    expect([list.names, new Set(list.values.map(({ said }) => said))]).toEqual([['HOME_WORD', 'PIN'], new Set(['the value of HOME_WORD'])]);
    hold();
    expect(digestedIn('a-short-one')).toBeUndefined();
  });

  it('gives another digest and another sum under another key', () => {
    const [one = [], other = []] = ['one key', 'another'].map((key) => digestsOf(KNOWN, [], key).values.flatMap(({ digest, sum }): (string | number)[] => [digest, sum]));
    expect(one.filter((said) => other.includes(said))).toEqual([]);
  });

  it('goes by the digest alone where a sum fits', () => {
    const list = digestsOf(KNOWN, [], 'one key');
    expect(holdDigests({ ...list, values: list.values.map((value) => ({ ...value, digest: 'of another text' })) })).toBe(true);
    expect(digestedIn(VALUE)).toBeUndefined();
    hold();
    expect(digestedIn(VALUE)).toBe('the value of HOME_WORD');
  });

  it('finds each of many values wherever it stands in a text', () => {
    const many = Array.from({ length: 40 }, (_, n) => ({ said: `value ${String(n)}`, value: `[${String(n)}]-é-`.padEnd(16 + (n % 8), 'kept') }));
    hold(many);
    for (const { said, value } of many) for (const [before, after] of [['', ''], ['', ' and more'], ['echo ', ''], ['x'.repeat(300), 'y'.repeat(300)]] as const) expect(digestedIn(`${before}${value}${after}`)).toBe(said);
  });

  it('takes the place of the last one whole, and is gone once dropped', () => {
    hold();
    expect(holdDigests(digestsOf([{ said: 'another', value: 'another-value-of-theirs' }], ['OTHER'], 'another'))).toBe(true);
    expect([digestedIn(VALUE), digestedIn('another-value-of-theirs'), digestedNames()]).toEqual([undefined, 'another', ['OTHER']]);
    dropDigests();
    expect([digestedIn('another-value-of-theirs'), digestedNames()]).toEqual([undefined, []]);
  });

  it.each([null, 'text', { key: 'k', names: [], values: [{ said: 'x', length: 1, digest: 'd', sum: 1 }] }, { key: 'k', names: [], values: [{ said: 'x', length: 16, digest: 'd' }] }, { key: 'k', names: [], values: [{ said: 'x', length: 16, digest: 'd', sum: 0.5 }] }, { key: 'k', names: [] }])('is not taken from %j, and the last one stays', (value) => {
    hold();
    expect([holdDigests(value), digestedIn(VALUE)]).toEqual([false, 'the value of HOME_WORD']);
  });

  it('is looked for up to a number of stretches, which 50,000 characters against 40 lengths stay under and 60,000 do not', () => {
    const LENGTHS = 40, SHORTEST = 16, known = Array.from({ length: LENGTHS }, (_, n) => ({ said: `value ${String(n)}`, value: 'v'.repeat(SHORTEST + n) }));
    hold(known);
    const of = (length: number): unknown => { const command = `${'x'.repeat(length - SHORTEST)}${'v'.repeat(SHORTEST)}`; return [{ command }, `run: ${command}`]; };
    expect(50_000 * LENGTHS).toBeLessThanOrEqual(MOST_STRETCHES);
    expect([digestedIn(of(50_000)), digestedIn(of(60_000))]).toEqual(['value 0', undefined]);
    expect([digestsRead(of(50_000)), digestsRead(of(60_000))]).toEqual([true, false]);
    dropDigests();
    expect(digestsRead(of(50_000))).toBe(false);
  });
});
