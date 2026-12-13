// What a path in a line is: a file the repo's checks never run.
import { describe, expect, it } from 'vitest';
import { isTextFile } from './shape.js';

describe('a file the repo’s checks do not run', () => {
  it('is prose, a licence or a changelog, by name', () => {
    for (const path of ['README.md', 'docs/install.md', 'LICENSE', 'LICENCE.txt', 'COPYING', 'NOTICE', 'CHANGELOG.md', 'notes.txt', 'doc/guide.rst']) expect(isTextFile(path)).toBe(true);
    for (const path of ['src/index.ts', 'test/slug.test.js', 'package.json', 'src/license.ts', 'scripts/readme.sh']) expect(isTextFile(path)).toBe(false);
  });
});
