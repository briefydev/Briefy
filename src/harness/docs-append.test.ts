// Two tasks that each added a line to the same README keep both (task row 38) — and nothing else is settled.
import { readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { createBus } from '../core/events.js';
import { bothInsertions } from './docs-append.js';
import { mergeTask } from './results.js';
import { board, git, readyTask } from './task-fixture.js';

const block = (ours: string, base: string, theirs: string): string => `<<<<<<< ours\n${ours}||||||| base\n${base}=======\n${theirs}>>>>>>> theirs\n`;

describe('a doc conflict of two insertions', () => {
  it('keeps what landed, then what the task added, and a line both added once', () => {
    expect(bothInsertions(`## Helpers\n- pad\n${block('- slugify\n', '', '- truncate\n')}\n## Run\n`)).toBe('## Helpers\n- pad\n- slugify\n- truncate\n\n## Run\n');
    expect(bothInsertions(block('- a\n- same\n', '', '- same\n- b\n'))).toBe('- a\n- same\n- b\n');
  });

  it('is refused where either side changed or removed a line the base had', () => {
    expect(bothInsertions(block('- Users: the table\n', '- Users: a placeholder\n', '- Users: the page\n'))).toBeNull();
    expect(bothInsertions(block('', '- gone\n', '- kept\n'))).toBeNull();
  });

  it('is refused where a marker is left that no whole block accounts for', () => {
    expect(bothInsertions('<<<<<<< ours\n- a\n=======\n- b\n>>>>>>> theirs\n')).toBeNull();
  });
});

const README = '# x\n\n## Helpers\n\n- pad\n\n## Run\n';

/** A task whose README adds `task` under `- pad`, after your branch landed `landed` there. */
const raced = async (task: string, landed: string): Promise<Awaited<ReturnType<typeof readyTask>>> => {
  const r = await readyTask({ before: (repo) => {
    writeFileSync(join(repo, 'README.md'), README);
    git(repo, ['add', 'README.md']);
    git(repo, ['commit', '-q', '-m', 'readme']);
  } });
  writeFileSync(join(r.path, 'README.md'), README.replace('- pad\n', `- pad\n${task}`));
  git(r.path, ['commit', '-q', '-am', 'the task’s docs line']);
  writeFileSync(join(r.repo, 'README.md'), README.replace('- pad\n', landed));
  git(r.repo, ['commit', '-q', '-am', 'a sibling landed first']);
  return r;
};

describe('a task landing on a README a sibling added to first', () => {
  it('lands with both lines, the sibling’s first', async () => {
    const r = await raced('- slugify\n', '- pad\n- truncate\n');
    const merged = await mergeTask({ store: r.store, bus: createBus() }, r.repo, r.id);
    expect(merged.ok, merged.ok ? '' : merged.error).toBe(true);
    expect(readFileSync(join(r.repo, 'README.md'), 'utf8')).toBe(README.replace('- pad\n', '- pad\n- truncate\n- slugify\n'));
    expect(board(r.store, r.id)?.state).toBe('merged');
  });

  it('still refuses where the sibling changed the line the task added beside', async () => {
    const r = await raced('- slugify\n', '- pad(s, n): pads s\n');
    const merged = await mergeTask({ store: r.store, bus: createBus() }, r.repo, r.id);
    expect(merged.ok).toBe(false);
    expect(readFileSync(join(r.repo, 'README.md'), 'utf8')).toBe(README.replace('- pad\n', '- pad(s, n): pads s\n'));
    expect(board(r.store, r.id)?.state).toBe('done');
  });
});
