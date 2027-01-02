// The shared runners' answer: NUL-ended records keep their front, where a space is part of a name or a status.
import { describe, expect, it } from 'vitest';
import { asAnswered } from './git-output.js';

describe('an answer as a trimming runner gives it', () => {
  it('keeps the front of NUL-ended records, asked with -z or --null before any --, and trims every end', () => {
    expect([
      asAnswered(['status', '--porcelain', '-z'], ' M a\0 M b\0'),
      asAnswered(['config', '--null', '--list'], ' k\nv\0\n'),
      asAnswered(['mktree', '-z'], 'abc\n'),
      asAnswered(['rev-parse', 'HEAD'], ' abc\n'),
      asAnswered(['log', '--', '-z'], ' x\n'),
    ]).toEqual([' M a\0 M b\0', ' k\nv\0', 'abc', 'abc', 'x']);
  });
});
