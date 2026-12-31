// **A tool call held to the jail's lines** (task row 106, 2026-10-09). Claude Code now runs outside the jail so it can read
// its own login (`jail-prefix.ts`), and its built-in file tools run in its own process — Anthropic's own words for its
// sandbox: "Built-in file and web tools … follow permission rules instead" (code.claude.com/docs/en/sandboxing). So
// every such call is asked here, before it runs, against the same lines the kernel draws for the commands (`jail.ts
// jailRules`): a read of a login, a key or Briefy's own home is refused, and so is a write outside the worktree, its git
// corners, its own home and the scratch — whatever the dial says, as the jail refused them before.
// Claude's own `Read` rules reach Grep and Glob only "best-effort" (code.claude.com/docs/en/permissions), so a search is
// held here too: from a folder that holds anything closed, it is refused whole.
import { lstatSync, readlinkSync } from 'node:fs';
import { realpath } from 'node:fs/promises';
import { dirname, isAbsolute, join, relative, resolve, sep } from 'node:path';
import { attempt } from '../core/result.js';
import type { JailRules } from './jail.js';
import { askOne, givenWhile, isAnswered, type Ask } from './place-answers.js';
import { fieldOf as field } from './tool-calls.js';

type Touch = { readonly path: string; readonly how: 'read' | 'write' | 'search' };

/** A glob's fixed head — the folders before its first wildcard — where the pattern names its own place. */
const headOf = (pattern: string): string => {
  const parts = pattern.split('/');
  const wild = parts.findIndex((p) => /[*?[{]/u.test(p));
  return (wild < 0 ? parts : parts.slice(0, wild)).join('/') || '/';
};

/** Each file tool's own field for its path, and what it does there (`file_path` for Read, Edit, Write, `notebook_path` for
 *  NotebookEdit — code.claude.com/docs/en/permissions). */
const FILE_FIELDS: ReadonlyMap<string, { readonly field: string; readonly how: Touch['how'] }> = new Map(Object.entries<{ readonly field: string; readonly how: Touch['how'] }>({
  Read: { field: 'file_path', how: 'read' },
  // Opened by the CLI itself, outside the jail, and handed to a language server.
  LSP: { field: 'filePath', how: 'read' },
  Write: { field: 'file_path', how: 'write' },
  Edit: { field: 'file_path', how: 'write' },
  MultiEdit: { field: 'file_path', how: 'write' },
  NotebookEdit: { field: 'notebook_path', how: 'write' },
}));
/** The searches, from their `path`, and the field a pattern of their own may name a place in. */
const SEARCH_PATTERNS: ReadonlyMap<string, string> = new Map([['Grep', 'glob'], ['Glob', 'pattern']]);

/** What a call of Claude Code's own tools reaches on disk, by the tools' own fields. */
const touchesOf = (tool: string, input: unknown, cwd: string): readonly Touch[] => {
  const one = FILE_FIELDS.get(tool);
  if (one !== undefined) {
    const path = field(input, one.field);
    return path === null ? [] : [{ path: resolve(cwd, path), how: one.how }];
  }
  const patternField = SEARCH_PATTERNS.get(tool);
  if (patternField === undefined) return [];
  const pattern = field(input, patternField);
  const named: readonly Touch[] = pattern !== null && isAbsolute(pattern) ? [{ path: headOf(pattern), how: 'search' }] : [];
  return [{ path: resolve(cwd, field(input, 'path') ?? '.'), how: 'search' }, ...named];
};

/** What a call outside the lines is told, whichever route made it. */
const walledWords = (path: string): string => `Briefy's jail keeps ${path} from every agent — a login, a key, Briefy's own home, or a place outside your worktree`;

/** A search refused from an open folder for something closed below it. A command searches the same folder inside the jail,
 *  where only what is closed cannot be read. */
const besideClosed = (path: string): string => `${path} holds something Briefy's jail keeps from every agent, so this tool may not search all of it. Search it with a shell command instead (grep -rn, find): that runs in the jail and leaves out only what is closed. Or use this tool on a folder below it`;

/** What a refused touch is told: a search is closed whole for what lies below it only where the folder itself is open. */
export const refusedWords = (rules: JailRules, t: Touch): string => (t.how === 'search' && rules.reads(t.path) && !rules.searches(t.path) ? besideClosed(t.path) : walledWords(t.path));

/** Why the jail refuses this call, or null where it is the jail's to allow. */
export const walledCall = (rules: JailRules, cwd: string, tool: string, input: unknown): string | null => {
  for (const t of touchesOf(tool, input, cwd)) {
    const ok = t.how === 'read' ? rules.reads(t.path) : t.how === 'write' ? rules.writes(t.path) : rules.searches(t.path);
    if (!ok) return refusedWords(rules, t);
  }
  return null;
};

/** How long a call waits for the places it names: of the shortest clock its hook answers under (`hooks.ts QUIET_S`, 3 s),
 *  the rest is left to what is judged after the jail. */
const CALL_MS = 1000;
/** More links inside the worker's own roots than any kernel follows in one path: past it, a walk gives up. */
const LINKS_MOST = 40;

/** What a call is told whose place has not answered in time: it is not judged, so it does not run. */
const unansweredWords = (path: string): string => `${path} has not answered yet: a network folder, or macOS is asking for permission. Answer the question on the screen, then try again.`;

const rootOf = (at: string, roots: readonly string[]): string | undefined => roots.find((d) => at === d || at.startsWith(d.endsWith(sep) ? d : `${d}${sep}`));
/** The first link on the way from `root` down to `path`, with the names after it; null where there is none. */
const linkOnWay = (root: string, path: string): { readonly from: string; readonly to: string; readonly rest: readonly string[] } | null => {
  const names = relative(root, path).split(sep).filter((name) => name !== '');
  for (let i = 0, at = root; i <= names.length; at = join(at, names[i] ?? ''), i += 1) {
    const kind = attempt(() => lstatSync(at));
    if (!kind.ok) return null;
    const to = kind.value.isSymbolicLink() ? attempt(() => readlinkSync(at)) : null;
    if (to !== null) return { from: dirname(at), to: to.ok ? to.value : sep, rest: names.slice(i) };
  }
  return null;
};
/** Whether a link's target climbs with `..` after a name of its own, which may itself be a link: that climb is not walked.
 *  Its leading `..` names climb from the folder the link is in, which holds no link, so they are taken as written. */
const climbsBehind = (to: string): boolean => {
  const names = to.split(sep).filter((name) => name !== '' && name !== '.'), named = names.findIndex((name) => name !== '..');
  return named !== -1 && names.slice(named).includes('..');
};
/** **Whether a path lies in the worker's own roots by every link on the way**, walked name by name from its root with
 *  `lstat`, which never follows a link out: there no lookup can be held by a place outside. A link that leads out of the
 *  roots, or climbs with `..` behind a name of its target (`climbsBehind`), ends it. */
const madeAlone = (path: string, roots: readonly string[]): boolean => {
  for (let at = path, links = 0; links <= LINKS_MOST; links += 1) {
    const root = rootOf(at, roots);
    if (root === undefined) return false;
    const link = linkOnWay(root, at);
    if (link === null) return true;
    if (climbsBehind(link.to)) return false;
    at = resolve(link.from, link.to, ...link.rest);
  }
  return false;
};

/** An answer kept for the judging: the place, and where it is, which a lookup of its own would find there. */
const keep = (answers: Map<string, string | null>, path: string, real: string | null): void => {
  answers.set(path, real);
  if (real !== null) answers.set(real, real);
};
/** Who asks: the jail's lines and the folder the call is made from. `ask` and `ms` are a test's seam. */
type Asking = { readonly rules: JailRules; readonly cwd: string; readonly ask?: Ask; readonly ms?: number };

/** **`walledCall`, with each place the call names asked off the daemon's thread first**: one that has not answered within
 *  the call's time is refused unjudged, unless it lies in the worker's own roots by every link (`madeAlone`), and what
 *  answered stands in for the thread's own lookup of it, so a place asked costs no lookup more. A place that answered
 *  before is not asked again. */
export const callAsked = async (o: Asking, tool: string, input: unknown): Promise<string | null> => {
  const until = Date.now() + (o.ms ?? CALL_MS), answers = new Map<string, string | null>();
  for (const { path } of touchesOf(tool, input, o.cwd).filter((t) => !isAnswered(t.path))) {
    const said = await askOne(path, o.ask ?? realpath, until);
    if (said === null && !madeAlone(path, o.rules.made ?? [])) return unansweredWords(path);
    if (said?.real !== undefined) keep(answers, path, said.real);
  }
  return givenWhile(answers, () => walledCall(o.rules, o.cwd, tool, input));
};
