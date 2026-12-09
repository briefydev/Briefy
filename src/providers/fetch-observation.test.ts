import { describe, expect, it } from 'vitest';
import { observeFetch, type FetchTransport } from './fetch-observation.js';

const response = (): Response => new Response('answer');
describe('per-invocation transport observation', () => {
  it('forwards exact arguments and proves only one nonredirected fetch', async () => {
    const calls: Parameters<typeof fetch>[] = [];
    const transport: FetchTransport = (...args) => { calls.push(args); return Promise.resolve(response()); };
    const observed = observeFetch(transport), init = { method: 'POST', body: 'same bytes' };
    await observed.fetch('https://example.invalid', init);
    expect(calls).toEqual([['https://example.invalid', init]]);
    expect(calls[0]?.[1]).toBe(init);
    expect(observed.coverage()).toBe('single-observed-fetch');
  });

  it('keeps concurrent invocation counts independent and refuses retry coverage', async () => {
    const transport: FetchTransport = () => Promise.resolve(response());
    const first = observeFetch(transport), second = observeFetch(transport);
    await Promise.all([first.fetch('https://example.invalid'), second.fetch('https://example.invalid')]);
    await first.fetch('https://example.invalid');
    expect(first.coverage()).toBe(null);
    expect([first.retries(), second.retries()]).toEqual([1, 0]);
    expect(second.coverage()).toBe('single-observed-fetch');
  });

  it('does not turn a redirected fetch into single-attempt coverage', async () => {
    const redirected = response(); Object.defineProperty(redirected, 'redirected', { value: true });
    const observed = observeFetch(() => Promise.resolve(redirected));
    await observed.fetch('https://example.invalid');
    await observed.fetch('https://example.invalid');
    expect([observed.coverage(), observed.retries()]).toEqual([null, 0]);
  });
});
