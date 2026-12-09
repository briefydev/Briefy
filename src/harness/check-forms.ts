// **A declared check, as a command line** (S92): the forms a repo declares in `.briefy.json` — `run`, and `scoped` and
// `wider` with the changed paths in them — read back off a line a worker asks to run. A review task may run the checks
// the repo declares, and nothing else that writes: `npm run -s typecheck` was refused to every review as an install,
// so a reviewer could not run the one command the verifier itself trusts. A leaf, so the ruling (`modes.ts`) reads it
// without the checks contract's git and disk behind it.
import { oneSpaced } from './shell-line.js';
import { FILES, TESTS } from '../core/prefer.js';

export { FILES, TESTS };

/** A check's forms, as declared. */
export type CheckForms = { readonly run: string; readonly scoped?: string | undefined; readonly wider?: string | undefined };

/** One path where a form takes paths: single-quoted as `checks.ts quoted` writes it, or bare — and never an option,
 *  so `vitest run -u` (which rewrites snapshots) is not the declared `vitest run {tests}`. */
const PATH_WORD = String.raw`(?:'(?!-)[^']*'|(?!-)[\w./@+-]+)`;
const PATHS = `${PATH_WORD}(?: ${PATH_WORD})*`;
const literal = (text: string): string => text.replace(/[.*+?^${}()|[\]\\]/gu, String.raw`\$&`);
const PLACE = new RegExp(`${literal(FILES)}|${literal(TESTS)}`, 'u');

/** What may follow a check on its line: its errors folded into its output, and a pipeline that reads that output. One
 *  pattern with the form, so `vitest run 'a.ts' 2>&1` is not read as the paths `'a.ts' 2` and a stray `>&1`. */
const AFTER = String.raw`(?: 2>&1)?(?: \| (?<pipe>[^|].*))?`;

/** A form as a pattern: its own words literally, one or more paths where it takes them, and what may follow it. */
const patternOf = (form: string): RegExp => new RegExp(`^${oneSpaced(form).trim().split(PLACE).map(literal).join(PATHS)}${AFTER}$`, 'u');

/** **The pipeline a declared check is piped into**, `''` for none — or null where `command` is not one of these checks'
 *  forms. Both are read one-spaced (`shell-line.ts oneSpaced`), so a newline is the `;` it is to the shell. Anything
 *  chained after the check — `;`, `&&`, `||`, `&`, a word the form does not take — is not the check, and reads null.
 *  Whether that pipeline only reads is the ruling's to say. */
export const pipedAfterCheck = (checks: readonly CheckForms[], command: string): string | null => {
  const line = oneSpaced(command).trim();
  const forms = checks.flatMap((c) => [c.run, c.scoped, c.wider]).filter((f): f is string => f !== undefined && f.trim() !== '');
  for (const form of forms) {
    const read = patternOf(form).exec(line);
    if (read !== null) return read.groups?.['pipe'] ?? '';
  }
  return null;
};
