// How a ladder task's oracle reads a tree (`ladder-bank.ts`), one way for the run and for the self-check: the hidden
// `node --test` file written in and run, or the page served and driven (`ui-oracle.ts`). The self-check is the bench
// proving itself before any model runs — every oracle passes on its task's reference and fails on its untouched
// fixture — so a task whose oracle cannot tell a right answer from no answer is caught before it costs a run.
import { execFile } from 'node:child_process';
import { rm, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { promisify } from 'node:util';
import { fixtureRepo } from '../../workers/fixture.js';
import type { Hear } from './hidden-check.js';
import type { Oracle } from './ladder-bank.js';
import { pageHolds } from './ui-oracle.js';

const run = promisify(execFile);
const ORACLE = 'bench-oracle.test.mjs';
const ORACLE_MS = 60_000;

/** The hidden test written into `dir` and run there with node's own runner; any failure, or no exit, does not hold —
 *  and what the failing run printed goes to `hear`, for the result row (`hidden-check.ts`). */
export const nodeHoldsIn = async (dir: string, test: string, hear?: Hear): Promise<boolean> => {
  await writeFile(join(dir, ORACLE), test);
  try {
    await run('node', ['--test', ORACLE], { cwd: dir, timeout: ORACLE_MS });
    return true;
  } catch (error) {
    hear?.(error);
    return false;
  }
};

/** Whether the tree in `dir` passes a file oracle. `answer` and `quiet` are read off what the tool did, not off a
 *  tree (`ladder-run.ts`), so a tree alone never passes them. */
export const holdsIn = (dir: string, oracle: Oracle, hear?: Hear): Promise<boolean> => {
  if (oracle.kind === 'node') return nodeHoldsIn(dir, oracle.test, hear);
  if (oracle.kind === 'page') return pageHolds(dir, oracle.check, hear);
  return Promise.resolve(false);
};

const heldBy = async (files: Readonly<Record<string, string>>, oracle: Oracle): Promise<boolean> => {
  const dir = await fixtureRepo(files, 'an oracle proving itself');
  try {
    return await holdsIn(dir, oracle);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
};

type Files = Readonly<Record<string, string>>;

/** What is wrong with a task's oracle, '' when it tells its reference from its fixture — and, on L4, from a right answer
 *  that forgot the rule. */
export const oracleFault = async (id: string, t: { readonly files: Files; readonly reference: Files; readonly forgot?: Files; readonly oracle: Oracle }): Promise<string> => {
  if (t.oracle.kind !== 'node' && t.oracle.kind !== 'page') return '';
  if (await heldBy(t.files, t.oracle)) return `${id}: the oracle passes on the untouched fixture`;
  if (t.forgot !== undefined && (await heldBy({ ...t.files, ...t.forgot }, t.oracle))) return `${id}: the oracle passes an answer that forgot the rule`;
  return (await heldBy({ ...t.files, ...t.reference }, t.oracle)) ? '' : `${id}: the oracle fails on its own reference`;
};
