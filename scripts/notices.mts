// `bun scripts/notices.mts <file>` — the licences of what the binary carries, written to <file>: the release's
// `THIRD-PARTY-NOTICES.txt` (`.github/workflows/release.yml`). `scripts/binary.mjs` compiles `cli.ts` and everything
// it reaches into one file, so the manifest's runtime dependencies travel inside it with their own dependencies, and
// most of their licences ask that their text goes wherever a copy goes. A binary has no folder to keep them in, so
// the file goes on the release beside it.
//
// What is listed is read, never named here: the manifest's `dependencies`, less the modules the compile leaves
// outside (`external` in `scripts/binary.mjs`, read from its text), then each one's own `dependencies`, found under
// `node_modules` as node finds them. Optional dependencies are not walked — they are the SDKs' native programs, one
// per platform, which the compile does not embed — nor peers, which the bundle reaches only where the manifest
// names them itself. A package's licence texts are its LICENSE, LICENCE, COPYING and NOTICE files wherever they sit
// in it, and the `<bundle>.LICENSE` files it keeps beside a bundle that inlines other packages (playwright-core's way).
//
// Nothing here judges a licence: the file says what each package says of itself.
import { existsSync, mkdirSync, readdirSync, readFileSync, statSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve, sep } from 'node:path';
import { fileURLToPath } from 'node:url';

/** One licence file of a package: its path inside the package, and what it says. */
type LicenceText = { readonly file: string; readonly text: string };

/** One package the binary carries, as the file lists it. */
export type Carried = { readonly name: string; readonly version: string; readonly licence: string; readonly texts: readonly LicenceText[] };

type Manifest = Pick<Carried, 'name' | 'version' | 'licence'> & { readonly needs: readonly string[] };

/** A licence file by its name: the four usual names with any ending, a third-party list, or a bundle's sidecar. */
const LICENCE_FILE = /^(?:licen[sc]e|copying|notice|third-?party-?notices)(?:[-._].*)?$|\.licen[sc]e(?:\.txt)?$/iu;
/** A module that happens to be called `license.js` is code, not a licence. */
const CODE = /\.(?:[cm]?[jt]sx?|json|map)$/iu;
const RULE = '='.repeat(80);

const isRecord = (value: unknown): value is Record<string, unknown> => typeof value === 'object' && value !== null;
/** By code unit, so the order is the same on every machine and runtime. */
const order = (a: string, b: string): number => (a < b ? -1 : a > b ? 1 : 0);

/** The modules the compile leaves outside the binary: the `external` list of `scripts/binary.mjs`, read from its text. */
export const externalsOf = (compile: string): readonly string[] => {
  const list = /\bexternal: \[([^\]]*)\]/u.exec(compile)?.[1];
  if (list === undefined) throw new Error('no `external: [...]` list in the compile script: what this reads has moved');
  return [...list.matchAll(/'([^']+)'/gu)].flatMap((m) => (m[1] === undefined ? [] : [m[1]]));
};

/** The licence a manifest names: the `license` string, or the older `{ type }` and `licenses: [...]` forms. */
const licenceOf = (manifest: Record<string, unknown>): string => {
  const named = (value: unknown): readonly string[] =>
    typeof value === 'string' ? [value] : isRecord(value) && typeof value['type'] === 'string' ? [value['type']] : [];
  const older: unknown = manifest['licenses'];
  const all = [...named(manifest['license']), ...(Array.isArray(older) ? older.flatMap(named) : [])];
  return all.length === 0 ? 'none named' : all.join(', ');
};

const manifestOf = (dir: string): Manifest => {
  const read: unknown = JSON.parse(readFileSync(join(dir, 'package.json'), 'utf8'));
  if (!isRecord(read) || typeof read['name'] !== 'string' || typeof read['version'] !== 'string') throw new Error(`${dir}: its package.json names no package or no version`);
  const needs = read['dependencies'];
  return { name: read['name'], version: read['version'], licence: licenceOf(read), needs: isRecord(needs) ? Object.keys(needs) : [] };
};

/** Every licence file of the package in `dir`, the top folder's first; a package nested under it is its own. */
const textsOf = (dir: string): readonly LicenceText[] =>
  readdirSync(dir, { recursive: true, encoding: 'utf8' })
    .map((path) => path.split(sep))
    .filter((parts) => !parts.includes('node_modules') && LICENCE_FILE.test(parts.at(-1) ?? '') && !CODE.test(parts.at(-1) ?? ''))
    .filter((parts) => statSync(join(dir, ...parts)).isFile())
    .sort((a, b) => a.length - b.length || order(a.join('/'), b.join('/')))
    .map((parts) => ({ file: parts.join('/'), text: readFileSync(join(dir, ...parts), 'utf8').replace(/^﻿/u, '').replace(/\r\n?/gu, '\n').trimEnd() }));

/** Where `name` is installed for the package in `from`, as node looks: that folder's `node_modules`, then each one above it. */
const installed = (root: string, from: string, name: string): string | null => {
  for (let dir = from; ; dir = dirname(dir)) {
    const found = join(dir, 'node_modules', name);
    if (existsSync(join(found, 'package.json'))) return found;
    if (dir === root || dir === dirname(dir)) return null;
  }
};

/** Every package the binary carries: `roots` and all they depend on, each folder read once, less the `external` ones.
 *  One line per name and version, by name. A dependency that is not installed stops it: the file would be short. */
export const carried = (root: string, o: { readonly roots: readonly string[]; readonly external: readonly string[] }): readonly Carried[] => {
  const seen = new Map<string, Carried>();
  const queue = o.roots.map((name) => ({ name, from: root, by: 'the manifest' }));
  for (let next = queue.shift(); next !== undefined; next = queue.shift()) {
    if (o.external.includes(next.name)) continue;
    const dir = installed(root, next.from, next.name);
    if (dir === null) throw new Error(`${next.name}, which ${next.by} depends on, is not installed under ${root}: \`npm ci\` first`);
    if (seen.has(dir)) continue;
    const { needs, ...said } = manifestOf(dir);
    seen.set(dir, { ...said, texts: textsOf(dir) });
    queue.push(...needs.map((name) => ({ name, from: dir, by: said.name })));
  }
  const once = new Map([...seen.values()].map((p): [string, Carried] => [`${p.name}@${p.version}`, p]));
  return [...once.values()].sort((a, b) => order(a.name, b.name) || order(a.version, b.version));
};

const entry = (p: Carried): string =>
  [RULE, `${p.name} ${p.version}`, `Licence: ${p.licence}`, RULE, '',
    p.texts.length === 0 ? 'No licence text was found in this package.' : p.texts.map((t) => `[${t.file}]\n\n${t.text}`).join('\n\n'), ''].join('\n');

/** The file whole: what it is, the runtime's line, the line about the vendors, then the packages as given.
 *  `bun` is the version of the Bun that wrote it — the one the release compiles with — or null under another runtime. */
export const noticesText = (packages: readonly Carried[], bun: string | null, files: readonly Carried[] = []): string =>
  [
    'THIRD-PARTY NOTICES',
    '',
    `The Briefy binary carries code from other projects: the Bun runtime it runs on, and the ${String(packages.length)} npm packages listed below by name. ` +
      'Each is listed with its version, the licence its own package.json names, and the text of every licence file it ships; where a package ships none, that is said. ' +
      'This file is written when a release is built, from the packages that release was built with.' +
      (files.length === 0 ? '' : ' After them: files of other projects that Briefy carries in its own source.'),
    '',
    `Runtime: Bun${bun === null ? '' : ` ${bun}`} (https://bun.sh). Its licence, and those of the projects Bun itself embeds, are in the LICENSE file at its project, https://github.com/oven-sh/bun; that text is not copied here.`,
    'Briefy is not affiliated with the vendors whose tools it runs, and their names and marks belong to their owners.',
    '',
    ...packages.map(entry),
    ...files.map(entry),
  ].join('\n');

/** **Files of other projects that Briefy's own source carries**, each a folder with its LICENSE beside what it holds:
 *  they are in the binary and in no package, so the walk of `node_modules` never meets them. Today, the brand icon
 *  images. A folder whose LICENSE is gone is an error: its notice would be silently dropped. */
const CARRIED_FILES: readonly { readonly dir: string; readonly name: string; readonly licence: string }[] = [
  { dir: 'src/providers/logos', name: 'Brand icon images (src/providers/logos)', licence: 'MIT' },
];
export const carriedFiles = (root: string): readonly Carried[] =>
  CARRIED_FILES.map((f) => ({ name: f.name, version: '', licence: f.licence, texts: [{ file: `${f.dir}/LICENSE`, text: readFileSync(join(root, f.dir, 'LICENSE'), 'utf8').trimEnd() }] }));

const main = (out: string | undefined): void => {
  if (out === undefined) throw new Error('usage: bun scripts/notices.mts <file>');
  const root = join(import.meta.dirname, '..');
  const packages = carried(root, { roots: manifestOf(root).needs, external: externalsOf(readFileSync(join(root, 'scripts', 'binary.mjs'), 'utf8')) });
  mkdirSync(dirname(resolve(out)), { recursive: true });
  writeFileSync(out, noticesText(packages, process.versions['bun'] ?? null, carriedFiles(root)));
  const bare = packages.filter((p) => p.texts.length === 0).map((p) => p.name);
  console.log(`notices: ${String(packages.length)} packages in ${out}${bare.length === 0 ? '' : `; no licence text in ${bare.join(', ')}`}`);
};

if (process.argv[1] !== undefined && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  try {
    main(process.argv[2]);
  } catch (error: unknown) {
    console.error(`notices: ${error instanceof Error ? error.message : String(error)}`);
    process.exitCode = 1;
  }
}
