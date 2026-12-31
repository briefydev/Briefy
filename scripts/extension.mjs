#!/usr/bin/env node
// `npm run build:extension` — the extension as Chrome loads it, under `extension/dist` (T3). tsc only, no bundler:
// the service worker, the options page and the side panel are ES modules Chrome runs as written. From `src` they import
// the wire's *types* (`src/browser/protocol.ts`), which the compiler erases, and the modules of `SHARED`, which are
// copied in beside them, as the browser module of the Markdown reader is (`READER`). tsc emits with the repo as its
// root so those imports resolve, so the build lands in a scratch directory first and only what the extension runs is
// copied out, beside the manifest, the pages and the vendored recorder (T7).
//
// Built only when a source is newer than the build (T31): every browser eval's stand calls this before its Chrome
// opens, and the build empties `dist` first — four evals at once would hand a Chrome a half-copied folder. The
// manifest is copied last and stamped with the build's own time, so it is the build's clock: a `dist` whose
// manifest is at least as new as the newest source — the extension's files, its vendored recorder, the files it
// imports from `src` — is fresh; a build that died before the manifest landed is not.
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { cpSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync, utimesSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { basename, dirname, join, relative, resolve, sep } from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseArgs } from 'node:util';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const ext = join(root, 'extension');
/** The modules of `src` the extension runs, by their names there: each imports nothing itself. */
const SHARED = ['core/fit', 'core/card-words', 'core/time', 'browser/sizes'];
/** The side panel's Markdown reader, one file with no import of its own, and its licence. */
const READER = { from: 'markdown-it/browser', file: join(root, 'node_modules', 'markdown-it', 'dist', 'browser', 'markdown-it.esm.min.mjs'), licence: join(root, 'node_modules', 'markdown-it', 'LICENSE') };
/** The pages, their styles and the mark, copied as they are. */
const PAGES = ['options.html', 'options.css', 'panel.html', 'panel.css', 'look.css', 'icon.svg', ...[16, 32, 48, 128].map((size) => `icon-${size}.png`)];
/** An emitted file with its imports of `SHARED` and `READER` pointed at the copies beside it. */
const besideIt = (js) => SHARED.reduce((text, name) => text.replaceAll(`'../src/${name}.js'`, `'./${basename(name)}.js'`), js.replaceAll(`'${READER.from}'`, "'./markdown-it.js'"));
// Firefox's build (2026-09-24, "any browser"): the same files beside a manifest of Firefox's own — a background page
// that stays (a socket kept open is the pairing), its sidebar, its add-on id; loaded at about:debugging.
const directories = (base) => ({ out: join(base, 'dist'), firefox: join(base, 'dist-firefox'), safari: join(base, 'dist-safari'), stamp: join(base, 'dist', 'manifest.json') });
const filesUnder = (dir) => readdirSync(dir, { withFileTypes: true, recursive: true }).filter((f) => f.isFile()).map((f) => join(f.parentPath, f.name));

/** A real write probe: access(W_OK) can succeed even when a review's seatbelt denies the write. Freshness is
 * checked before calling this. Permission errors alone select scratch; every other failure reaches the caller. */
const destination = (fallbackDir) => {
  if (fallbackDir === undefined) return ext;
  try {
    const probe = mkdtempSync(join(ext, '.briefy-extension-'));
    rmSync(probe, { recursive: true, force: true });
    return ext;
  } catch (error) {
    if (!['EACCES', 'EPERM', 'EROFS'].includes(error?.code)) throw error;
    return resolve(fallbackDir);
  }
};

/** The modules the extension runs, its own, `SHARED` and `READER`, put side by side in `out`. */
const copyModules = (build, out) => {
  for (const file of readdirSync(join(build, 'extension'))) {
    const js = besideIt(readFileSync(join(build, 'extension', file), 'utf8')), missing = /^(?:import|export) .*from '(\.\.\/src\/[^']+)'/mu.exec(js);
    // A browser loads no page whose module is not there, and says so nowhere the user looks.
    if (missing !== null) throw new Error(`extension/${file} imports ${missing[1]}, which SHARED does not list`);
    writeFileSync(join(out, file), js);
  }
  for (const name of SHARED) cpSync(join(build, 'src', `${name}.js`), join(out, `${basename(name)}.js`));
  cpSync(READER.file, join(out, 'markdown-it.js'));
};

/** The build's manifest with a mark of all its files beside the version: a running extension holds the one it was loaded
 *  with, so Briefy can tell it from a newer build in the folder. */
const marked = (out) => {
  const manifest = JSON.parse(readFileSync(join(out, 'manifest.json'), 'utf8')), hash = createHash('sha256');
  for (const file of filesUnder(out).sort()) hash.update(`${relative(out, file)}\0`).update(readFileSync(file)).update('\0');
  return `${JSON.stringify({ ...manifest, version_name: `${manifest.version} · ${hash.digest('hex').slice(0, MARK_CHARS)}` }, null, 2)}\n`;
};
const MARK_CHARS = 12;

export const buildExtension = ({ fallbackDir } = {}) => {
  const checkout = directories(ext);
  const sources = [...filesUnder(ext).filter((f) => ![checkout.out, checkout.firefox, checkout.safari].some((d) => f.startsWith(d + sep))), join(root, 'src', 'browser', 'protocol.ts'), ...SHARED.map((name) => join(root, 'src', `${name}.ts`)), READER.file];
  if (existsSync(checkout.stamp) && existsSync(join(checkout.firefox, 'manifest.json')) && existsSync(join(checkout.safari, 'manifest.json')) && Math.max(...sources.map((f) => statSync(f).mtimeMs)) <= statSync(checkout.stamp).mtimeMs) {
    return { ...checkout, fresh: true };
  }
  const { out, firefox, safari, stamp } = directories(destination(fallbackDir));
  const build = mkdtempSync(join(tmpdir(), 'briefy-extension-'));
  try {
    // Diagnostics go to stderr: --fallback-dir reserves stdout for the selected directory.
    execFileSync(process.execPath, [join(root, 'node_modules', 'typescript', 'bin', 'tsc'), '-p', ext, '--outDir', build], { stdio: ['ignore', 2, 2] });
    rmSync(out, { recursive: true, force: true });
    mkdirSync(out, { recursive: true });
    copyModules(build, out);
    for (const file of PAGES) cpSync(join(ext, file), join(out, file));
    // The vendored recorder and its licence (T7), as they are: the worker loads the file into a page by its path.
    cpSync(join(ext, 'vendor'), join(out, 'vendor'), { recursive: true });
    cpSync(READER.licence, join(out, 'vendor', 'markdown-it-LICENSE'));
    // Firefox's copy first, so the stamp below is still the build's last word.
    rmSync(firefox, { recursive: true, force: true });
    cpSync(out, firefox, { recursive: true });
    const ff = JSON.parse(readFileSync(join(ext, 'manifest.firefox.json'), 'utf8'));
    ff.version = JSON.parse(readFileSync(join(ext, 'manifest.json'), 'utf8')).version;
    writeFileSync(join(firefox, 'manifest.json'), `${JSON.stringify(ff, null, 2)}\n`);
    cpSync(join(ext, 'background-firefox.html'), join(firefox, 'background.html'));
    // Every page of Firefox's build takes the shim first: its \`chrome.*\` promised, as \`browser.*\` is.
    cpSync(join(ext, 'firefox-shim.js'), join(firefox, 'firefox-shim.js'));
    for (const page of ['background.html', 'options.html', 'panel.html']) {
      const file = join(firefox, page);
      writeFileSync(file, readFileSync(file, 'utf8').replace(/<script/u, '<script src="firefox-shim.js"></script>\n<script'));
    }
    // Safari's (2026-09-24): the Chrome family's files and service worker, a manifest without what Safari has not
    // (the debugger, the side panel, tab groups) — built into the Mac app under safari/ by Xcode.
    rmSync(safari, { recursive: true, force: true });
    cpSync(out, safari, { recursive: true });
    const sm = JSON.parse(readFileSync(join(ext, 'manifest.safari.json'), 'utf8'));
    sm.version = JSON.parse(readFileSync(join(ext, 'manifest.json'), 'utf8')).version;
    writeFileSync(join(safari, 'manifest.json'), `${JSON.stringify(sm, null, 2)}\n`);
    // Safari loads no module as a service worker (26.5): a background page loads it, with the shim, as Firefox's does.
    for (const file of ['background.html', 'firefox-shim.js', 'options.html', 'panel.html']) cpSync(join(firefox, file), join(safari, file));
    cpSync(join(ext, 'manifest.json'), stamp);
    writeFileSync(stamp, marked(out));
    const now = new Date();
    utimesSync(stamp, now, now);
  } finally {
    rmSync(build, { recursive: true, force: true });
  }
  return { out, firefox, safari, stamp, fresh: false };
};

/** The Chrome build as a zip the Chrome Web Store takes: without `key`, which the store sets itself, or the build's mark, and under the
 *  package's version, since every upload needs a higher one than the last. */
const storePackage = (dist, file) => {
  const { version } = JSON.parse(readFileSync(join(root, 'package.json'), 'utf8'));
  if (!/^\d+(?:\.\d+){0,3}$/u.test(version)) throw new Error(`the Chrome Web Store takes a version of one to four numbers, and package.json says ${version}`);
  const staged = mkdtempSync(join(tmpdir(), 'briefy-store-'));
  try {
    cpSync(dist, staged, { recursive: true });
    const { key: _, version_name: __, ...manifest } = JSON.parse(readFileSync(join(dist, 'manifest.json'), 'utf8'));
    writeFileSync(join(staged, 'manifest.json'), `${JSON.stringify({ ...manifest, version }, null, 2)}\n`);
    // `zip` adds to an archive that is there already.
    rmSync(file, { force: true });
    execFileSync('zip', ['-q', '-r', '-X', file, '.'], { cwd: staged, stdio: ['ignore', 2, 2] });
  } finally {
    rmSync(staged, { recursive: true, force: true });
  }
  return version;
};

// --store <file.zip> writes the package to upload to the Chrome Web Store. --fallback-dir lets globalSetup reuse a fresh checkout without a write, or build in its private TMPDIR when
// checkout writes are denied. In this form stdout is only the selected Chrome directory, for the page-world tests.
if (process.argv[1] !== undefined && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const { values } = parseArgs({ options: { 'fallback-dir': { type: 'string' }, store: { type: 'string' } } });
  const result = buildExtension({ fallbackDir: values['fallback-dir'] });
  const store = values.store === undefined ? undefined : resolve(values.store);
  if (store !== undefined) process.stdout.write(`store package → ${store} (version ${storePackage(result.out, store)})\n`);
  else process.stdout.write(values['fallback-dir'] !== undefined ? `${result.out}\n` : result.fresh
    ? `extension fresh → ${result.out}\n`
    : `extension built → ${result.out} (chrome://extensions → Load unpacked) · Firefox → ${result.firefox} (about:debugging → Load Temporary Add-on)\n`);
}
