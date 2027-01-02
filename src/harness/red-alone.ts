// What a test run's failures say: the files and cases it names, and the command that runs only those files or one case.
import { FAIL_LINE, testRunOf } from '../core/check-words.js';
import { withoutAnsi } from '../workers/filter.js';

/** A package script hands on what follows `--`; a runner named directly takes the files as they are. */
const SCRIPT = /^(?:npm|pnpm|yarn)\s/u;
const quoted = (file: string): string => `'${file.replaceAll("'", "'\\''")}'`;

/** Explicit files replace Vitest's changed-only selection too: on the base nothing differs from that ref. */
export const withFiles = (run: string, files: readonly string[]): string => {
  const line = run.trim();
  const changed = /\bvitest(?:[/\\]vitest)?(?:\.mjs)?(?:\s|$)/u.test(line) && /(?:^|\s)--changed(?:[=\s]|$)/u.test(line);
  return `${line}${SCRIPT.test(line) ? ' --' : ''}${changed ? ' --no-changed' : ''} ${files.map(quoted).join(' ')}`;
};
/** Every affected file gets an isolated run, with no probe or batch-size cutoff. */
export const aloneGroups = (files: readonly string[]): readonly (readonly string[])[] => [...new Set(files)].map((f) => [f]);

export type RedCase = { readonly file: string; readonly name?: string; readonly timeout?: true };
const ERROR_LINE = /^\s*(?:\w*Error:|Test timed out in )/u;
/** Read before the evidence is shortened: a case timeout gets its full name; other failures need the whole file.
 *  Keeping both targets for a mixed file prevents a recovered timeout from hiding an assertion beside it. */
export const redCasesOf = (said: string): readonly RedCase[] => {
  let pending: RedCase[] = [];
  const cases: RedCase[] = [];
  for (const line of said.split('\n')) {
    const named = FAIL_LINE.exec(line);
    if (named?.[1] !== undefined) pending.push({ file: named[1], ...(named[2] === undefined ? {} : { name: named[2].replaceAll(' > ', ' ') }) });
    else if (ERROR_LINE.test(line)) {
      const timeout = /^\s*(?:Error: )?Test timed out in \d+ms\b/u.test(line);
      cases.push(...pending.map((c): RedCase => timeout ? { ...c, timeout: true } : { file: c.file }));
      pending = [];
    }
  }
  return [...cases, ...pending.map((c) => ({ file: c.file }))];
};

/** vitest's ` ❯ <file>:<line>:<col>` (or ` ❯ <function> <file>:<line>:<col>`) under the error: where it was thrown. */
const PLACE_LINE = /^\s*❯\s.*:\d+:\d+$/u;
/** **What failed, as the run said it** (S263, 2026-10-22: a heal told to read the gate's host log was refused it three
 *  times and paused; with these lines pasted into its brief it fixed all three reds in six minutes). Each FAIL line, and
 *  under it the first error and the place it was thrown, indented; FAIL lines that share one error share the pair. */
export const redLinesOf = (said: string): readonly string[] => {
  const lines: string[] = [];
  let want: 'error' | 'place' | null = null;
  for (const line of withoutAnsi(said).split('\n')) {
    if (FAIL_LINE.test(line)) {
      lines.push(line.trim());
      want = 'error';
    } else if (want === 'error' && ERROR_LINE.test(line)) {
      lines.push(`  ${line.trim()}`);
      want = 'place';
    } else if (want === 'place' && PLACE_LINE.test(line)) {
      lines.push(`  ${line.trim()}`);
      want = null;
    }
  }
  return lines;
};

/** A literal full case name, never a pattern supplied by a test's words. */
export const withCase = (run: string, name: string): string =>
  `${run} --testNamePattern ${quoted(`^${name.replace(/[.*+?^${}()|[\]\\]/gu, '\\$&')}$`)}`;

/** A runner's startup error, never inferred from missing filenames or an uncounted assertion alone. Vitest/Jest
 *  identify setup and load errors in their output; permissions must name setup or the runner's own files. */
export const startupError = (evidence: string): string | null => {
  const text = withoutAnsi(evidence);
  if (testRunOf(text) !== null) return null;
  const error = text.split('\n').map((line) => line.trim()).find((line) => /^(?:\w*Error(?: \[[A-Z_]+\])?:|Cannot find (?:module|package)\b|Failed to (?:load|resolve)\b|error:.*preload.*not found)/u.test(line));
  if (error === undefined || /^AssertionError\b/u.test(error)) return null;
  const setup = /global[ -]?setup|_initializeGlobalSetup|startup error|failed to load (?:config|module|url)|cannot find (?:module|package)|ERR_MODULE_NOT_FOUND|failed to resolve import|SyntaxError:|preload.*not found/iu.test(text);
  const runnerFile = /\b(?:EPERM|EACCES)\b/u.test(error) && /\.briefy-test\b|[/\\]node_modules[/\\]|[/\\]\.vitest\b|[/\\]\.vite\b/u.test(error);
  return setup || runnerFile ? error : null;
};
