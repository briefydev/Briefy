// What a line says about itself (task row 93): where it holds (`words.ts whereSaid`), the preference it states
// (`prefer.ts preferenceOf`), and that the router keeps a preference whatever it opens with.
import { describe, expect, it } from 'vitest';
import { creditsBriefy, preferenceOf } from './prefer.js';
import { route } from './router.js';
import { whereSaid } from './words.js';

describe('where a line says it holds (row 93)', () => {
  it('reads this project, every project and the team, leading the line or ending it, and nothing else', () => {
    const read = (line: string): readonly [string, string | null] => [whereSaid(line).line, whereSaid(line).where];
    expect(read('never merge into master in this project')).toEqual(['never merge into master', 'here']);
    expect(read('only in this repo — never push to main')).toEqual(['never push to main', 'here']);
    expect(read('never push to main in every project.')).toEqual(['never push to main', 'everywhere']);
    expect(read('never push to main everywhere')).toEqual(['never push to main', 'everywhere']);
    expect(read('for the team: never merge into master')).toEqual(['never merge into master', 'team']);
    expect(read('always squash merges for our whole team')).toEqual(['always squash merges', 'team']);
    // What a rule is about, not where it holds: no `this`, a possessive, another preposition.
    for (const line of ['never touch the files in the repo', "never delete files in this repo's root", 'never push to this repo']) expect(read(line)).toEqual([line, null]);
  });
});

describe('what a line prefers (row 93)', () => {
  it('reads the co-author line off however it is said, and never a file of that name', () => {
    for (const line of ["don't co-author", 'no co-author lines', 'never add co-authored by trailers in this project', '# never add coauthor lines', 'stop adding co-authored by lines']) {
      expect(preferenceOf(line), line).toEqual({ kind: 'coauthor', allow: false });
    }
    // Off with no rule (task row 97), so the line that turns it back on is read too.
    for (const line of ['allow co-author lines', '# allow co-author lines in this project', 'co-author lines are fine', 'always add co-author lines']) {
      expect(preferenceOf(line), line).toEqual({ kind: 'coauthor', allow: true });
    }
    expect(preferenceOf('never touch co-author.md')).toBeNull();
    expect(preferenceOf('add a co-author line')).toBeNull();
  });

  it('reads the branch work lands on, how it lands, and where a rule with no place holds', () => {
    expect(preferenceOf('always merge into dev')).toEqual({ kind: 'into', branch: 'dev' });
    expect(preferenceOf('always land work on release/2.0 in this project')).toEqual({ kind: 'into', branch: 'release/2.0' });
    expect(preferenceOf('always squash merges')).toEqual({ kind: 'way', way: 'squash' });
    expect(preferenceOf('always rebase')).toEqual({ kind: 'way', way: 'rebase' });
    expect(preferenceOf('always use merge commits')).toEqual({ kind: 'way', way: 'merge' });
    expect(preferenceOf('new rules apply to this project')).toEqual({ kind: 'fresh', where: 'here' });
    expect(preferenceOf('new rules apply to every project.')).toEqual({ kind: 'fresh', where: 'everywhere' });
    // An order about the work in hand is not a preference: "merge into dev" is a merge, not a standing word.
    expect(preferenceOf('merge into dev')).toBeNull();
  });

  it('is kept as memory by the router however it opens — "no" is filler to the head, read whole too', () => {
    for (const line of ['no co-author lines', "don't co-author", 'allow co-author lines', 'new rules apply to this project', 'no co-author lines for the team']) {
      expect(route(line).kind, line).toBe('memory');
    }
    expect(route('merge into dev').kind).toBe('chat');
  });
});

// The owner, 2026-10-15: Briefy's own co-author line, for the public launch — one reading of your rule and the repo's word.
describe('whether a commit carries Briefy’s co-author line', () => {
  it('only with your rule on, in a repo that said nothing or asked for Briefy’s lines: off, no rule, `none` or a word it cannot read is none', () => {
    const table = (['on', 'off', null] as const).map((toggle) => ['none', 'briefy', 'model', 'junk', null].map((attribution) => creditsBriefy(toggle, attribution)));
    expect(table).toEqual([[false, true, true, false, true], [false, false, false, false, false], [false, false, false, false, false]]);
  });
});
