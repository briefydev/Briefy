// The project card writes itself (pain 3, R14): a repo scan proposes facts with provenance "scan"; the next
// scan replaces them, so the card is never stale and nobody types "this is a TypeScript monorepo" again.
import { readFile } from 'node:fs/promises';
import { basename, extname, join } from 'node:path';
import { MEMORY } from '../core/budgets.js';
import { tryCatch } from '../core/result.js';
import { walkFiles } from '../core/walk.js';
import { normalise, type Curator } from './curator.js';
import { DEPENDENCIES, DEV_TOOLING, NPM_SCRIPTS } from './scan-facts.js';
import { saidHere } from './store-memories.js';
import type { Store } from './store.js';

const SKIP: ReadonlySet<string> = new Set(['node_modules', '.git', 'dist', 'build', 'coverage', 'target', '.next', 'vendor']);
const MAX_DEPTH = 3;
const TOP_LANGUAGES = 3;
const TOP_DEPS = 12;
const SCRIPTS = ['test', 'lint', 'build', 'dev', 'typecheck'] as const;
const MANIFESTS: readonly (readonly [string, string])[] = [
  ['pyproject.toml', 'Python project (pyproject.toml)'],
  ['requirements.txt', 'Python project (requirements.txt)'],
  ['Cargo.toml', 'Rust crate (Cargo.toml)'],
  ['go.mod', 'Go module (go.mod)'],
  ['pom.xml', 'Java/Maven project (pom.xml)'],
  ['Gemfile', 'Ruby project (Gemfile)'],
];

const fit = (text: string): string => text.replace(/\s+/gu, ' ').trim().slice(0, MEMORY.cardFactChars);

const readJson = async (path: string): Promise<Record<string, unknown> | null> => {
  const r = await tryCatch(async (): Promise<unknown> => JSON.parse(await readFile(path, 'utf8')));
  return r.ok && typeof r.value === 'object' && r.value !== null && !Array.isArray(r.value) ? Object.fromEntries(Object.entries(r.value)) : null;
};

const exists = async (path: string): Promise<boolean> => (await tryCatch(() => readFile(path))).ok;

const record = (v: unknown): Record<string, unknown> => (typeof v === 'object' && v !== null && !Array.isArray(v) ? Object.fromEntries(Object.entries(v)) : {});

const packageFacts = (pkg: Record<string, unknown>): string[] => {
  const facts: string[] = [];
  const name = typeof pkg['name'] === 'string' ? pkg['name'] : '';
  const description = typeof pkg['description'] === 'string' ? pkg['description'] : '';
  if (name !== '') facts.push(`package ${name}${description === '' ? '' : `: ${description}`}${pkg['type'] === 'module' ? ' (ESM)' : ''}`);
  const scripts = record(pkg['scripts']);
  const known = SCRIPTS.filter((k) => typeof scripts[k] === 'string').map((k) => `${k}=\`${String(scripts[k])}\``);
  if (known.length > 0) facts.push(`${NPM_SCRIPTS}${known.join(' ')}`);
  const deps = Object.keys(record(pkg['dependencies']));
  if (deps.length > 0) facts.push(`${DEPENDENCIES}${deps.slice(0, TOP_DEPS).join(', ')}${deps.length > TOP_DEPS ? ` (+${String(deps.length - TOP_DEPS)})` : ''}`);
  const dev = Object.keys(record(pkg['devDependencies']));
  if (dev.length > 0) facts.push(`${DEV_TOOLING}${dev.slice(0, TOP_DEPS).join(', ')}`);
  return facts;
};

const readmeFacts = async (cwd: string): Promise<string[]> => {
  const r = await tryCatch(() => readFile(join(cwd, 'README.md'), 'utf8'));
  if (!r.ok) return [];
  const lines = r.value.split('\n').map((l) => l.trim()).filter((l) => l !== '' && !l.startsWith('!['));
  const title = lines.find((l) => l.startsWith('#'))?.replace(/^#+\s*/u, '') ?? '';
  const para = lines.find((l) => !l.startsWith('#') && !l.startsWith('<') && !l.startsWith('[')) ?? '';
  return [title === '' ? [] : [`README: ${title}`], para === '' ? [] : [`README says: ${para}`]].flat();
};

const FILE_LIMIT = 5000;

/** Extension counts three levels deep and the top-level directories, skipping generated trees. */
const treeFacts = async (cwd: string): Promise<string[]> => {
  const counts = new Map<string, number>();
  const dirs: string[] = [];
  await walkFiles(cwd, { skip: SKIP, maxDepth: MAX_DEPTH, limit: FILE_LIMIT }, (e) => {
    if (e.isDirectory && e.depth === 0) dirs.push(e.name);
    const ext = e.isDirectory ? '' : extname(e.name).slice(1);
    if (ext !== '') counts.set(ext, (counts.get(ext) ?? 0) + 1);
  });
  const top = [...counts.entries()].sort((a, b) => b[1] - a[1]).slice(0, TOP_LANGUAGES);
  return [dirs.length === 0 ? [] : [`top-level dirs: ${dirs.sort().join(', ')}`], top.length === 0 ? [] : [`files by type: ${top.map(([ext, n]) => `${ext} ${String(n)}`).join(', ')}`]].flat();
};

const toolingFacts = async (cwd: string): Promise<string[]> => {
  const facts: string[] = [];
  for (const [file, fact] of MANIFESTS) if (await exists(join(cwd, file))) facts.push(fact);
  const tsconfig = await readJson(join(cwd, 'tsconfig.json'));
  if (tsconfig) facts.push(`tsconfig strict: ${String(record(tsconfig['compilerOptions'])['strict'] === true)}`);
  return facts;
};

/** Facts about a repo, each one line, at most `MEMORY.cardMaxFacts`. Pure apart from reading the tree. */
const scanRepo = async (cwd: string): Promise<readonly string[]> => {
  const pkg = await readJson(join(cwd, 'package.json'));
  const facts = [`repo: ${basename(cwd)}`, ...(pkg ? packageFacts(pkg) : []), ...(await toolingFacts(cwd)), ...(await treeFacts(cwd)), ...(await readmeFacts(cwd))];
  return facts.map(fit).slice(0, MEMORY.cardMaxFacts);
};

const SCAN_CONFIDENCE = 0.9;

/** Replace the previous scan's facts with this one's; returns how many facts the card now carries from the scan. */
/** `repo` is required, not defaulted (A6, and the same shape as A2): `''` means *every* repo to the recall SQL,
 *  so a daemon started outside a repo used to write its scan of that directory into every repo's card. An
 *  omission is a type error now rather than a silent leak. */
export const refreshCard = async (deps: { readonly store: Store; readonly curator: Curator }, cwd: string, repo: string): Promise<number> => {
  const facts = await scanRepo(cwd);
  // Only this repo's scan facts are replaced, keyed the way the curator writes them — the directory scanned and
  // the repo key are not the same string (R20 review: stale scan facts piled up instead of being replaced).
  // Only what the scan no longer sees is deleted: deleting all of them made every daemon start rewrite the whole
  // card and print it back at the developer, when nothing about the repo had changed (R27 session).
  const seen = new Set(facts.map(normalise));
  const old = deps.store.byKind('project', repo);
  // Through the curator, not around it (A6, R16: the curator is the only writer). A direct `store.deleteMemory`
  // took the fact out from under the bus, so no surface learned the card had changed — and a delete is a write.
  // Quietly: a fact the scan wrote leaves as it came, with no line in the chat (`ui/forms.ts`, as an expired note).
  // The Reel rehearsal, 2026-11-29: a merge changed the folder and a new user read "# forgot: files by type: mp4 6…".
  for (const m of (old.ok ? old.value : []).filter((x) => !seen.has(normalise(x.text)))) {
    if (m.provenance === 'scan' && !saidHere(m)) deps.curator.forget(m.id, { quiet: true, by: 'briefy' });
    else if (m.declaredIn?.includes(repo) === true) deps.curator.undeclare(m.id);
  }
  return facts.filter((text) => deps.curator.propose({ text, kind: 'project', tags: ['scan'], source: 'scan', provenance: 'scan', confidence: SCAN_CONFIDENCE, why: '', declared: true }).ok).length;
};
