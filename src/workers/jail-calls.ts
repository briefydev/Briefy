// **A tool call held to the jail's lines** (task row 106, 2026-10-09). Claude Code now runs outside the jail so it can read
// its own login (`jail-prefix.ts`), and its built-in file tools run in its own process — Anthropic's own words for its
// sandbox: "Built-in file and web tools … follow permission rules instead" (code.claude.com/docs/en/sandboxing). So
// every such call is asked here, before it runs, against the same lines the kernel draws for the commands (`jail.ts
// jailRules`): a read of a login, a key or Briefy's own home is refused, and so is a write outside the worktree, its git
// corners, its own home and the scratch — whatever the dial says, as the jail refused them before.
// Claude's own `Read` rules reach Grep and Glob only "best-effort" (code.claude.com/docs/en/permissions), so a search is
// held here too: from a folder that holds anything closed, it is refused whole.
import { isAbsolute, resolve } from 'node:path';
import type { JailRules } from './jail.js';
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
