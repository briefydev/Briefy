// A failed check went back to its worker as its last 600 characters and two lines that name an error: the other errors of
// a long compiler log were gone, and nothing said so.
import { mkdir, readdir, readFile, rm, symlink, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { useKeptOut } from '../core/secrets.js';
import { command, verifierPrompt } from '../harness/verify.js';
import { verifiedCheck } from '../harness/verified-check.js';
import { failureKey } from '../harness/arbiter.js';
import { checkLog } from './check-log.js';
import { tempDir } from './fixture.js';
import { learnKeptOut } from './kept-out.js';
import { scratchOf } from './scratch.js';

const ERRORS = 100;
const errorAt = (n: number): string => `src/a${String(n)}.ts(${String(n)},1): error TS2322: Type 'string' is not assignable to type 'number'.`;
const PRINTS = `i=0; while [ $i -lt ${String(ERRORS)} ]; do i=$((i+1)); echo "src/a$i.ts($i,1): error TS2322: Type 'string' is not assignable to type 'number'."; done; exit 1`;

let checkout = '', scratch = '';
beforeEach(async () => {
  checkout = await tempDir();
  scratch = scratchOf(checkout).dir;
  await mkdir(scratch, { recursive: true });
});
afterEach(() => { vi.unstubAllEnvs(); useKeptOut([]); });

describe('a failed check with a long log', () => {
  it('goes back with the errors its last words lost, how many more there are, and the file that holds them all', async () => {
    const red = await command(checkout, 'typecheck', { file: '/bin/sh', args: ['-c', PRINTS] });
    const told = verifierPrompt({ passed: false, checks: [red] });
    expect(told).toContain(errorAt(3));
    expect(told).toContain(errorAt(ERRORS));
    expect(told).toMatch(/… and \d+ more\n\(cut from \d+ characters; the whole log is in /u);
    const file = join(scratch, 'check-typecheck.log');
    expect(told).toContain(file);
    const whole = await readFile(file, 'utf8');
    for (let n = 1; n <= ERRORS; n += 1) expect(whole).toContain(errorAt(n));
  });

  it('is still the same failure the next time, and its file is said to nobody but its worker', async () => {
    const run = () => command(checkout, 'typecheck', { file: '/bin/sh', args: ['-c', PRINTS] });
    const [one, two] = [await run(), await run()];
    expect(failureKey([one])).toBe(failureKey([two]));
    expect(verifierPrompt({ passed: false, checks: [one] })).toBe(verifierPrompt({ passed: false, checks: [two] }));
    expect(JSON.stringify([one.evidence, verifiedCheck(one)])).not.toContain(scratch);
  });

  it('says nothing more where the evidence is the whole output', async () => {
    expect(await checkLog(checkout, 'test', 'one line\n', 'one line')).toEqual({});
  });

  it('hides a secret Briefy knows, and never writes through a link left under the log’s name', async () => {
    const PASSWORD = 'correct-Horse-9-battery-staple', theirs = join(await tempDir(), 'theirs');
    await writeFile(theirs, 'mine');
    await symlink(theirs, join(scratch, 'check-a_b.log'));
    await learnKeptOut({ PATH: '/usr/bin:/bin', DB_PASSWORD: PASSWORD });
    const { log = '' } = await checkLog(checkout, 'a/b', `error: refused ${PASSWORD}\n${'x'.repeat(2000)}`, 'xxx');
    expect(log).toContain('error: refused [secret hidden]');
    expect(await readFile(join(scratch, 'check-a_b.log'), 'utf8')).toContain('error: refused [secret hidden]');
    expect(await readFile(theirs, 'utf8')).toBe('mine');
  });

  it('keeps nothing where a link stands in the temporary folder’s place, and writes nowhere else', async () => {
    const elsewhere = await tempDir();
    await rm(scratch, { recursive: true });
    await symlink(elsewhere, scratch);
    const { log } = await checkLog(checkout, 'test', `error: first\n${'x'.repeat(2000)}`, 'xxx');
    expect(log).toContain('the rest could not be kept');
    expect(await readdir(elsewhere)).toEqual([]);
  });

  it('says the rest could not be kept where the checkout has no temporary folder', async () => {
    const { log } = await checkLog(await tempDir(), 'test', `error: first\n${'x'.repeat(2000)}`, 'xxx');
    expect(log).toContain('error: first');
    expect(log).toContain('the rest could not be kept');
  });
});
