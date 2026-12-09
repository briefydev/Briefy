// The repo's reference graph at one tree (task row 52, `repo-map.ts`): every TS and JS file the tree holds, the names
// each exports, and an edge for each name one file takes from another — weighted as aider weights a reference, by the
// square root of how often the file uses it, "so high freq (low value) mentions don't dominate" (`repomap.py`
// get_ranked_tags, Aider-AI/aider at 5dc9490b). Where aider joins two files by a name alone, an edge here is an import
// resolved to its file, so a `run` in one module is never a reference to every other module's `run`.
//
// Read from git at the task's base — never from a checkout a person or a worker may have changed — and kept by the
// tree's hash, so the next brief on the same tree pays nothing. All of a tree's scripts arrive in one `cat-file
// --batch`: this repo's 1,718 files, 13 MB, are listed, read and scanned in well under a second (2026-10-03).
import { execFile, spawn } from 'node:child_process';
import { posix } from 'node:path';
import { promisify } from 'node:util';
import { tryCatch } from '../core/result.js';
import { scanSource, type Scanned } from './repo-map-scan.js';

const run = promisify(execFile);

/** One name a file takes from another; `from` and `to` are the two files' places in `files`. */
export type Reference = { readonly from: number; readonly to: number; readonly name: string; readonly weight: number };
export type Graph = { readonly files: readonly string[]; readonly exports: readonly (readonly string[])[]; readonly refs: readonly Reference[] };

/** A TS or JS path, as `cases.ts` reads one. Every other language is left out of the map. */
const SCRIPT = /\.[cm]?[jt]sx?$/u;
/** A big tree's listing is megabytes (`spec-paths.ts`). */
const LIST_BYTES = 67_108_864;
/** A script past this was generated or bundled, not written: it is not read. */
const FILE_BYTES = 262_144;
/** What a tree's scripts may hold in all, read in one go — this repo's 1,718 held 13 MB (2026-10-03). Past it the tree
 *  gets no map, rather than a map of whichever files came first. */
const TREE_BYTES = 33_554_432;
/** Trees whose graph is kept, the newest. */
const TREES = 4;
const NEWLINE = 10;

type Blob = { readonly path: string; readonly id: string; readonly bytes: number };

/** The tree a commit holds, or null where git cannot say. */
const treeOf = async (repo: string, base: string): Promise<string | null> => {
  const r = await tryCatch(() => run('git', ['-C', repo, 'rev-parse', '--verify', '--quiet', `${base}^{tree}`]));
  return r.ok ? r.value.stdout.trim() : null;
};

/** One `ls-tree -r -l` entry, `<mode> <type> <id> <size>\t<path>`: a script small enough to have been written. */
const blobOf = (entry: string): Blob | null => {
  const tab = entry.indexOf('\t');
  const [, type, id = '', size = ''] = entry.slice(0, Math.max(tab, 0)).split(/\s+/u);
  const path = entry.slice(tab + 1);
  const bytes = Number(size);
  return tab > 0 && type === 'blob' && SCRIPT.test(path) && bytes <= FILE_BYTES ? { path, id, bytes } : null;
};

const scriptsOf = async (repo: string, tree: string): Promise<readonly Blob[] | null> => {
  const r = await tryCatch(() => run('git', ['-C', repo, 'ls-tree', '-r', '-l', '-z', tree], { maxBuffer: LIST_BYTES }));
  return r.ok ? r.value.stdout.split('\0').flatMap((e) => blobOf(e) ?? []) : null;
};

/** The objects' bytes from one `cat-file --batch`, in the order asked, or null where git could not give them. */
const catted = (repo: string, ids: readonly string[]): Promise<Buffer | null> =>
  new Promise((resolve) => {
    const child = spawn('git', ['-C', repo, 'cat-file', '--batch'], { stdio: ['pipe', 'pipe', 'ignore'] });
    const chunks: Buffer[] = [];
    child.stdout.on('data', (chunk: Buffer) => {
      chunks.push(chunk);
    });
    child.on('error', () => {
      resolve(null);
    });
    child.on('close', (code) => {
      resolve(code === 0 ? Buffer.concat(chunks) : null);
    });
    child.stdin.on('error', () => undefined);
    child.stdin.end(`${ids.join('\n')}\n`);
  });

/** Each object of a batch, scanned: `<id> blob <size>\n<bytes>\n`, or `<id> missing\n`, which scans as nothing. */
const scannedOf = (out: Buffer): readonly Scanned[] => {
  const scanned: Scanned[] = [];
  let at = 0;
  while (at < out.length) {
    const nl = out.indexOf(NEWLINE, at);
    if (nl < 0) break;
    const [, type, size] = out.toString('latin1', at, nl).split(' ');
    const bytes = type === 'blob' ? Number(size) : 0;
    scanned.push(scanSource(out.toString('utf8', nl + 1, nl + 1 + bytes)));
    at = type === 'blob' ? nl + 1 + bytes + 1 : nl + 1;
  }
  return scanned;
};

const EXTENSIONS: readonly string[] = ['.ts', '.tsx', '.mts', '.cts', '.js', '.jsx', '.mjs', '.cjs'];
const JS_EXTENSION = /\.[cm]?jsx?$/u;

/** The file a relative specifier names, as NodeNext reads one — `./a.js` is `a.ts` in the sources, `./a` may be
 *  `a/index.ts` — or undefined: a package, a path alias, a file this tree has not got. */
const resolved = (known: ReadonlyMap<string, number>, importer: string, spec: string): number | undefined => {
  if (!spec.startsWith('.')) return undefined;
  const path = posix.join(posix.dirname(importer), spec);
  const stem = path.replace(JS_EXTENSION, '');
  const candidates = [path, ...EXTENSIONS.map((e) => `${stem}${e}`), ...EXTENSIONS.map((e) => `${path}/index${e}`)];
  return candidates.map((c) => known.get(c)).find((at) => at !== undefined);
};

const joined = (files: readonly string[], scans: readonly Scanned[]): Graph => {
  const known = new Map(files.map((f, i) => [f, i]));
  const refs = scans.flatMap((s, from) =>
    s.refs.flatMap((ref) => {
      const to = resolved(known, files[from] ?? '', ref.from);
      return to === undefined || to === from ? [] : ref.names.map((n) => ({ from, to, name: n.name, weight: Math.sqrt(Math.max(n.uses, 1)) }));
    }),
  );
  return { files, exports: scans.map((s) => s.exports), refs };
};

/** One tree's graph, or null where git cannot read it or its scripts hold more than `TREE_BYTES`. */
const read = async (repo: string, tree: string): Promise<Graph | null> => {
  const blobs = await scriptsOf(repo, tree);
  if (blobs === null || blobs.reduce((n, b) => n + b.bytes, 0) > TREE_BYTES) return null;
  const out = blobs.length === 0 ? Buffer.alloc(0) : await catted(repo, blobs.map((b) => b.id));
  const scans = out === null ? [] : scannedOf(out);
  return scans.length === blobs.length ? joined(blobs.map((b) => b.path), scans) : null;
};

/** Each tree's graph by its hash, the newest last — a read still in flight too, so two briefs on one tree read it once. */
const graphs = new Map<string, Promise<Graph | null>>();

/** The graph of the tree `base` holds in `repo`, read once a tree. One that could not be read is not kept. */
export const graphAt = async (repo: string, base: string): Promise<Graph | null> => {
  const tree = await treeOf(repo, base);
  if (tree === null) return null;
  const kept = graphs.get(tree) ?? read(repo, tree);
  graphs.delete(tree);
  graphs.set(tree, kept);
  for (const old of graphs.keys()) if (graphs.size > TREES) graphs.delete(old);
  const graph = await kept;
  if (graph === null) graphs.delete(tree);
  return graph;
};
