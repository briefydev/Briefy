// The test run's own home (vitest `globalSetup`): made before the first test, gone after the last. The path is
// the config's — `vitest.config.ts` says where, this file only makes and removes it — so there is one place
// that decides where a test run writes. The walled CLI homes too (S192): loading the config makes nothing, so knip
// or an editor reading it leaves no root behind.
import { mkdir, rm } from 'node:fs/promises';
import { dirname } from 'node:path';
import type { TestProject } from 'vitest/node';
import { raiseWalls } from './providers/login-homes.js';

export default async function testHome(project: { readonly config: Pick<TestProject['config'], 'env'> }): Promise<() => Promise<void>> {
  const { env } = project.config;
  const { BRIEFY_HOME: home, TMPDIR: tmp } = env;
  if (home === undefined || tmp === undefined) throw new Error('vitest.config.ts sets BRIEFY_HOME and TMPDIR for every test');
  await mkdir(home, { recursive: true });
  await mkdir(tmp, { recursive: true });
  raiseWalls(env);
  // Both live under one root (the home's parent); the root goes, and everything a test wrote with it.
  return () => rm(dirname(home), { recursive: true, force: true });
}
