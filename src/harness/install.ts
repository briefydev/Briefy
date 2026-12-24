// Which copy of Briefy is running, and whether that is the one you are standing in (R27). `npm link` puts the
// command in the bin of whichever Node is active and keeps the name for whichever checkout claimed it first, so
// a second clone silently runs the first one's code — the owner hit exactly that, and nothing on screen said so.
import { existsSync, readFileSync, readdirSync, statSync } from 'node:fs';
import { dirname, join, resolve, sep } from 'node:path';
import { fileURLToPath } from 'node:url';
import { z } from 'zod';
import { attempt } from '../core/result.js';
import { built } from '../core/build-info.js';
import { compiled } from '../core/runtime.js';
import { launcherOf, layoutOf, type Layout } from '../core/versions.js';

/** What is read of a manifest: whose it is, and which version. The rest is npm's. */
const manifest = z.object({ name: z.string().optional(), version: z.string().optional() });

/** The manifest at `dir`, or null where there is none or what stands there is not one. */
const manifestAt = (dir: string): z.infer<typeof manifest> | null => {
  const path = join(dir, 'package.json');
  if (!existsSync(path)) return null;
  const read = attempt(() => manifest.parse(JSON.parse(readFileSync(path, 'utf8'))));
  return read.ok ? read.value : null;
};

const isBriefy = (dir: string): boolean => manifestAt(dir)?.name === 'briefy';

/** The Briefy checkout `cwd` is inside, if it is inside one at all. */
const checkoutAt = (cwd: string): string | null => {
  let dir = resolve(cwd);
  for (;;) {
    if (isBriefy(dir)) return dir;
    const up = dirname(dir);
    if (up === dir) return null;
    dir = up;
  }
};

/** The package root this process is running from — the checkout, or the installed package. The compiled binary's
 *  modules are on no disk (T13): it runs from the checkout it was built into (`dist/briefy`), or, standing alone
 *  on a PATH, from its own directory. A room holder's bundle names the checkout it was built from. */
export const runningFrom = (): string => built.bundle ?? (compiled ? (checkoutAt(dirname(process.execPath)) ?? dirname(process.execPath)) : resolve(fileURLToPath(new URL('../..', import.meta.url))));

/** The one-line install (README Option A, `scripts/install.sh`, served by briefy.sh beside the signed `latest.json`):
 *  what lays out an install, and what a binary standing alone on a PATH runs again. */
export const INSTALL_LINE = 'curl -fsSL https://briefy.sh/install.sh | sh';

/** What brings an npm install to the latest release: npm replaces the package where it stands, and its postinstall
 *  puts the new binary over the launcher again (`bin/install.js`). */
const NPM_UPDATE = 'npm install -g @briefydev/briefy@latest';

/** How a copy came here (README): a checkout, running its sources or the binary it built; the one-line install,
 *  whose link `briefy update` moves (`core/versions.ts`); an npm install; or a binary standing alone on a PATH. */
type Installed = 'checkout' | 'line' | 'npm' | 'alone';

/** What says how a copy came here: whether it is the compiled binary, the file it runs as, where it runs from, and
 *  where the one-line install keeps its copies (`BRIEFY_DATA_DIR`, `BRIEFY_BIN_DIR` move it). */
type Copy = { readonly compiled: boolean; readonly execPath: string; readonly from: string; readonly layout: Layout };

/** This process's copy, against the one-line install's layout under `env`. */
export const runningCopy = (env: NodeJS.ProcessEnv = process.env): Copy => ({ compiled, execPath: process.execPath, from: runningFrom(), layout: layoutOf(env) });

/** **How this copy came here, the one answer every reader takes** — the update line, `briefy update`, the daemon's
 *  daily update, the doctor. An npm install's binary is always under `node_modules`: renamed over the launcher
 *  (`bin/install.js`; measured 2026-11-16, its `process.execPath` ends `@briefydev/briefy/bin/briefy.js`), or the
 *  platform package's own where a package manager keeps the launcher. It was told the one-line install, which laid a
 *  second copy in `~/.local/bin` while npm's could stay first on the PATH. */
export const installedAs = (c: Copy = runningCopy()): Installed => {
  if (c.compiled && c.execPath.split(sep).includes('node_modules')) return 'npm';
  if (c.compiled && launcherOf(c.execPath, c.layout) === c.layout.link) return 'line';
  return isBriefy(c.from) ? 'checkout' : 'alone';
};

const UPDATES: Readonly<Record<Exclude<Installed, 'checkout'>, string>> = { line: 'briefy update', npm: NPM_UPDATE, alone: INSTALL_LINE };

/** How this copy becomes the latest release, the way it came here — what the update line and the doctor say. The
 *  one-line install: `briefy update`, which it also does by itself (`clients/self-update.ts`). An npm install: npm's own
 *  line. A binary standing alone on a PATH: the line that lays out an install. A checkout (README Option B): a pull
 *  and an install in it, then its binary built again where it runs one (the binary carries the extension), else the
 *  extension. It said `brew upgrade briefy` until the security pass (2026-09-25), and there is no formula. */
export const upgradeWith = (c: Copy = runningCopy()): string => {
  const as = installedAs(c);
  return as === 'checkout' ? `git pull && npm install && npm run ${c.compiled ? 'build:binary' : 'build:extension'} in ${c.from}` : UPDATES[as];
};

/** The version of the copy this process runs from, read from its manifest and nothing else: what
 *  `briefy --version` says. The binary carries its own; null when there is no manifest beside the code. */
export const runningVersion = (): string | null => built.version ?? manifestAt(runningFrom())?.version ?? null;

let stamp: string | null = null;

/** When the code this process runs from last changed: the newest file under `src/` (a checkout) or `dist/` (an
 *  install), measured once — the daemon measures it as it starts. The daemon puts it in `status`; a client born of
 *  newer code restarts the daemon instead of talking to yesterday's — the owner pulled a fix and watched the old
 *  daemon keep failing with the old bug (R27). */
export const buildStamp = (): string => {
  if (stamp !== null) return stamp;
  if (built.at !== null) return built.at;
  const dir = ['src', 'dist'].map((d) => join(runningFrom(), d)).find((d) => existsSync(d));
  let latest = 0;
  for (const f of dir === undefined ? [] : readdirSync(dir, { recursive: true, withFileTypes: true })) {
    const at = f.isFile() ? statSync(join(f.parentPath, f.name)).mtimeMs : 0;
    if (at > latest) latest = at;
  }
  stamp = String(latest);
  return stamp;
};

/** Whether the daemon was built after this copy: an install that updated itself (`clients/self-update.ts`) runs the
 *  new daemon while a window opened before keeps the old binary, and restarting from that window put the old one
 *  back. Stamps of one kind only — a binary's seconds, a checkout's file times in ms — else as before. Read by the
 *  start (`freshen.ts`) and by a connected window whose crew drifted from the daemon's (`engine/reconnect.ts`, S208). */
export const newerDaemon = (daemon: string, mine: string): boolean => {
  const [d, m] = [Number(daemon), Number(mine)];
  return Number.isFinite(d) && Number.isFinite(m) && String(Math.trunc(d)).length === String(Math.trunc(m)).length && d > m;
};

/** One sentence when you are working in one copy of Briefy and running another; null when there is nothing to
 *  say — which is every case except the one that costs an hour. */
export const otherCopy = (cwd: string, c: Copy = runningCopy()): string | null => {
  const here = checkoutAt(cwd);
  const running = runningFrom();
  if (here === null || here === running || installedAs(c) !== 'checkout') return null;
  return `you are in ${here} but running the copy at ${running} — \`npm run link\` here to switch`;
};
