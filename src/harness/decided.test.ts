// A decision cited by the reviewer (T27 row 3): the diff that undoes it earns one finding naming it, on the
// line; a diff that merely moves the line, names both sides, or changes something else earns none.
import { describe, expect, it, vi } from 'vitest';
import { taskIn, type Memory } from '../memory/store.js';
import { freshStore } from './fixture.js';
import { err } from '../core/result.js';
import { commitFiles, fixtureRepo, headSha } from '../workers/fixture.js';
import { decidedBlock, revertedDecisions, sidesOf, taskDecisions, taskRevertedDecisions, guardDecisionRead } from './decided.js';

const decision = (id: number, text: string, why: string): Memory => ({ id, at: 0, kind: 'decision', text, why, tags: [], source: 'e', provenance: 'user', confidence: 1, expiresAt: null, confirmed: 0, repo: '/r' });
const PITCH = decision(12, 'ROW_GAP = 1 over ROW_GAP = 0', 'pitch 2 fails 22 of 27 herdr captures on E44, 27 captures (E44, 2026-09-17)');
const CARD = decision(13, 'the project card in the brief over the card only in the rules file', '1 exploratory call before the first edit instead of 5 on E19, 1 run per arm (E19, 2026-08-27)');

const diff = (hunks: readonly string[]): string => ['diff --git a/src/sidebar.ts b/src/sidebar.ts', '--- a/src/sidebar.ts', '+++ b/src/sidebar.ts', ...hunks].join('\n');
const REVERT = diff(['@@ -4,3 +4,3 @@', ' const ENTRY_ROWS = 2;', '-const ROW_GAP = 1;', '+const ROW_GAP = 0;', ' export const PITCH = ENTRY_ROWS + ROW_GAP;']);

describe('the two sides of a decision', () => {
  it('reads the choice and what it was chosen over', () => {
    expect(sidesOf(PITCH.text)).toEqual({ chosen: 'ROW_GAP = 1', over: 'ROW_GAP = 0' });
    expect(sidesOf(CARD.text)).toEqual({ chosen: 'the project card in the brief', over: 'the card only in the rules file' });
    expect(sidesOf('keep sqlite as the store')).toBeNull();
  });
});

describe('a diff against the ledger', () => {
  it('a hunk that takes the chosen side out and puts the other in is one finding, on that line, naming the decision', () => {
    expect(revertedDecisions(REVERT, [PITCH, CARD])).toEqual([{ path: 'src/sidebar.ts', line: 5, severity: 'must-fix', claim: `undoes decision m12 "${PITCH.text}" — this was measured: ${PITCH.why} · new numbers?` }]);
  });

  it('one finding per decision, on the first hunk that undoes it', () => {
    const twice = `${REVERT}\n${diff(['@@ -20,2 +20,2 @@', '-const ROW_GAP = 1;', '+const ROW_GAP = 0;'])}`;
    expect(revertedDecisions(twice, [PITCH])).toHaveLength(1);
  });

  it.each([
    ['a moved line carrying the chosen side', diff(['@@ -4,2 +4,2 @@', '-const ROW_GAP = 1;', '+// ROW_GAP = 1 is the pitch', '+const ROW_GAP = 1;'])],
    ['a comment naming both sides', diff(['@@ -4,1 +4,2 @@', ' const ROW_GAP = 1;', '+// ROW_GAP = 0 was measured against ROW_GAP = 1'])],
    ['a change to something else in the same file', diff(['@@ -1,1 +1,1 @@', '-const INDENT = 3;', '+const INDENT = 4;'])],
    ['a change to another value than the decided one', diff(['@@ -4,1 +4,1 @@', '-const ROW_GAP = 1;', '+const ROW_GAP = 2;'])],
  ])('%s is not a revert', (_what, text) => {
    expect(revertedDecisions(text, [PITCH])).toEqual([]);
  });

  it('a decision that names no other side is never cited', () => {
    expect(revertedDecisions(REVERT, [decision(1, 'ROW_GAP = 1', 'measured')])).toEqual([]);
  });
});

describe('the ledger in a one-call ask', () => {
  it('is the card’s own decided: lines under one sentence, and nothing for a repo that decided nothing', () => {
    expect(decidedBlock([])).toBe('');
    const block = decidedBlock([PITCH]);
    expect(block.split('\n')).toEqual(['What this repo decided, with its numbers — a change that undoes one is a finding naming it and the numbers it would need:', `- decided: ${PITCH.text} — why: ${PITCH.why}`]);
  });
});

describe('decision admission evidence', () => {
  it('only converts decision-read errors to holds and leaves other failures observable', async () => {
    const held = vi.fn(), store = freshStore();
    try {
      const made = store.addTask('review it', 'implement');
      if (!made.ok) throw made.error;
      const row = taskIn(store, made.value);
      if (row === undefined) throw new Error('missing task');
      vi.spyOn(store, 'byKind').mockReturnValue(err(new Error('ledger unavailable')));
      await guardDecisionRead(() => { taskDecisions({ store, repo: '/r' }, row); return Promise.resolve(); }, held);
      expect(held).toHaveBeenCalledExactlyOnceWith('decision ledger unavailable: ledger unavailable');
      await expect(guardDecisionRead(() => Promise.reject(new Error('unrelated failure')), held)).rejects.toThrow('unrelated failure');
      expect(held).toHaveBeenCalledTimes(1);
    } finally { store.close(); }
  });


  it('keeps citations on the exact reviewed commit even after the live branch changes', async () => {
    const store = freshStore();
    try {
      const repo = await fixtureRepo({ 'src/sidebar.ts': 'export const ROW_GAP = 1;\n' }, 'base');
      const base = headSha(repo);
      await commitFiles(repo, { 'src/sidebar.ts': 'export const ROW_GAP = 0;\n' }, 'reverse decision');
      const reviewed = headSha(repo);
      await commitFiles(repo, { 'src/sidebar.ts': 'export const ROW_GAP = 1;\n' }, 'restore after review');
      const made = store.addTask('review the pitch', 'implement');
      if (!made.ok) throw made.error;
      expect(store.updateTask(made.value, { repo, base }).ok).toBe(true);
      const row = taskIn(store, made.value);
      if (row === undefined) throw new Error('missing task');
      const saved = store.insertMemory({ kind: 'decision', text: PITCH.text, why: PITCH.why, repo });
      expect(saved.ok).toBe(true);
      expect(await taskRevertedDecisions({ store, repo }, row, reviewed)).toMatchObject([{ path: 'src/sidebar.ts', severity: 'must-fix' }]);
      expect(await taskRevertedDecisions({ store, repo }, row, headSha(repo))).toEqual([]);
      await expect(taskRevertedDecisions({ store, repo: '/missing-decision-repository' }, row, reviewed)).rejects.toThrow('decision diff could not be read');
      vi.spyOn(store, 'byKind').mockReturnValue(err(new Error('ledger unavailable')));
      expect(() => taskDecisions({ store, repo }, row)).toThrow('ledger unavailable');
    } finally { store.close(); }
  });
});
