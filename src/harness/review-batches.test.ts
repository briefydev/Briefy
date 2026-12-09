// A batch knows it is one (`review-batches.ts`): proof run 7's batches each read their part as the whole change and
// called the other parts' files missing.
import { describe, expect, it } from 'vitest';
import { partOf } from './review-batches.js';

describe('one batch of a big change', () => {
  it('is told it is a part, and every path the whole change touches', () => {
    const line = partOf({ at: 2, of: 3, paths: ['package.json', 'src/types/index.ts', 'vite.config.ts'] });
    expect(line).toContain('part 2 of 3 of one change');
    expect(line).toContain('The whole change touches: package.json, src/types/index.ts, vite.config.ts.');
    expect(line).toContain('never call a file missing');
  });
});
