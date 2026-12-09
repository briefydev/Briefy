// REST readback is authoritative only for the captured repository, PR, refs, head and coherent terminal state.
import { describe, expect, it, vi } from 'vitest';
import { ok } from '../core/result.js';
import type { Gh } from './gh.js';
import { droppedPublication, publicationObservation, publicationRemote } from './pr-publication-remote.js';
import type { PublicationIntent } from './pr-publication.js';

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

// A restart said "waited for the network" of every interrupted publication; it says what was recorded, and its way on.
describe('what a restart left a publication waiting on', () => {
  const intent = (state: PublicationIntent['state'], update?: PublicationIntent['update']) => ({ state, head: 'change', sha: head, workId: '4', ...(update === undefined ? {} : { update }) });
  const waited = 'its PR waited for the network when Briefy restarted';
  it('names the interrupted step, keeps the network line for a network wait, and never offers a second push', () => {
    expect(droppedPublication('4', null, { kept: false, waited })).toBe(`${waited} — /pr 4 opens it`);
    expect(droppedPublication('4', intent('planned'), { kept: false, waited })).toBe(`${waited} — /pr 4 opens it`);
    expect(droppedPublication('4', intent('planned'), { kept: false, waited: null })).toBe('its PR publication was interrupted when Briefy restarted, before anything was sent — /pr 4 opens it');
    expect(droppedPublication('4', intent('pushed'), { kept: true, waited: null })).toBe('its PR publication was interrupted when Briefy restarted, after its branch was pushed, before the PR was made — /pr 4 reconciles it');
    expect(droppedPublication('4', intent('pushing'), { kept: false, waited })).toBe(`its PR branch push was interrupted when Briefy restarted, and Briefy never sends a recorded push again — push ${head.slice(0, 12)} to change yourself, then /pr 4 finds it`);
    expect(droppedPublication('4', intent('creating'), { kept: false, waited: null })).toBe('its PR creation was interrupted when Briefy restarted — /pr 4 looks for the PR it may have made, never makes another');
    expect(droppedPublication('4', intent('creating', { number: 7, url: 'u', prior: 'p', remoteBody: 'b' }), { kept: true, waited: null })).toBe('its PR update was interrupted when Briefy restarted — /pr 4 reconciles it by reading the PR back, never editing it twice');
  });
});
