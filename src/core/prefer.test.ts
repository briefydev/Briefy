import { describe, expect, it } from 'vitest';
import { creditsBriefy } from './prefer.js';

describe('whether a commit carries Briefy’s co-author line', () => {
  it('only with your setting on, in a repo that said nothing or asked for Briefy’s lines: off, unset, `none` or a word it cannot read is none', () => {
    const table = (['on', 'off', null] as const).map((toggle) => ['none', 'briefy', 'model', 'junk', null].map((attribution) => creditsBriefy(toggle, attribution)));
    expect(table).toEqual([[false, true, true, false, true], [false, false, false, false, false], [false, false, false, false, false]]);
  });
});
