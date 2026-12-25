// **What an import that is no relative path names**, as a commit's own config has it: a tsconfig's `paths` and `baseUrl`,
// a manifest's `imports`, and a workspace's package by its name. Read from text alone. Bun's own resolver reads only a
// disk, asks the registry for a name it does not find there, and follows neither a list of `extends` nor a package's.
// Where a manifest gives a target per condition, each but the types' is taken: which one holds is the runtime's to say.
import { isBuiltin } from 'node:module';
import { posix } from 'node:path';
import { attempt } from '../core/result.js';
import { isObject } from '../core/schema.js';
import { jsoncOf } from './jsonc.js';

const MANIFEST = 'package.json', PNPM = 'pnpm-workspace.yaml';
/** The config an importing file is under: the nearest folder's, the first of these it holds. */
const TSCONFIGS: readonly string[] = ['tsconfig.json', 'jsconfig.json'];
/** What a tsconfig writes for the folder of the config that extends it. */
const CONFIG_DIR = '${configDir}';
/** A path a tsconfig writes, from `dir`, or from the folder of `leaf` where it says so. */
const placed = (leaf: string, dir: string, path: string): string => (path.startsWith(CONFIG_DIR) ? posix.join(posix.dirname(leaf), path.slice(CONFIG_DIR.length)) : posix.join(dir, path));

type Fields = Readonly<Record<string, unknown>>;
const fieldsOf = (value: unknown): Fields => (isObject(value) ? value : {});
const listOf = (value: unknown): readonly unknown[] => (Array.isArray(value) ? value : [value]);
const wordsOf = (value: unknown): readonly string[] => listOf(value).filter((one) => typeof one === 'string');
/** A config's fields: none where it does not parse. */
const configOf = (path: string, text: string): Fields => {
  const read = attempt(() => (posix.basename(path) === PNPM ? Bun.YAML.parse(text) : jsoncOf(text)));
  return read.ok ? fieldsOf(read.value) : {};
};

/** What `map` gives for `name` — under the name itself, else under the pattern with the most before its `*` — with what
 *  the `*` stands for put in. */
const targetsFor = (map: Fields, name: string): readonly string[] => {
  const patterns = Object.keys(map).flatMap((key) => {
    const [before = '', after] = key.split('*');
    return after !== undefined && name.length >= before.length + after.length && name.startsWith(before) && name.endsWith(after) ? [{ key, before, star: name.slice(before.length, name.length - after.length) }] : [];
  });
  const best = Object.hasOwn(map, name) ? { key: name, star: '*' } : patterns.sort((a, b) => b.before.length - a.before.length || b.key.length - a.key.length)[0];
  return best === undefined ? [] : targetsOf(map[best.key]).map((target) => target.replaceAll('*', () => best.star));
};
const targetsOf = (value: unknown): readonly string[] => {
  if (typeof value === 'string') return [value];
  return Array.isArray(value) ? value.flatMap(targetsOf) : Object.entries(fieldsOf(value)).flatMap(([condition, target]) => (condition === 'types' ? [] : targetsOf(target)));
};

/** The nearest file named one of `names` in the folder of `from` or above it. */
const nearest = (from: string, names: readonly string[], held: ReadonlySet<string>): string | undefined => {
  const dir = posix.dirname(from), found = names.map((name) => posix.join(dir, name)).find((path) => held.has(path));
  return found ?? (dir === '.' ? undefined : nearest(dir, names, held));
};

/** The folder of each workspace package by its name, of those the globs of a manifest's `workspaces` or of
 *  `pnpm-workspace.yaml` take: a manifest outside them, such as a fixture's, is no package an import can name. */
const packagesOf = (configs: ReadonlyMap<string, Fields>): ReadonlyMap<string, string> => {
  const manifests = [...configs].flatMap(([path, { name }]) => (posix.basename(path) === MANIFEST && typeof name === 'string' ? [{ name, dir: posix.dirname(path) }] : []));
  return new Map([...configs].flatMap(([path, config]) => {
    const globs = wordsOf(posix.basename(path) === PNPM ? config['packages'] : isObject(config['workspaces']) ? config['workspaces']['packages'] : config['workspaces']);
    if (globs.length === 0) return [];
    const root = posix.resolve('/', posix.dirname(path));
    const takes = (dir: string, glob: string): boolean => posix.matchesGlob(posix.resolve('/', dir), posix.join(root, posix.resolve('/', glob)));
    return manifests.filter(({ dir }) => globs.some((glob) => !glob.startsWith('!') && takes(dir, glob)) && !globs.some((glob) => glob.startsWith('!') && takes(dir, glob.slice(1)))).map(({ name, dir }): [string, string] => [name, dir]);
  }));
};

/** A package import as the package it names and the path in it, '' for the package itself. */
const packageIn = (spec: string): { readonly name: string; readonly rest: string } => {
  const end = spec.indexOf('/', spec.startsWith('@') ? spec.indexOf('/') + 1 : 0);
  return end < 0 ? { name: spec, rest: '' } : { name: spec.slice(0, end), rest: spec.slice(end + 1) };
};
/** The paths, from its folder, that a package gives for `rest`: what its `exports` say, or without them the path itself,
 *  and for the package itself its `main`, then its index. */
const entriesOf = ({ exports, main }: Fields, rest: string): readonly string[] => {
  if (exports === undefined) return rest === '' ? [...(typeof main === 'string' ? [main] : []), 'index'] : [rest];
  const map = isObject(exports) && Object.keys(exports).every((key) => key.startsWith('.')) ? exports : { '.': exports };
  return targetsFor(map, rest === '' ? '.' : `./${rest}`);
};

/** The files an import that is no relative path names, none for one that is an install's, a built-in or not found. */
type Aliased = (from: string, spec: string) => readonly string[];
/** A commit's own config as it leads from a file to others: `aliased`, an import's; `leads`, those a tsconfig extends or
 *  references. */
export type Led = { readonly aliased: Aliased; readonly leads: (path: string) => readonly string[] };

/** **The aliases of a commit that holds `held`**, its tsconfigs of other names among `configured`: `texts` reads its
 *  files, and `named` says which of them a path without its ending may be. */
export const aliasesIn = async (held: ReadonlySet<string>, configured: ReadonlySet<string>, texts: (paths: readonly string[]) => Promise<ReadonlyMap<string, string>>, named: (path: string) => readonly string[]): Promise<Led> => {
  const configs = new Map<string, Fields>();
  const read = async (paths: readonly string[]): Promise<void> => { for (const [path, text] of await texts(paths)) configs.set(path, configOf(path, text)); };
  const names = new Set([MANIFEST, PNPM, ...TSCONFIGS]);
  await read([...held].filter((path) => names.has(posix.basename(path)) || (configured.has(path) && posix.extname(path) === '.json')));
  const packages = packagesOf(configs);

  const configAt = (at: string): readonly string[] => [at, `${at}.json`, posix.join(at, 'tsconfig.json')].filter((one) => held.has(one)).slice(0, 1);
  /** The configs one extends, the last the strongest: a path from it, or one in a workspace package. */
  const extendedBy = (path: string): readonly string[] => wordsOf(configs.get(path)?.['extends']).flatMap((spec) => {
    const { name, rest } = packageIn(spec), dir = packages.get(name);
    const at = spec.startsWith('.') ? posix.join(posix.dirname(path), spec) : dir === undefined ? undefined : posix.join(dir, rest);
    return at === undefined ? [] : configAt(at);
  });
  const leads = (path: string): readonly string[] => [...extendedBy(path), ...listOf(configs.get(path)?.['references']).flatMap((one) => wordsOf(fieldsOf(one)['path'])).flatMap((to) => configAt(posix.join(posix.dirname(path), to)))];
  const asked = new Set(configs.keys());
  for (let ring = [...asked]; ring.length > 0;) {
    ring = [...new Set(ring.flatMap(leads))].filter((path) => !asked.has(path));
    for (const path of ring) asked.add(path);
    await read(ring);
  }

  /** A config and those it inherits from, the strongest first, each once. */
  const lineageOf = (path: string, met = new Set<string>()): readonly string[] => {
    if (met.has(path)) return [];
    met.add(path);
    return [path, ...extendedBy(path).toReversed().flatMap((above) => lineageOf(above, met))];
  };
  /** Where a config's `baseUrl` and `paths` lead, each its own or else the strongest it inherits, from the folder of the
   *  config that writes it. */
  const mappingOf = (leaf: string): { readonly base?: string; readonly paths: Fields; readonly from: string } => {
    const written = lineageOf(leaf).map((path) => ({ dir: posix.dirname(path), options: fieldsOf(configs.get(path)?.['compilerOptions']) }));
    const [base] = written.flatMap(({ dir, options: { baseUrl } }) => (typeof baseUrl === 'string' ? [placed(leaf, dir, baseUrl)] : []));
    const pathed = written.find(({ options }) => isObject(options['paths']));
    return { ...(base === undefined ? {} : { base }), paths: fieldsOf(pathed?.options['paths']), from: base ?? pathed?.dir ?? '.' };
  };
  const mappings = new Map<string, ReturnType<typeof mappingOf>>();
  const mapped: Aliased = (from, spec) => {
    const config = nearest(from, TSCONFIGS, held);
    if (config === undefined) return [];
    const mapping = mappings.get(config) ?? mappingOf(config);
    mappings.set(config, mapping);
    const { base, paths } = mapping, at = targetsFor(paths, spec).map((target) => placed(config, mapping.from, target));
    return [...at, ...(base === undefined ? [] : [posix.join(base, spec)])].map(named).find((files) => files.length > 0) ?? [];
  };

  /** A package's own files for `spec`. One that has `exports` may import itself by name too. */
  const packaged: Aliased = (from, spec) => {
    const { name, rest } = packageIn(spec), above = nearest(from, [MANIFEST], held), self = above === undefined ? undefined : configs.get(above);
    const dir = above !== undefined && self?.['name'] === name && self['exports'] !== undefined ? posix.dirname(above) : packages.get(name);
    if (dir === undefined) return [];
    const manifest = configs.get(posix.join(dir, MANIFEST)) ?? {}, found = entriesOf(manifest, rest).map((path) => named(posix.join(dir, path)));
    return manifest['exports'] === undefined ? found.find((files) => files.length > 0) ?? [] : found.flat();
  };
  const imported: Aliased = (from, spec) => {
    const manifest = nearest(from, [MANIFEST], held);
    return manifest === undefined ? [] : targetsFor(fieldsOf(configs.get(manifest)?.['imports']), spec).flatMap((target) => (target.startsWith('.') ? named(posix.join(posix.dirname(manifest), target)) : packaged(from, target)));
  };
  const aliased: Aliased = (from, spec) => {
    if (isBuiltin(spec)) return [];
    const files = mapped(from, spec);
    return files.length > 0 ? files : spec.startsWith('#') ? imported(from, spec) : packaged(from, spec);
  };
  return { aliased, leads };
};
