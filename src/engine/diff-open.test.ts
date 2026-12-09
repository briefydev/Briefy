// Task row 107: `d` drew a list of folded files; a change now opens the way you would read it.
import { describe, expect, it } from 'vitest';
import { openedFolds } from './diff-open.js';

const f = (file: string, added: number, removed = 0): { readonly file: string; readonly added: number; readonly removed: number } => ({ file, added, removed });

describe('a change, the first time its diff lands', () => {
  it('opens whole when it fits a screen', () => {
    expect(openedFolds({}, '3', [f('package.json', 1, 2), f('test/index.js', 1, 1)])).toEqual({ '3:package.json': true, '3:test/index.js': true });
  });

  it('opens its first file alone when it is bigger', () => {
    expect(openedFolds({}, '5', [f('a.ts', 100), f('b.ts', 50)])).toEqual({ '5:a.ts': true });
    expect(openedFolds({}, '6', ['a', 'b', 'c', 'd', 'e', 'f', 'g'].map((n) => f(n, 1)))).toEqual({ '6:a': true });
  });

  it('leaves your folds alone, and other tasks’ too', () => {
    expect(openedFolds({ '3:package.json': false }, '3', [f('package.json', 1)])).toBeNull();
    expect(openedFolds({ '4:x': true }, '3', [f('y', 1)])).toEqual({ '4:x': true, '3:y': true });
    expect(openedFolds({}, '3', [])).toBeNull();
  });
});
