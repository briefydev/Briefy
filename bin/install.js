#!/usr/bin/env node
// What npm runs once `@briefydev/briefy` is installed (task row 128): the command becomes this machine's binary.
// npm points `briefy` at `bin/briefy.js`, which node starts only to become the binary (`process.execve`) — node's own
// start, 34 ms, on every call before Briefy's first instruction. Here the binary takes the launcher's place: a hard
// link renamed over it, as esbuild's installer does, so the shell starts the binary itself. A package manager whose
// `bin` is a script that runs node on the file keeps the launcher — pnpm writes one (proven on pnpm 10: its shim ran
// node on the swapped binary and died), Yarn too. So does anything else that goes wrong: no platform package (npm
// left the optional ones out), another filesystem, a binary that does not answer. The launcher finds the binary itself.
import { execFileSync } from 'node:child_process';
import { linkSync, renameSync, rmSync } from 'node:fs';
import { createRequire } from 'node:module';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const here = dirname(fileURLToPath(import.meta.url));
/** The package managers whose `bin` runs node on the file: a binary there would be read as JavaScript. */
const WRAPS_IN_NODE = /\b(?:yarn|pnpm)\//u;
const ANSWER_WITHIN_MS = 30_000;

/** This machine's binary, where npm laid out its platform's package beside this one (`scripts/packages.mjs`). */
const binary = () => join(dirname(createRequire(import.meta.url).resolve(`@briefydev/${process.platform}-${process.arch}/package.json`)), 'bin', 'briefy');

const swap = () => {
  const temp = join(here, '.briefy-binary');
  try {
    rmSync(temp, { force: true });
    linkSync(binary(), temp);
    // It answers before it replaces anything: a launcher that works beats a binary that does not start here.
    execFileSync(temp, ['--version'], { stdio: 'ignore', timeout: ANSWER_WITHIN_MS });
    renameSync(temp, join(here, 'briefy.js'));
  } catch {
    rmSync(temp, { force: true });
  }
};

if (!WRAPS_IN_NODE.test(process.env['npm_config_user_agent'] ?? '')) swap();
