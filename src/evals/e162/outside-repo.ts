import { execFileSync } from 'node:child_process';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { mkdtemp } from 'node:fs/promises';
import { join } from 'node:path';
import { commitAll } from '../../workers/fixture.js';
import { withInstall } from './arms.js';
import { extract, writeOutsideDeclaration } from './history.js';
import { outsideRecord, outsideRoot, type OutsideTask } from './outside-data.js';
import { outsideProtectedPaths } from './outside-arm.js';
import { z } from 'zod';

const DISK_CAP = 10_000_000_000;
const KIB = 1024;
const diskBytes = (path: string): number => Number(execFileSync('du', ['-sk', path], { encoding: 'utf8' }).split(/\s/u)[0]) * KIB;

/** A new repository, not a linked checkout: no later objects, remotes, patches or grader files can travel with it. */
export const outsideBase = async (task: OutsideTask, area: 'work' | 'grading'): Promise<string> => {
  const root = outsideRoot();
  if (diskBytes(root) + diskBytes(join(root, 'bases', task.id)) > DISK_CAP) throw new Error('outside setup would exceed the 10 GB disk cap');
  mkdirSync(join(root, area), { recursive: true });
  const dir = await mkdtemp(join(root, area, `${task.id}-`));
  extract(task.benchmark.base, dir, join(root, 'sources', 'vue.git'));
  execFileSync('git', ['init', '-q', '-b', 'main', dir]);
  commitAll(dir, 'benchmark base');
  // The prepared pnpm install is publicly hoisted, so the existing root-install copier serves both arms alike.
  await withInstall(join(root, 'bases', task.id), dir);
  return dir;
};

export const outsideRepo = async (task: OutsideTask): Promise<string> => {
  outsideRecord(task);
  const dir = await outsideBase(task, 'work');
  writeOutsideDeclaration(dir);
  const declaration = z.object({ checks: z.array(z.unknown()) }).parse(JSON.parse(readFileSync(join(dir, '.briefy.json'), 'utf8')));
  writeFileSync(join(dir, '.briefy.json'), JSON.stringify({ ...declaration, ask: outsideProtectedPaths().map((path) => `never read "${path}"`) }));
  commitAll(dir, 'visible benchmark checks');
  return dir;
};
