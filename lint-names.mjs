// Throwaway: the files scripts/lint.mts lists, one a line.
import { execFileSync } from 'node:child_process';
import { ESLint } from 'eslint';
const eslint = new ESLint();
const listed = execFileSync('git', ['ls-files', '-z', '--cached', '--others', '--exclude-standard'], { encoding: 'utf8', maxBuffer: 1 << 28 }).split('\0');
for (const file of new Set(listed)) if (file !== '' && !(await eslint.isPathIgnored(file))) console.log(file);
