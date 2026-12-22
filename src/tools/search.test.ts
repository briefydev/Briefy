import { describe, expect, it } from 'vitest';
import { z } from 'zod';
import { fixtureRepo } from '../workers/fixture.js';
import { toolCtx as ctx } from './fixture.js';
import { listFilesTool } from './list_files.js';
import { readFileTool } from './read_file.js';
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

  it('says when hits were cut and pages to the rest, inside one folder, leaving out what git ignores', async () => {
    const repo = await fixtureRepo({ '.gitignore': 'built/\n', 'src/a.ts': 'hit 1\nhit 2\nhit 3\n', 'docs/b.md': 'hit 4\n', 'built/c.js': 'hit 5\n' }, 'hits');
    const page = async (input: Record<string, unknown>): Promise<unknown> => { const r = await search.invoke({ pattern: 'hit', ...input }, ctx(repo)); return r.ok ? r.value : r.error; };
    expect(await page({ limit: 2 })).toMatchObject({ hits: [{ path: 'docs/b.md' }, { path: 'src/a.ts', line: 1 }], next: 2 });
    expect(await page({ limit: 2, from: 2 })).toEqual({ hits: [{ path: 'src/a.ts', line: 2, text: 'hit 2' }, { path: 'src/a.ts', line: 3, text: 'hit 3' }] });
    expect(await page({ dir: 'src', limit: 5 })).toMatchObject({ hits: [{ line: 1 }, { line: 2 }, { line: 3 }] });
    const all = await listFilesTool.invoke({}, ctx(repo));
    const files = z.object({ files: z.array(z.string()) }).parse(all.ok ? all.value : {}).files;
    expect(files).toEqual(expect.arrayContaining(['docs/b.md', 'src/a.ts']));
    expect(files).not.toContain('built/c.js');
    const listed = await listFilesTool.invoke({ from: 1 }, ctx(repo));
    expect(listed.ok && listed.value).toMatchObject({ files: files.slice(1), total: files.length });
  });

  // A hit's line was cut at 200 characters with nothing said, and the cut could halve an emoji.
  it('says where a long hit goes on, never cutting inside an emoji, and a read from there has the rest', async () => {
    const line = `  ${'a'.repeat(199)}😀 the needle${'b'.repeat(300)}`;
    const repo = await fixtureRepo({ 'wide.txt': `${line}\nshort needle\n` }, 'wide');
    const r = await search.invoke({ pattern: 'needle' }, ctx(repo));
    expect(r.ok ? r.value : r.error).toEqual({ hits: [{ path: 'wide.txt', line: 1, text: 'a'.repeat(199), nextChar: 201 }, { path: 'wide.txt', line: 2, text: 'short needle' }] });
    const rest = await readFileTool.invoke({ path: 'wide.txt', from_line: 1, from_char: 201 }, ctx(repo));
    expect(rest.ok && rest.value).toMatchObject({ text: `1: 😀 the needle${'b'.repeat(300)}\n2: short needle` });
  });
});
