import { describe, expect, it } from 'vitest';
import { mentionOf, unquoted } from './mention.js';

describe('a file mentioned in words', () => {
  it('quotes a path with whitespace, leaves one without or with a quote of its own bare, and reads both back', () => {
    const paths = ['src/a.ts', '~/Downloads/my clip.mov', '/tmp/tab\there.png', '/a/say "hi" now.png'];
    expect(paths.map(mentionOf)).toEqual(['@src/a.ts', '@"~/Downloads/my clip.mov"', '@"/tmp/tab\there.png"', '@/a/say "hi" now.png']);
    expect(paths.map((p) => unquoted(mentionOf(p).slice(1)))).toEqual(paths);
  });
});
