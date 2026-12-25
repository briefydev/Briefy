// ESLint over the whole repository, a quarter of the files at a time, each in a process of its own: one process that
// checks every file against its types needs more memory than a CI Mac has. ESLint's own config says which files are
// linted, and a part whose results are not one for each of its files is red.
import { execFileSync, spawnSync } from 'node:child_process';
import { existsSync } from 'node:fs';
import { ESLint } from 'eslint';

const PARTS = 4, HEAP_MB = 4608, MAX_BYTES = 256 * 1024 * 1024;

const eslint = new ESLint(), stylish = await eslint.loadFormatter('stylish');
const listed = execFileSync('git', ['ls-files', '-z', '--cached', '--others', '--exclude-standard'], { encoding: 'utf8', maxBuffer: MAX_BYTES }).split('\0');
const files: string[] = [];
for (const file of [...new Set(listed)].sort()) if (file !== '' && existsSync(file) && !(await eslint.isPathIgnored(file))) files.push(file);

/** One part linted, its messages printed: how many files it has results for, or null where ESLint gave none. */
const linted = async (part: readonly string[]): Promise<{ readonly count: number; readonly ok: boolean } | null> => {
  const run = spawnSync(process.execPath, [`--max-old-space-size=${String(HEAP_MB)}`, 'node_modules/eslint/bin/eslint.js', '--no-warn-ignored', '--format', 'json', ...part], { encoding: 'utf8', maxBuffer: MAX_BYTES, stdio: ['ignore', 'pipe', 'inherit'] });
  if (run.status !== 0 && run.status !== 1) return null;
  const results = JSON.parse(run.stdout) as ESLint.LintResult[];
  const said = await stylish.format(results);
  if (said !== '') console.log(said);
  return { count: results.length, ok: run.status === 0 };
};

const size = Math.ceil(files.length / PARTS);
let red = false;
for (let i = 0; i < PARTS; i += 1) {
  const part = files.slice(i * size, (i + 1) * size), done = part.length === 0 ? null : await linted(part);
  console.log(`lint ${String(i + 1)} of ${String(PARTS)}: ${String(done?.count ?? 0)} of ${String(part.length)} files`);
  red ||= done === null || !done.ok || done.count !== part.length;
}
console.log(`lint: ${String(files.length)} files, ${red ? 'red' : 'green'}`);
process.exitCode = red ? 1 : 0;
