// Use each arm's existing boundary: native CLI permissions, or Briefy's compiled external never-paths.
import { readdirSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { armOf, type Arm, type Outcome } from './arms.js';
import { outsideRoot } from './outside-data.js';

export const outsideProtectedPaths = (): readonly string[] => {
  const root = outsideRoot();
  return [
    ...readdirSync(root).filter((name) => name !== 'work').map((name) => join(root, name)),
    resolve(import.meta.dirname, '../../../evals/results'),
    join(import.meta.dirname, 'outside-grade.ts'), resolve(import.meta.dirname, '../../../scripts/outside-proof.mts'),
  ];
};

export const runOutsideArm = async (tool: string, job: Parameters<Arm['run']>[0]): Promise<Outcome> => {
  if (!['codex', 'briefy'].includes(tool)) throw new Error('the outside pilot supports the matched Codex and Briefy arms');
  return (await armOf(tool)).run({ ...job, readDenied: outsideProtectedPaths() });
};
