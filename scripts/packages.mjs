// `node scripts/packages.mjs <out> <binary>:<os>-<arch> …` — the npm packages Briefy ships as (task row 16: bun only,
// every install carries bun), as esbuild ships its own:
//
//   <out>/briefy/                  the command, `@briefydev/briefy`: this checkout's launcher (`bin/briefy.js`) and
//                                  nothing of the program, naming one package per platform as an optional dependency
//   <out>/@briefydev/<os>-<arch>/  one compiled binary each (`scripts/binary.sh`) — bun and the program in one file —
//                                  saying which machine it runs on, so npm fetches only the one this machine can run
//
// Scoped, both (task row 77): npm refuses the bare name `briefy` as "too similar to existing package beefy", and
// the scope `@briefy` is another user's. The command a person types is `briefy` all the same (`bin`).
// The release makes all four and publishes them together (`.github/workflows/release.yml`); `npm run pack:check`
// makes this machine's pair and installs it, to prove an install runs. Nothing here publishes.
import { chmodSync, copyFileSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

/** Every machine a binary is built for — the release's matrix, and what `bin/briefy.js` looks for. */
const PLATFORMS = ['darwin-arm64', 'darwin-x64', 'linux-arm64', 'linux-x64'];
const SCOPE = '@briefydev';
/** The command's package on npm. */
const COMMAND = `${SCOPE}/briefy`;
const EXECUTABLE = 0o755;

const root = join(import.meta.dirname, '..');
const manifest = JSON.parse(readFileSync(join(root, 'package.json'), 'utf8'));
const common = { version: manifest.version, license: manifest.license, repository: { type: 'git', url: 'git+https://github.com/briefydev/Briefy.git' } };

const write = (dir, pkg) => {
  mkdirSync(join(dir, 'bin'), { recursive: true });
  writeFileSync(join(dir, 'package.json'), `${JSON.stringify(pkg, null, 2)}\n`);
};

/** The command's package: the launcher, the readme and the licence, and the four binaries it may be given. */
const command = (out) => {
  const dir = join(out, 'briefy');
  write(dir, {
    name: COMMAND,
    description: manifest.description,
    ...common,
    type: 'module',
    bin: { briefy: 'bin/briefy.js' },
    files: ['bin', 'README.md', 'LICENSE'],
    // Once installed, the binary takes the launcher's place where the package manager allows (`bin/install.js`,
    // task row 128); where it does not, the launcher is all node runs: it finds the binary and becomes it.
    scripts: { postinstall: 'node bin/install.js' },
    engines: { node: '>=20' },
    optionalDependencies: Object.fromEntries(PLATFORMS.map((p) => [`${SCOPE}/${p}`, manifest.version])),
  });
  for (const file of ['briefy.js', 'install.js']) {
    copyFileSync(join(root, 'bin', file), join(dir, 'bin', file));
    chmodSync(join(dir, 'bin', file), EXECUTABLE);
  }
  copyFileSync(join(root, 'LICENSE'), join(dir, 'LICENSE'));
  writeFileSync(join(dir, 'README.md'), npmReadme());
  return dir;
};

/** Where GitHub serves this repository's files, by ref. */
const RAW = 'https://raw.githubusercontent.com/briefydev/Briefy';

/** The readme as npm's page shows it. npm draws no picture named by a path inside the package (npm/www#272: an SVG by
 *  a relative path showed its title text alone), so each `src` and `srcset` naming a file of the repository names it
 *  on GitHub instead, at the tag this version is released from. The repository's own README keeps its paths, which
 *  GitHub draws from the commit being read. */
const npmReadme = () =>
  readFileSync(join(root, 'README.md'), 'utf8').replace(/\b(src|srcset)="(?![a-z][a-z0-9+.-]*:|#)([^"]+)"/giu, (_, attribute, path) => `${attribute}="${RAW}/v${manifest.version}/${path}"`);

/** One platform's package: its binary at `bin/briefy`, the licence it is under, and the machine it runs on. */
const platformPackage = (out, binary, platform) => {
  const [os, cpu] = platform.split('-');
  const dir = join(out, SCOPE, platform);
  write(dir, {
    name: `${SCOPE}/${platform}`,
    description: `Briefy for ${os} on ${cpu}: bun and the program in one binary`,
    ...common,
    os: [os],
    cpu: [cpu],
    files: ['bin/briefy'],
    // Yarn's plug'n'play keeps a package in its zip unless told: a binary has to be a file on the disk to run.
    preferUnplugged: true,
  });
  copyFileSync(binary, join(dir, 'bin', 'briefy'));
  chmodSync(join(dir, 'bin', 'briefy'), EXECUTABLE);
  // The binary is the whole program, so its licence travels in the same package: `npm pack` listed `bin/briefy` and
  // `package.json` alone (2026-11-16). And a page on npm for whoever lands here: this package has no `bin`, so
  // installed by itself it puts no `briefy` on a PATH. npm packs both whatever `files` says.
  copyFileSync(join(root, 'LICENSE'), join(dir, 'LICENSE'));
  writeFileSync(join(dir, 'README.md'), `# ${SCOPE}/${platform}\n\nThe ${os} ${cpu} binary of Briefy. Install \`${COMMAND}\` instead: it brings the \`briefy\` command and the binary for your machine.\n\n    npm install -g ${COMMAND}\n`);
  return dir;
};

const [out, ...binaries] = process.argv.slice(2);
if (out === undefined || binaries.length === 0) {
  process.stderr.write('usage: node scripts/packages.mjs <out> <binary>:<os>-<arch> ...\n');
  process.exit(2);
}
rmSync(out, { recursive: true, force: true });
const made = [command(out)];
for (const pair of binaries) {
  const at = pair.lastIndexOf(':');
  const [binary, platform] = [pair.slice(0, at), pair.slice(at + 1)];
  if (!PLATFORMS.includes(platform)) {
    process.stderr.write(`no such platform: ${platform} (${PLATFORMS.join(', ')})\n`);
    process.exit(2);
  }
  made.push(platformPackage(out, binary, platform));
}
process.stdout.write(`${made.join('\n')}\n`);
