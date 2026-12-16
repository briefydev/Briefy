// REST readback is authoritative only for the captured repository, PR, refs, head and coherent terminal state.
import { describe, expect, it, vi } from 'vitest';
import { ok } from '../core/result.js';
import type { Gh } from './gh.js';
import { findOpen, publicationObservation, publicationRemote } from './pr-publication-remote.js';

const head = 'a'.repeat(40), base = 'b'.repeat(40), merged = 'c'.repeat(40);
const target = { target: 'github.com/o/r', head: 'change', base: 'main', sha: head };
const observation = () => ({ number: 12, html_url: 'https://github.com/o/r/pull/12', body: 'captured body', state: 'closed', merged_at: '2026-11-10T10:00:00Z', merge_commit_sha: merged, head: { ref: 'change', sha: head, repo: { full_name: 'o/r' } }, base: { ref: 'main', sha: base, repo: { full_name: 'o/r' } } });
const reader = (value: unknown) => vi.fn<Gh>(() => Promise.resolve(ok(JSON.stringify(value))));

describe('authoritative PR lifecycle readback', () => {
  it('distinguishes open, closed and merged and keeps the observed base and merge SHA', async () => {
    const gh = reader(observation());
    expect(await publicationObservation(gh, '/r', target, 12)).toEqual({ ok: true, value: { body: 'captured body', state: 'merged', headSha: head, baseSha: base, mergedSha: merged } });
    expect(gh).toHaveBeenCalledWith('/r', ['api', '--hostname', 'github.com', 'repos/o/r/pulls/12']);
    expect((await publicationRemote(gh, '/r', target, 12)).ok).toBe(false);
    const closed = { ...observation(), merged_at: null, merge_commit_sha: null };
    expect(await publicationObservation(reader(closed), '/r', target, 12)).toMatchObject({ value: { state: 'closed' } });
    expect(await publicationObservation(reader({ ...closed, state: 'open' }), '/r', target, 12)).toMatchObject({ value: { state: 'open' } });
  });

  it.each([
    ['another PR', { number: 13 }],
    ['another URL', { html_url: 'https://github.com/other/r/pull/12' }],
    ['another base repository', { base: { ref: 'main', sha: base, repo: { full_name: 'other/r' } } }],
    ['another head repository', { head: { ref: 'change', sha: head, repo: { full_name: 'other/r' } } }],
    ['another head', { head: { ref: 'change', sha: base, repo: { full_name: 'o/r' } } }],
    ['another base ref', { base: { ref: 'elsewhere', sha: base, repo: { full_name: 'o/r' } } }],
    ['an open merged PR', { state: 'open' }],
    ['an invalid merge timestamp', { merged_at: 'yesterday' }],
    ['a missing merge SHA', { merge_commit_sha: null }],
    ['a malformed merge SHA', { merge_commit_sha: 'not-a-sha' }],
  ])('refuses %s without certifying a merge', async (_name, patch) => {
    expect((await publicationObservation(reader({ ...observation(), ...patch }), '/r', target, 12)).ok).toBe(false);
  });
});

describe('the open pull request of a branch, as GitHub lists it', () => {
  const row = (patch: object = {}) => ({ number: 12, url: 'https://github.com/o/r/pull/12', baseRefName: 'main', isCrossRepository: false, ...patch });
  it('takes this branch into this base, leaves a fork’s branch of the same name, and names one into another base', async () => {
    const found = (rows: unknown) => findOpen(reader(rows), '/r', target);
    expect(await found([])).toEqual(ok(null));
    expect(await found([row()])).toEqual(ok({ number: 12, url: 'https://github.com/o/r/pull/12', base: 'main', adopted: true }));
    expect(await found([row({ isCrossRepository: true })])).toEqual(ok(null));
    const other = await found([row({ baseRefName: 'dev' })]);
    expect(other.ok ? '' : other.error).toBe('PR #12 is already open for change, into dev and not main · https://github.com/o/r/pull/12');
    expect((await found({ message: 'not a list' })).ok).toBe(false);
  });
});
