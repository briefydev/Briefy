import { describe, expect, it } from 'vitest';
import { attempt, err, ok, toError, tryCatch } from './result.js';

describe('Result', () => {
  it('ok and err are discriminated by `ok`', () => {
    expect(ok(2)).toEqual({ ok: true, value: 2 });
    expect(err('e')).toEqual({ ok: false, error: 'e' });
  });
  it('attempt converts a synchronous throw into Err', () => {
    const r = attempt((): unknown => JSON.parse('{'));
    expect(r.ok).toBe(false);
    expect(attempt(() => 1)).toEqual({ ok: true, value: 1 });
  });
  it('tryCatch converts throws into Err<Error> without swallowing the cause', async () => {
    const r = await tryCatch(() => Promise.reject(new Error('boom')));
    expect(r.ok).toBe(false);
    if (!r.ok) expect(r.error.message).toBe('boom');
    expect(toError('text').message).toBe('text');
    expect(toError({ code: 1 }).cause).toEqual({ code: 1 });
  });
});
