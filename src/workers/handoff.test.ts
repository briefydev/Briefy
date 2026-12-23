import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { BRIEF } from '../core/budgets.js';
import { approxTokens } from '../core/tokens.js';
import { gitSync, tempDir, tempRepo } from './fixture.js';
import { handedOn, handoff } from './handoff.js';
import { HANDOFF_FILE } from './own-files.js';
import { emptyCheckpoint, type Checkpoint } from './report.js';

const base: Checkpoint = emptyCheckpoint({ goal: 'pin node 24', done: ['edited .nvmrc'], remaining: ['update README'], decisions: ['keep nvm'], files_touched: ['.nvmrc'], failed_attempts: ['nvm alias default 24 (no permission)'], hypothesis: 'engines field is enough' });

/** Every named block is in the text, each below the one before it. */
const inOrder = (text: string, names: readonly string[]): boolean => {
  const at = names.map((name) => text.indexOf(`\n${name}:`));
  return at.every((n, i) => n >= 0 && (i === 0 || n > (at[i - 1] ?? -1)));
};

describe('handoff', () => {
  it('sends everything on the first rotation', () => {
    const h = handoff(base, null);
    expect(h.changed).toEqual(['remaining', 'failed_attempts', 'files_touched', 'needs_answer', 'open_questions', 'found', 'done', 'decisions']);
    expect(h.text).toContain('hypothesis: engines field is enough');
    expect(h.text).toContain('failed_attempts:\n- nvm alias default 24 (no permission)');
    expect(h.text).toContain('goal: pin node 24');
    expect(h.text).toContain('done:\n- edited .nvmrc');
    expect(h.text).toContain('open_questions: none');
  });
  it('sends only changed fields plus remaining on later rotations', () => {
    const next: Checkpoint = { ...base, done: ['edited .nvmrc', 'updated README'], remaining: [] };
    const h = handoff(next, base);
    expect(h.changed).toEqual(['remaining', 'failed_attempts', 'done']);
    expect(h.text).not.toContain('decisions');
    expect(h.text).toContain('remaining: none');
  });
  // The knapsack cuts a handoff from the bottom (harness/brief.ts `lines`), so the order *is* the priority: what
  // cannot be re-derived is written first. `done` and `decisions` are in git and on the board, so they go last.
  it('writes what cannot be re-derived first and what git already holds last', () => {
    expect(inOrder(handoff(base, null).text, ['remaining', 'failed_attempts', 'files_touched', 'done', 'decisions'])).toBe(true);
  });
  it('carries the acceptance list with a tick and its evidence, and omits it when there is none', () => {
    const ticked = handoff({ ...base, done_when: [{ criterion: 'node 24 in CI', met: true, evidence: 'actions/setup-node@v4 says 24' }, { criterion: 'README says 24', met: false, evidence: '' }] }, null);
    expect(ticked.text).toContain('done_when:\n- [x] node 24 in CI — actions/setup-node@v4 says 24\n- [ ] README says 24');
    expect(ticked.text.indexOf('done_when:')).toBeLessThan(ticked.text.indexOf('done:'));
    expect(handoff(base, null).text).not.toContain('done_when');
  });
  // Investigate #517: a fresh leg spent its first calls reading its way back to the lines its predecessor had already
  // found. What a leg established at a file:line now travels, whole, between what is left to ask and what git holds.
  it('carries each place the last leg found as path:line with its conclusion, above done and decisions', () => {
    const found = [{ path: 'src/harness/recourse.ts', line: 205, claim: 'redTest probes any check that printed tests: true' }, { path: '.nvmrc', line: 1, claim: 'pins 22 — the one line to change' }];
    const text = handoff({ ...base, found }, null).text;
    expect(text).toContain('found:\n- src/harness/recourse.ts:205 — redTest probes any check that printed tests: true\n- .nvmrc:1 — pins 22 — the one line to change');
    expect(inOrder(text, ['needs_answer', 'open_questions', 'found', 'done', 'decisions'])).toBe(true);
  });
  it('says a leg found nothing rather than inventing a place, and keeps every other field', () => {
    const h = handoff(base, null);
    expect(h.text).toContain('found: none');
    expect(h.text).not.toMatch(/:\d+ — /u);
    expect(h.changed).toEqual(['remaining', 'failed_attempts', 'files_touched', 'needs_answer', 'open_questions', 'found', 'done', 'decisions']);
  });
  it('carries only this checkpoint\'s places, and on a later rotation only when they changed', () => {
    const prev: Checkpoint = { ...base, found: [{ path: 'a.ts', line: 3, claim: 'old' }] };
    const next: Checkpoint = { ...base, found: [{ path: 'b.ts', line: 9, claim: 'new' }] };
    expect(handoff(next, prev).text).toContain('found:\n- b.ts:9 — new');
    expect(handoff(next, prev).text).not.toContain('a.ts:3');
    expect(handoff(next, next).changed).not.toContain('found');
  });
  it('hands on a line that does not apply as neither done nor to do (row 13)', () => {
    const moot = handoff({ ...base, done_when: [{ criterion: 'carry a type', met: true, evidence: 'plain JS', applies: false }] }, null);
    expect(moot.text).toContain('- [-] carry a type — plain JS');
  });
  // Task #2085 (2026-10-27): a ~10k-token checkpoint reached each fresh worker as the 1.5k the brief's handoff segment
  // holds; seven workers in an hour read their way back to the audit already done and wrote no line of the document.
  it('hands a fresh worker its whole checkpoint in a file kept out of git, named first in the brief', async () => {
    const repo = await tempRepo();
    gitSync(repo, ['commit', '-q', '--allow-empty', '-m', 'base']);
    const done = Array.from({ length: 80 }, (_, i) => `audited src/harness/part-${String(i)}.ts: the lane holds every line behind the running turn, measured`);
    const big: Checkpoint = { ...base, done };
    expect(approxTokens(handoff(big, null).text)).toBeGreaterThan(BRIEF.handoff);
    const text = await handedOn(repo, big);
    const head = gitSync(repo, ['rev-parse', '--short', 'HEAD']);
    expect(text.split('\n')[0]).toContain(`whole checkpoint is in ${HANDOFF_FILE} in this folder, written at commit ${head}: read it first`);
    expect(text).toContain('not changes to the protected goal or owner requirements');
    expect(text).not.toContain('What it lists as done, found and decided is proven');
    const file = await readFile(join(repo, HANDOFF_FILE), 'utf8');
    for (const item of done) expect(file).toContain(`- ${item}`);
    expect(gitSync(repo, ['status', '--porcelain'])).toBe('');
    await handedOn(repo, { ...base, done: ['only this'] });
    expect(await readFile(join(repo, HANDOFF_FILE), 'utf8')).not.toContain(done[0]);
    expect(await handedOn(repo, null)).toBe('');
  });
  it('hands on the segment alone where the file cannot be written, never a pointer to an older one', async () => {
    const gone = join(await tempDir(), 'missing');
    expect(await handedOn(gone, base)).toBe(handoff(base, null).text);
  });
});
