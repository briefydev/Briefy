import { expect, it } from 'vitest';
import { err, ok } from '../core/result.js';
import { checkpointFollows } from './adapter.js';
import { nativeRequestBinding } from './native-request.js';

it('keeps unchanged turns on one assignment but never refreshes its request', () => {
  let current = 'first';
  const authority = nativeRequestBinding({ required: true });
  expect(authority.bind({ expected: 'first', current: () => ok(current) }).ok).toBe(true);
  expect(authority.bind({ expected: 'first', current: () => ok(current) }).ok).toBe(true);
  current = 'steered';
  expect(authority.bind({ expected: current, current: () => ok(current) }).ok).toBe(false);
  current = 'first';
  expect(authority.check().ok).toBe(false);
  expect(authority.bind({ expected: current, current: () => ok(current) }).ok).toBe(false);
});

it.each(['missing', 'empty', 'unreadable', 'throws'] as const)('refuses unknown request authority (%s)', (kind) => {
  const authority = nativeRequestBinding({ required: true });
  const current = () => { if (kind === 'throws') throw new Error('read failed'); return err('read failed'); };
  expect(authority.bind(kind === 'missing' ? undefined : { expected: kind === 'empty' ? '' : 'first', current }).ok).toBe(false);
  expect(authority.bind({ expected: 'first', current: () => ok('first') }).ok).toBe(false);
});

it.each(['different', 'missing'] as const)('refuses a later %s proof even while the original store is unchanged', (kind) => {
  const authority = nativeRequestBinding({ required: true });
  const original = { expected: 'original', current: () => ok('original') };
  expect(authority.bind(original).ok).toBe(true);
  expect(authority.bind(kind === 'missing' ? undefined : { expected: 'different', current: () => ok('different') }).ok).toBe(false);
  expect(authority.bind(original).ok).toBe(false);
});

it('records the frozen expected request rather than a mutable incoming options object', () => {
  const incoming = { expected: 'original', current: () => ok('original') };
  const authority = nativeRequestBinding({ required: true });
  expect(authority.bind(incoming).ok).toBe(true);
  incoming.expected = 'mutated';
  expect(authority.expected()).toBe('original');
  expect(authority.check().ok).toBe(true);
  expect(authority.bind(incoming).ok).toBe(false);
});

it('lets a checkpoint follow a changed request on every route but the one bound to its first', () => {
  expect([checkpointFollows('raw-openai', true), checkpointFollows('codex-native', true), checkpointFollows('raw-openai', undefined)]).toEqual([true, false, false]);
});
