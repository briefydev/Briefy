// **What a person's own line reaches past the project**: their tool caches as scratch, and the package registries
// (the owner, 2026-11-30: in the 17-job matrix a pip download, a venv's install and an openpyxl try were each a "run … as you?" card, one saying `NameResolutionError`, where a plain
// agent CLI's auto mode asks for none). A line the dial lets write the project (`tools/shell.ts`) goes out through the
// jail's own proxy (`workers/egress.ts`), told to it as HTTPS_PROXY with a password of its own, and that proxy lets
// these hosts through alone, by name, over https. Any other host is answered 403, which the line's look reads as
// turned away (`shell.ts REFUSED`), and the line asks on its card. Code hosts (github.com) are left out: a tunnel is
// by host, and the proxy cannot tell a package's download there from any other. So is Go's module proxy, which
// fetches whatever host a module's path names (the review of #572). Each line gets a password of its own, forgotten
// when it ends, and a caller with none reaches nothing (`egress.ts EgressRules.strict`).
import { homedir } from 'node:os';
import { join, sep } from 'node:path';
import { paths } from '../core/paths.js';
import { createEgress, EGRESS_RULES, type Egress } from '../workers/egress.js';
import { existing, real } from '../workers/jail-paths.js';
import { headOf, segmentsOf, wordsOf } from './shell-line.js';
import { doorFor } from '../workers/login-mask.js';

/** The public registries, each by its exact host: Python's, JavaScript's, Rust's, Ruby's and Maven's. */
const REGISTRIES: ReadonlySet<string> = new Set([
  'pypi.org', 'files.pythonhosted.org',
  'registry.npmjs.org', 'registry.yarnpkg.com',
  'crates.io', 'static.crates.io', 'index.crates.io',
  'rubygems.org',
  'repo.maven.apache.org',
]);
/** A registry, over https (a CONNECT names no port): never plain http. */
export const onRegistry = (host: string, port?: number): boolean => port === undefined && REGISTRIES.has(host.toLowerCase());

/** The way out a line is given: the proxy's port, what its programs are told, and its end, which forgets its password. */
export type Way = { readonly port: number; readonly env: Readonly<Record<string, string>>; readonly done: () => void };

let proxy: Egress | null = null;
/** The lines out now, by the user each was told. */
const open = new Set<string>();
let lines = 0;

/** **A way out for one line**: the registries' proxy, made once and kept for the daemon's life (it never holds the daemon
 *  open), with a user and password of this line's own — or null where it could not listen: the line then reaches
 *  localhost alone, as before. */
export const registryWay = async (): Promise<Way | null> => {
  // The door is read at each request, so a test answers as a registry in place of the network.
  proxy ??= createEgress(({ host, workerId, port }) => Promise.resolve(open.has(workerId) && onRegistry(host, port)), (host, who) => doorFor(host, who), { ...EGRESS_RULES, strict: true });
  const way = proxy;
  const port = await (way.listening?.() ?? Promise.resolve(way.port())).catch(() => 0);
  if (port <= 0) return null;
  lines += 1;
  const user = `line-${String(lines)}`;
  open.add(user);
  return { port, env: way.env(user), done: () => { open.delete(user); way.release?.(user); } };
};

/** **A line that publishes asks, on every dial** (the review of #572): a package pushed to a registry, a crate yanked, a
 *  release made — the registries' way out is for fetching, never for sending what the person has not seen go. */
const PUBLISH: Readonly<Record<string, RegExp>> = {
  npm: /^publish$/u, pnpm: /^publish$/u, yarn: /^(?:publish|npm)$/u, bun: /^publish$/u,
  cargo: /^(?:publish|yank)$/u, gem: /^(?:push|yank)$/u, twine: /^upload$/u, poetry: /^publish$/u, uv: /^publish$/u, gh: /^release$/u,
};
const PYTHON = /^python(?:\d+(?:\.\d+)?)?$/u;
/** **Go's modules ask too**: its proxy fetches whatever host a module's path names, so it has no way out here. */
const GO_FETCH = /^(?:get|install|mod)$/u;
const firstArg = (rest: readonly string[]): string => rest.find((w) => !w.startsWith('-')) ?? '';
export const sends = (command: string): string | undefined => segmentsOf(command).map((one) => {
  const words = wordsOf(one).filter((w) => !/^\w+=/u.test(w));
  const head = headOf(words);
  const rest = words.slice(1);
  if (PYTHON.test(head) && rest[0] === '-m' && rest[1] === 'twine') return 'twine';
  if (head === 'go' && GO_FETCH.test(firstArg(rest))) return 'go';
  return PUBLISH[head]?.test(firstArg(rest)) === true ? head : undefined;
}).find((head) => head !== undefined);

/** **The person's scratch past the project** (the owner, 2026-11-30: 14 of 19 cards in the 17-job matrix were a temp
 *  build folder, a pip download or a venv): the package managers' own download caches, beside the system temp folders
 *  every jail writes (`jail.ts scratchDirs`). Written by a line the dial lets write the project, with no snapshot: what is
 *  there is a cache, rebuilt by the tool that keeps it. Only these (the review of #572): never a cache folder whole, a
 *  tool's installs (pipx, uv's tools and Pythons), a virtualenv home — a venv belongs in the project or in temp — a build
 *  cache, a browser's or the system's. Never a cache that holds Briefy's own home. Only those that are there: bubblewrap
 *  opens the folder above a missing one. */
const CACHES: readonly string[] = ['Library/Caches/pip', 'Library/Caches/pypoetry/Cache', 'Library/Caches/Yarn', 'Library/Caches/pnpm', '.cache/pip', '.cache/uv', '.npm/_cacache', '.bun/install/cache', '.cargo/registry/cache', '.cargo/registry/index', 'go/pkg/mod/cache/download'];
export const toolCaches = (home: string = homedir()): readonly string[] => {
  const briefy = real(paths.home);
  return existing(CACHES.map((c) => join(home, c))).filter((c) => !`${briefy}${sep}`.startsWith(`${real(c)}${sep}`));
};
