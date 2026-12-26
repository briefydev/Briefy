// Test-only: a file of a trial's project. Electron's manifest gets the package script such a project has.
import { readFileSync } from 'node:fs';
import { join } from 'node:path';

export const PROJECTS = join(import.meta.dirname, '..', 'src', 'evals', 'builds', 'projects');
const PACKAGE = 'node-gyp rebuild --target=45.8.2 --dist-url=https://electronjs.org/headers && electron-builder --dir';
export const fileOf = (project: string, path: string): string => {
  const text = readFileSync(join(PROJECTS, project, path), 'utf8');
  return project === 'electron' && path === 'package.json' ? `${JSON.stringify({ ...(JSON.parse(text) as object), scripts: { package: PACKAGE } }, null, 2)}\n` : text;
};
