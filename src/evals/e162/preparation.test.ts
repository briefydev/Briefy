import { readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { commitAll, fixtureRepo, gitIn, headSha } from '../../workers/fixture.js';
import { PREPARED, preparationFaults, prepareSnapshot, type Owner } from './preparation.js';

const OLD_CONFIG = readFileSync(new URL('./history-fixtures/h-7f106085-vitest.config.ts.txt', import.meta.url), 'utf8');
const CASE = "it('reads the process table', () => { expect(1).toBe(1); });\n";
const HIDDEN = 'src/core/same-path.test.ts';

/** A September-style snapshot and today's tree beside it: one case today runs only on the host, in a plain test file and
 *  in the task's hidden one, and a product file the task is about. */
const tinyTree = async (): Promise<{ readonly dir: string; readonly owner: Owner }> => {
  const files = { 'vitest.config.ts': OLD_CONFIG, 'src/workers/pool.test.ts': CASE, [HIDDEN]: CASE, 'src/core/same-path.ts': 'export const same = 1;\n' };
  const today = await fixtureRepo({ 'src/workers/pool.test.ts': CASE.replace('it(', 'onHost('), [HIDDEN]: CASE.replace('it(', 'onHost(') }, 'today');
  return { dir: await fixtureRepo(files, 'snapshot'), owner: { today, hidden: [HIDDEN] } };
};

/** The preparation commit as the bench makes it, `more` written over it first; what the self-check says of it. */
const preparedWith = async (more: Readonly<Record<string, (text: string) => string>> = {}): Promise<{ readonly changed: readonly string[]; readonly faults: readonly string[] }> => {
  const { dir, owner } = await tinyTree();
  prepareSnapshot(dir, owner);
  for (const [path, change] of Object.entries(more)) writeFileSync(join(dir, path), change(readFileSync(join(dir, path), 'utf8')));
  commitAll(dir, `${PREPARED}\n\nwhy`);
  const changed = gitIn(dir, ['diff', '--name-only', '--no-renames', 'HEAD^', 'HEAD']).split('\n');
  return { changed, faults: preparationFaults(dir, headSha(dir), changed, owner) };
};

describe('what a history preparation may change, read by the preparation and the self-check alike', () => {
  it('passes the historical test root and the jail marks on a test file that is not hidden, and touches nothing else', async () => {
    const { changed, faults } = await preparedWith();
    expect(changed).toEqual(['src/workers/pool.test.ts', 'vitest.config.ts']);
    expect(faults).toEqual([]);
  });

  it('refuses a change to a hidden test file, to a product file, and to a test file beyond its marks', async () => {
    const { faults } = await preparedWith({
      [HIDDEN]: (text) => text.replace('it(', 'it.skip('),
      'src/core/same-path.ts': () => 'export const same = 2;\n',
      'src/workers/pool.test.ts': (text) => text.replace('toBe(1)', 'toBe(2)'),
    });
    expect(faults).toEqual([
      'src/core/same-path.test.ts is a hidden test file, which stays as the snapshot has it',
      'src/core/same-path.ts is neither the historical test root nor a test file',
      'src/workers/pool.test.ts changed beyond its jail marks',
    ]);
  });
});
