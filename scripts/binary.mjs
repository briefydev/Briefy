// The compile behind `scripts/binary.sh` (T13): `cli.ts` and everything it reaches, and Bun's own runtime, into the
// one file named on the command line. Run by bun — `Bun.build` is the CLI's `bun build --compile` with one thing the
// CLI cannot take, a bundler plugin.
//
// The plugin is why this file exists (T13-r). The bundler writes `__dirname` as the build machine's path into the one
// CommonJS scope of `playwright-core/lib/coreBundle.js`, and that scope does `require(join(packageRoot, "package.json"))`
// and `…"browsers.json"` when it runs — two reads of a path only the build machine has, so every copy of the binary
// died on `--version` anywhere else. Here each of those reads becomes the JSON itself, read once at build time.
//
// The extension travels inside too (security pass, 2026-09-25): a binary install has no checkout to build it in, and
// no path beside a module on Bun's embedded filesystem is on any disk — so the binary never found one, and the
// extension could never pair. Both builds, Chrome's and Firefox's, each file's text by its path under `extension/`;
// the daemon writes them under its home (`src/browser/page-scripts.ts unpackExtension`).
// `BRIEFY_TARGET=bun-linux-x64` cross-compiles; unset, the binary is this machine's.
import { readdirSync, readFileSync } from 'node:fs';
import { join, relative } from 'node:path';

const root = join(import.meta.dirname, '..');
const out = process.argv[2] ?? join(root, 'dist', 'briefy');
const target = process.env['BRIEFY_TARGET'];
const version = JSON.parse(readFileSync(join(root, 'package.json'), 'utf8')).version;
const PLAYWRIGHT = join(root, 'node_modules', 'playwright-core');
const CORE_BUNDLE = /playwright-core\/lib\/coreBundle\.js$/;
/** `require(import_pathN.default.join(packageRoot, "<name>.json"))`, as the file spells it. */
const JSON_READ = /require\(import_path\d*\.default\.join\(packageRoot, "([^"]+\.json)"\)\)/g;

const EXTENSION = join(root, 'extension');
/** Every file of the extension's two builds (`scripts/extension.mjs`, run first by `binary.sh`), in base64 for its pictures, by its path under `extension/`. */
const carried = Object.fromEntries(
  ['dist', 'dist-firefox'].flatMap((build) =>
    readdirSync(join(EXTENSION, build), { recursive: true, withFileTypes: true })
      .filter((f) => f.isFile())
      .map((f) => [relative(EXTENSION, join(f.parentPath, f.name)), readFileSync(join(f.parentPath, f.name), 'base64')]),
  ),
);
if (!('dist/manifest.json' in carried)) throw new Error(`no extension build under ${EXTENSION} — \`npm run build:extension\` first`);

/** The two JSON reads of `coreBundle.js` inlined; the file otherwise as it is. */
const inlineJsonReads = {
  name: 'playwright-json-inline',
  setup(build) {
    build.onLoad({ filter: CORE_BUNDLE }, async (args) => {
      const text = await Bun.file(args.path).text();
      const names = [];
      const contents = text.replace(JSON_READ, (_match, name) => {
        names.push(name);
        return JSON.stringify(JSON.parse(readFileSync(join(PLAYWRIGHT, name), 'utf8')));
      });
      if (names.length === 0) throw new Error(`no packageRoot JSON read in ${args.path} — the pattern this build inlines has moved`);
      return { contents, loader: 'js' };
    });
  },
};

const result = await Bun.build({
  // A terminal's interpreter runs on a thread of its own (rooms task row 3), and so do the diff reader, the jobs thread
  // and the checkpoint thread (scale step 1): the module a thread starts on is not imported by anything, so the binary
  // carries it only as an entry of its own (`core/runtime.ts threadOf`).
  entrypoints: [join(root, 'src', 'cli.ts'), join(root, 'src', 'workers', 'vt-thread.ts'), join(root, 'src', 'workers', 'diff-thread.ts'), join(root, 'src', 'harness', 'jobs-thread.ts'), join(root, 'src', 'harness', 'checkpoint-thread.ts'), join(root, 'src', 'workers', 'egress-thread.ts'), join(root, 'src', 'workers', 'spawn-thread.ts')],
  target: 'bun',
  // Each verb's modules in chunks of their own, read when the verb runs (task row 128): as one file, every start
  // parsed all 13 MB — playwright and every SDK — before `cli.ts` read its word, 170 ms of `--version`'s 184.
  splitting: true,
  // Task row 128: optional bytecode trades download size for cold-start parse time.
  bytecode: process.env['BRIEFY_BYTECODE'] === '1',
  format: 'esm',
  // The two modules playwright-core asks for and never uses here — a bidi bridge for the browsers a worker does not
  // drive, and electron — which the bundler would otherwise refuse to build without.
  external: ['chromium-bidi', 'electron'],
  define: { BRIEFY_VERSION: JSON.stringify(version), BRIEFY_BUILT: JSON.stringify(String(Math.floor(Date.now() / 1000))), BRIEFY_EXTENSION: JSON.stringify(JSON.stringify(carried)) },
  // Briefy starts from its own settings: files in the folder it is started in do not configure its runtime.
  compile: { outfile: out, autoloadDotenv: false, autoloadBunfig: false, ...(target === undefined ? {} : { target }) },
  plugins: [inlineJsonReads],
});
if (!result.success) {
  console.error(result.logs.map((l) => String(l)).join('\n'));
  process.exit(1);
}
