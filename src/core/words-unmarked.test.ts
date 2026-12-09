// Task row 107: a card shows the words, not their markdown.
import { describe, expect, it } from 'vitest';
import { unmarked } from './words.js';

describe('words on a card', () => {
  it('lose their markdown marks and keep everything else', () => {
    expect(unmarked('I added a `NaN` test. **The tests pass**, __all 33__.')).toBe('I added a NaN test. The tests pass, all 33.');
    expect(unmarked('2 * 3 is 6')).toBe('2 * 3 is 6');
  });
});
