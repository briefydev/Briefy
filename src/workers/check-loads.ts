// **What a check's program loads**: the modules its files import, however far down, as a commit has them. Imports are
// read by Bun's own parser: relative ones, and those the project's own config leads to one of its files
// (`check-aliases.ts`). A package is the install's, and a path built at run time or another language's import is not seen.
import { randomUUID } from 'node:crypto';
import { posix } from 'node:path';
import { attempt } from '../core/result.js';
import { aliasesIn, type Led } from './check-aliases.js';
import { daemonGit, LISTING_BYTES } from './daemon-git.js';

/** Every path a commit holds, from its top; none where git could not say. */
export const pathsAt = async (cwd: string, ref: string): Promise<ReadonlySet<string>> => {
  const out = await daemonGit(cwd, ['ls-tree', '-r', '-z', '--name-only', '--full-tree', ref], { raw: true, maxBuffer: LISTING_BYTES });
  return new Set(out.ok ? out.value.split('\0').filter((path) => path !== '') : []);
};

/** The text of each of `paths`, all of which `ref` holds, read by one git: a line no file can hold parts them. None
 *  where git could not read them. */
export const textsAt = async (cwd: string, ref: string, paths: readonly string[]): Promise<ReadonlyMap<string, string>> => {
  const asked = paths.filter((path) => !path.includes('\n')), mark = randomUUID();
  if (asked.length === 0) return new Map();
  const out = await daemonGit(cwd, ['cat-file', `--batch=${mark}`], { raw: true, maxBuffer: LISTING_BYTES, input: asked.map((path) => `${ref}:${path}\n`).join('') });
  const texts = out.ok ? out.value.split(`${mark}\n`).slice(1) : [];
  return new Map(texts.length === asked.length ? asked.map((path, at) => [path, texts[at] ?? '']) : []);
};

/** How Bun reads each ending that can import. */
const LOADERS: ReadonlyMap<string, 'ts' | 'tsx' | 'jsx'> = new Map([['.ts', 'ts'], ['.mts', 'ts'], ['.cts', 'ts'], ['.tsx', 'tsx'], ['.js', 'jsx'], ['.mjs', 'jsx'], ['.cjs', 'jsx'], ['.jsx', 'jsx']]);
/** The sources an import's ending may stand for, as TypeScript's NodeNext resolution maps an emitted file to its source. */
const SOURCES: ReadonlyMap<string, readonly string[]> = new Map([['.js', ['.ts', '.tsx']], ['.jsx', ['.tsx']], ['.mjs', ['.mts']], ['.cjs', ['.cts']]]);

/** The files of `held` an imported path may name: as written, its source, or with the ending or index it leaves out. */
const namedIn = (held: ReadonlySet<string>) => (path: string): readonly string[] => {
  const end = posix.extname(path), bare = path.slice(0, path.length - end.length);
  const endings = [...LOADERS.keys(), '.json'];
  return [path, ...(SOURCES.get(end) ?? []).map((source) => bare + source), ...endings.map((ending) => path + ending), ...endings.map((ending) => posix.join(path, `index${ending}`))].filter((p) => held.has(p));
};

const importsOf = (path: string, text: string): readonly string[] => {
  const loader = LOADERS.get(posix.extname(path));
  const read = loader === undefined ? null : attempt(() => new Bun.Transpiler({ loader }).scanImports(text));
  return read?.ok === true ? read.value.map((one) => one.path) : [];
};

/** The most modules read for one check, and the most config files their aliases are read from. */
const READ_MOST = 10_000;

/** What a check's program loads of the files asked about, and `cut`, the most read, where that ended the search. */
export type Loaded = { readonly paths: readonly string[]; readonly cut?: number };

/** **Those of `among` that the files `seeds` takes load as `ref` has them**, a tsconfig those it extends or references, read an import ring at a time until each is found, nothing
 *  more is loaded or `most` were read. */
export const loadedAmong = async (at: { readonly cwd: string; readonly ref: string }, seeds: RegExp, among: readonly string[], most = READ_MOST): Promise<Loaded> => {
  const held = await pathsAt(at.cwd, at.ref), sought = among.filter((path) => held.has(path)), named = namedIn(held);
  const seen = new Set([...held].filter((path) => seeds.test(path)));
  const spent = { cut: false };
  /** Reads files of the commit, `most` in all. */
  const reader = (): ((paths: readonly string[]) => Promise<ReadonlyMap<string, string>>) => {
    let left = most;
    return (paths) => {
      const taken = paths.slice(0, left);
      left -= taken.length;
      if (taken.length < paths.length) spent.cut = true;
      return textsAt(at.cwd, at.ref, taken);
    };
  };
  const modules = reader(), missing = (): boolean => !sought.every((path) => seen.has(path));
  let ring = [...seen], led: Led | undefined;
  while (ring.length > 0 && missing()) {
    const texts = await modules(ring.filter((path) => LOADERS.has(posix.extname(path))));
    const { aliased, leads } = (led ??= await aliasesIn(held, new Set(seen), reader(), named));
    ring = [...new Set([...ring.flatMap(leads), ...[...texts].flatMap(([path, text]) => importsOf(path, text).flatMap((spec) => (spec.startsWith('.') ? named(posix.join(posix.dirname(path), spec)) : aliased(path, spec))))])].filter((path) => !seen.has(path));
    for (const path of ring) seen.add(path);
  }
  return { paths: sought.filter((path) => seen.has(path)), ...(spent.cut && missing() ? { cut: most } : {}) };
};
