// `briefy setup browser`: the one download that makes "run it in the browser" a task this machine can grant
// (tasks 2026-09-17 row 2). Out of `cli.ts` at its R6 cap (T13).
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
// The version the binary's Playwright is, carried in at build time: the one whose installer puts its browser there.
import playwright from 'playwright-core/package.json' with { type: 'json' };
import { attempt, tryCatch } from './core/result.js';
import { onRuntime } from './core/runtime.js';
import { runningFrom } from './harness/install.js';
import { USAGE_EXIT } from './verbs.js';
import { browserInstalled, installerOf } from './workers/browser.js';

const INSTALL_LOG_BYTES = 4_000_000;

/** **What an installed binary is told** (2026-11-16): it said "run `briefy setup browser` from a checkout", and an
 *  install has none. The binary carries Playwright's code but not its installer: the download forks
 *  `lib/entry/oopBrowserDownload.js` from the package's folder on disk (playwright-core 1.63 `coreBundle.js`), and a
 *  binary's modules are on no disk. The same version's installer, run by Node, puts the same headless shell where the
 *  binary's Playwright looks for it: the browsers folder is the user's cache, one per revision, and the revision is
 *  the version's (`browsers.json`). */
const noInstaller = (): string =>
  `browser: not installed — an installed briefy is one binary, and Playwright's installer is not in it. With Node, this installs the same headless shell where briefy looks for it: npx playwright-core@${playwright.version} install chromium --only-shell — then \`briefy setup browser\` says where it is`;
/** `briefy setup browser` (tasks 2026-09-17 row 2): the one download that makes "run it in the browser" a task this
 *  machine can grant. Playwright's own installer, for the headless shell only — a full browser is not what a worker
 *  drives, and 95 MB is what a page costs, once. Idempotent: an installed shell is said, not downloaded again. */
const run = promisify(execFile);
export const setupBrowser = async (): Promise<void> => {
  const [, , , what] = process.argv;
  if (what !== 'browser') {
    process.stderr.write('usage: briefy setup browser\n');
    process.exitCode = USAGE_EXIT;
    return;
  }
  const already = await browserInstalled();
  if (already.ok) {
    process.stdout.write(`browser: already installed at ${already.value}\n`);
    return;
  }
  // The installer is a script beside the sources, not in the binary: found from the package this copy runs from.
  const cli = attempt(() => installerOf(runningFrom()));
  if (!cli.ok) {
    process.stdout.write(`${noInstaller()}\n`);
    process.exitCode = 1;
    return;
  }
  const install = onRuntime(cli.value, ['install', 'chromium', '--only-shell']);
  const ran = await tryCatch(() => run(install.file, [...install.args], { env: install.env, maxBuffer: INSTALL_LOG_BYTES }));
  if (ran.ok) process.stdout.write(ran.value.stdout);
  const after = await browserInstalled();
  process.stdout.write(`${after.ok ? `browser: installed at ${after.value} — workers drive it through the browser tool` : `browser: not installed — ${ran.ok ? after.error : ran.error.message}`}\n`);
  process.exitCode = after.ok ? 0 : 1;
};
