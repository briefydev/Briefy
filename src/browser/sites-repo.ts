// The sites repo (T8, D3 rung C; compiled since T35): `$BRIEFY_HOME/sites`, a git repo of Briefy's own — its
// notebook, never attached, never a worker's — where each site has one module, `<host>.ts`, exporting the site's
// goals as code. The module is **rendered by the daemon from the site's kept flows** (`renderModule`): the steps
// were known before any worker could start, so a worker task to copy them was D3's own rule broken — and on
// 2026-09-20 that task ran on the notebook's default dial, asked a `/tmp` card nobody could answer from the
// repo it was shown in, and could not run `git` under the jail that hides Briefy's home (#79, T35). The repo is
// made once with what a module is judged by: `check.ts`, which imports every module and refuses one that is not
// the shape, and a README that says the shape in the words the planner uses. The loader (`sites.ts`) proves a
// rendered module in the fenced child before it is committed, and reads it off the checkout.
import { existsSync, mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { err, ok, type Result } from '../core/result.js';
import { paths } from '../core/paths.js';
import type { FlowRow } from '../memory/store-flows.js';
import { ensureCommitIdentity, gitIn } from '../workers/worktree.js';
import { BROWSER_STEP_RULE } from './words.js';

export const SITES_DIR = join(paths.home, 'sites');
const CHECK = 'check.ts';
const README = 'README.md';
const DECLARATION = '.briefy.json';
const INDENT = 2;

/** The module's file for a site: its host and port, spelled as a file name. `https://app.example` →
 *  `app.example.ts`; `http://127.0.0.1:5173` → `127.0.0.1-5173.ts`. */
export const moduleFile = (origin: string): string => {
  let host = origin;
  try {
    host = new URL(origin).host;
  } catch {
    host = origin;
  }
  return `${host.replace(/[^a-z0-9.-]+/giu, '-').toLowerCase()}.ts`;
};

const readme = (): string =>
  [
    '# sites',
    '',
    'One module per site, rendered by the daemon from the steps a goal ran as, and run by it with no model turn.',
    '',
    '```ts',
    "export const origin = 'https://app.example';",
    'type Ctx = { goal: string; tree: string };',
    'export const goals: Record<string, (ctx: Ctx) => unknown[]> = {',
    "  'add milk to the list': () => [{ step: 'click', role: 'button', name: 'Add', does: 'changes' }, { step: 'wait', signal: 'idle' }, { step: 'expect', fact: 'text', value: 'milk' }],",
    '};',
    "export const test = (ctx: Ctx): boolean => ctx.tree.includes('button \"Add\"');",
    '```',
    '',
    '- `origin`: the site. `goals`: by the goal\'s words, each a function of the context returning the steps. `test`: true when the screen the daemon shows it (`ctx.tree`, one element a line as `role "name" [ref]`) is the site as the module knows it — run once a day before the module is used.',
    '- A step names its element by `role` and `name` — never by a ref, which is one read\'s numbering.',
    '- Each press keeps the `does` it ran with — `reads`, `changes`, `removes` or `pays`. A press with none is taken as a change, and the daemon asks before it.',
    `- ${BROWSER_STEP_RULE}`,
    '- The module imports nothing and runs with no network: it is data with a little logic, checked by `node check.ts`.',
    '',
  ].join('\n');

const check = (): string =>
  [
    "import { readdirSync } from 'node:fs';",
    "import { pathToFileURL } from 'node:url';",
    '',
    'const isRecord = (v: unknown): v is Record<string, unknown> => typeof v === \'object\' && v !== null;',
    'const ctx = { goal: \'\', tree: \'\' };',
    'let bad = 0;',
    "for (const file of readdirSync('.').filter((f) => f.endsWith('.ts') && f !== 'check.ts')) {",
    '  const m: unknown = await import(pathToFileURL(file).href);',
    "  const faults: string[] = [];",
    "  if (!isRecord(m) || typeof m['origin'] !== 'string') faults.push('no origin');",
    "  if (!isRecord(m) || typeof m['test'] !== 'function') faults.push('no test()');",
    "  const goals: unknown = isRecord(m) ? m['goals'] : undefined;",
    "  if (!isRecord(goals)) faults.push('no goals');",
    '  else',
    '    for (const [key, fn] of Object.entries(goals)) {',
    "      const steps: unknown = typeof fn === 'function' ? fn({ ...ctx, goal: key }) : null;",
    "      if (!Array.isArray(steps) || steps.some((s) => !isRecord(s) || typeof s['step'] !== 'string')) faults.push(`goal ${JSON.stringify(key)} does not return steps`);",
    '    }',
    "  if (faults.length > 0) { bad += 1; process.stdout.write(`${file}: ${faults.join(', ')}\\n`); }",
    '}',
    'process.exit(bad === 0 ? 0 : 1);',
    '',
  ].join('\n');

/** The repo's declaration: its one check. Kept for a repo made before T35 and for `briefy site-eval` by hand; no
 *  task is filed here any more, so its limits are nobody's. */
const declaration = (): string => `${JSON.stringify({ checks: [{ name: 'modules', run: `node ${CHECK}` }], limits: { spares: 0, here: 1, fanOut: 0 } }, null, INDENT)}\n`;

/** The repo, there: made and committed once, left alone after. */
export const readyRepo = async (dir: string = SITES_DIR): Promise<Result<string, string>> => {
  mkdirSync(dir, { recursive: true });
  if (existsSync(join(dir, '.git'))) return ok(dir);
  const init = await gitIn(dir, ['init', '-q']);
  if (!init.ok) return err(`sites: ${init.error.message}`);
  const identity = await ensureCommitIdentity(dir);
  if (!identity.ok) return err(`sites: ${identity.error.message}`);
  for (const [file, text] of [[README, readme()], [CHECK, check()], [DECLARATION, declaration()]] as const) if (!existsSync(join(dir, file))) writeFileSync(join(dir, file), text);
  const add = await gitIn(dir, ['add', '-A']);
  if (!add.ok) return err(`sites: ${add.error.message}`);
  const commit = await gitIn(dir, ['commit', '-q', '-m', 'sites: the repo, its check and its README']);
  return commit.ok ? ok(dir) : err(`sites: ${commit.error.message}`);
};

/** A goal's block in the module: marked, so a diff of the file reads goal by goal and E100's fix case can hold
 *  that a healed goal changed its block and nothing else. */
const block = (goal: string, steps: string): string => `  // goal: ${goal}\n  ${JSON.stringify(goal)}: () => ${steps},\n  // end\n`;

const isNamed = (s: unknown): s is { readonly role: unknown; readonly name: unknown } => typeof s === 'object' && s !== null && 'role' in s && 'name' in s;

/** The element the first step names, as a tree lists it (`role "name"`): what the module's test looks for. */
const firstNamed = (steps: string): string => {
  const parsed: unknown = JSON.parse(steps);
  const named = Array.isArray(parsed) ? parsed.find(isNamed) : undefined;
  return named === undefined ? '' : `${String(named.role)} ${JSON.stringify(String(named.name))}`;
};

/** The module for a site, rendered from its live flows: `origin`, one block per goal in the order the flows
 *  were kept, and a `test` that is true when the screen lists the first element any goal names — the shape the
 *  README asks for and `check.ts` holds. The same rows render the same text, so a goal that did not change
 *  renders its block byte for byte. */
export const renderModule = (origin: string, flows: readonly Pick<FlowRow, 'goal' | 'steps'>[]): string => {
  const known = [...new Set(flows.map((f) => firstNamed(f.steps)).filter((k) => k !== ''))];
  return [
    `export const origin = ${JSON.stringify(origin)};`,
    'type Ctx = { goal: string; tree: string };',
    'export const goals: Record<string, (ctx: Ctx) => unknown[]> = {',
    ...flows.map((f) => block(f.goal, f.steps).trimEnd()),
    '};',
    `const known = ${JSON.stringify(known)};`,
    'export const test = (ctx: Ctx): boolean => known.some((k) => ctx.tree.includes(k));',
    '',
  ].join('\n');
};

/** A module written to the checkout, committed as one commit of the notebook — or, when `revert`, put back to
 *  what the checkout holds, a fresh file removed. The short sha, or why not. */
export const commitModule = async (file: string, goal: string, dir: string = SITES_DIR): Promise<Result<string, string>> => {
  const add = await gitIn(dir, ['add', '--', file]);
  if (!add.ok) return err(`sites: ${add.error.message}`);
  const commit = await gitIn(dir, ['commit', '-q', '-m', `sites: ${file} — ${goal}`]);
  if (!commit.ok) return err(`sites: ${commit.error.message}`);
  const sha = await gitIn(dir, ['rev-parse', '--short', 'HEAD']);
  return sha.ok ? ok(sha.value) : err(`sites: ${sha.error.message}`);
};

/** A rendered module that did not prove is not kept: the file as the last commit had it, or gone. */
export const revertModule = async (file: string, dir: string = SITES_DIR): Promise<void> => {
  const back = await gitIn(dir, ['checkout', '--', file]);
  if (!back.ok) rmSync(join(dir, file), { force: true });
};
