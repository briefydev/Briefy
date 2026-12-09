// What a client is shown of a repo's pull requests (the board, 2026-09-24): the state and the fix in flight, and
// none of what the watch keeps to stay quiet.
import { describe, expect, it } from 'vitest';
import { err, ok } from '../core/result.js';
import { shownPrs, type PrRow } from './store-prs.js';
import { prsResult, type PrFacts } from '../core/rpc.js';
import { seedStore, rewind } from './fixture.js';
import { openStore } from './store.js';
import { openDb } from './db.js';
import { tempDir } from '../workers/fixture.js';
import { join } from 'node:path';

const ROW: PrRow = { workId: '84', repo: '/r', number: 2, url: 'https://github.com/o/r/pull/2', base: 'main', branch: 'feat/x', pushed: 'abc', state: 'open', seen: ['abc:ci:test'], tries: { 'ci:test': 1 }, fixing: '85', answering: [{ key: 'comment:1', thread: 't' }], updatedAt: 5 };
const FACTS: PrFacts = { checks: [{ name: 'lint', state: 'pass', url: 'check-url' }], reviewDecision: 'APPROVED', mergeability: 'MERGEABLE', mergeStateStatus: 'CLEAN', unresolvedComments: [], checksTruncated: false, commentsTruncated: false };

describe('the pull requests a client is shown', () => {
  it('carries the state and the fix in flight, and leaves the watch’s memory in the daemon', () => {
    const shown = shownPrs({ prsOf: () => ok([ROW]) }, '/r');
    expect(shown).toEqual(ok([{ workId: '84', number: 2, url: 'https://github.com/o/r/pull/2', base: 'main', branch: 'feat/x', state: 'open', fixing: '85' }]));
    const store = seedStore([]);
    try {
      store.keepPr('84', { ...ROW, facts: FACTS, readError: 'offline' });
      const result = shownPrs(store, '/r');
      expect(result.ok ? prsResult.parse(result.value) : result).toEqual([{
        workId: '84', number: 2, url: ROW.url, base: 'main', branch: 'feat/x', state: 'open', fixing: '85',
        facts: FACTS, readError: 'offline',
      }]);
      store.keepPr('84', { fixing: '' });
      expect(store.prOf('84')).toMatchObject({ value: { facts: FACTS, readError: 'offline', fixing: '' } });
    } finally { store.close(); }
  });

  it('says the store’s failure rather than an empty list', () => {
    const broken = shownPrs({ prsOf: () => err(new Error('locked')) }, '/r');
    expect(broken.ok).toBe(false);
  });

  it('upgrades an unread PR from v47 and keeps its last facts and outage across reopen', async () => {
    const path = join(await tempDir(), 'prs.sqlite');
    const made = openStore(path);
    if (!made.ok) throw made.error;
    made.value.keepPr('84', ROW);
    made.value.close();
    const old = openDb(path);
    rewind(old, 47);
    old.close();
    const upgraded = openStore(path);
    if (!upgraded.ok) throw upgraded.error;
    expect(upgraded.value.prOf('84')).toMatchObject({ value: { number: 2, url: ROW.url, readError: '' } });
    const unread = upgraded.value.prOf('84');
    expect(unread.ok && unread.value?.facts).toBeUndefined();
    upgraded.value.keepPr('84', { facts: FACTS, readError: 'gh missing' });
    upgraded.value.close();
    const reopened = openStore(path);
    if (!reopened.ok) throw reopened.error;
    try { expect(reopened.value.prOf('84')).toMatchObject({ value: { number: 2, facts: FACTS, readError: 'gh missing' } }); }
    finally { reopened.value.close(); }
  });
});
