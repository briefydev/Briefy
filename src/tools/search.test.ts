import { describe, expect, it } from 'vitest';
import { fixtureRepo } from '../workers/fixture.js';
import { toolCtx as ctx } from './fixture.js';
import { search } from './search.js';

const RUNBOOK = { 'docs/runbook.md': '## Uploads\nThe max upload size is 25 MB.\n' };
const found = async (pattern: string): Promise<unknown> => {
  const r = await search.invoke({ pattern }, ctx(await fixtureRepo(RUNBOOK, 'runbook')));
  return r.ok ? r.value : r.error;
};

// Task row 95: the chat searched a runbook for `(?i)upload|max.?size` — ripgrep's and Python's inline flag — and the
// search, which reads JavaScript's RegExp, took it for plain text and said nothing matched.
describe('search', () => {
  it('reads an inline flag as ripgrep does, and finds the line', async () => {
    expect(await found('(?i)UPLOAD|max.?size')).toMatchObject({ hits: [{ path: 'docs/runbook.md', line: 1 }, { path: 'docs/runbook.md', line: 2 }] });
    expect(await found('(?is)max.upload')).toMatchObject({ hits: [{ line: 2 }] });
  });

  it('says so when a pattern is still no RegExp, and searches it as plain text', async () => {
    expect(await found('25 MB(')).toEqual({ hits: [], note: 'not a regex this search reads, so it was searched as plain text' });
    expect(await found('size is 25')).not.toHaveProperty('note');
  });
});
