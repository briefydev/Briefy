// A vendor that answers anything is reached; a git host that answers it is down is not (a push would only fail again).
import { afterEach, describe, expect, it, vi } from 'vitest';
import { reachable } from './reach.js';

const answering = (status: number | null): void => {
  vi.stubGlobal('fetch', () => (status === null ? Promise.reject(new TypeError('fetch failed')) : Promise.resolve(new Response(null, { status }))));
};
afterEach(() => { vi.unstubAllGlobals(); });

describe('whether a host answers', () => {
  it('takes any answer of a vendor’s API, and an answer below 500 of a git host', async () => {
    const seen: (readonly [number | null, boolean, boolean])[] = [];
    for (const status of [200, 404, 503, null]) {
      answering(status);
      seen.push([status, await reachable('codex'), await reachable('https://github.com')]);
    }
    expect(seen).toEqual([[200, true, true], [404, true, true], [503, true, false], [null, false, false]]);
  });
});
