import { expect, it, vi } from 'vitest';
import { err, ok, type Result } from '../core/result.js';
import { phoneModels } from './phone-models.js';
import { frontPaid } from '../providers/index.js';
import type { Route } from './serve.js';

const FRONTS = { fronts: [{ id: 'acme:cli', paid: 'plan' }, { id: 'acme-api:big', paid: 'API key' }] };
const routed = (list: Result<unknown, string> = ok(FRONTS)) => {
  const set = vi.fn(() => Promise.resolve(ok('front: acme')));
  const route: Route = (method) => (method === 'role.set' ? set : method === 'front.list' ? () => Promise.resolve(list) : null);
  return { set, phone: phoneModels(route) };
};

it('lets a phone pick a row on a plan or an installed CLI, for chat or for a worker role', async () => {
  const { set, phone } = routed();
  for (const role of ['front', 'builder']) expect(await phone('role.set', { role, id: 'acme:cli' })?.({ role, id: 'acme:cli' })).toEqual(ok('front: acme'));
  expect(set).toHaveBeenCalledTimes(2);
});

it('keeps a row billed to an API key at the machine', async () => {
  const { set, phone } = routed();
  const said = await phone('role.set', { role: 'front', id: 'acme-api:big' })?.({ role: 'front', id: 'acme-api:big' });
  expect(said?.ok === false ? said.error : '').toContain('choosing a model billed to an API key is not something a phone may do');
  expect(await phone('role.set', { role: 'builder', id: 'acme-key:hidden' })?.({})).toEqual(err('that model is not in the list this Mac shows'));
  expect(set).not.toHaveBeenCalled();
});

it('keeps a model on a CLI signed in with an API key at the machine, and lets one whose sign-in does not say how it pays be picked', async () => {
  const cli = { id: 'acme:cli', quota: 'plan' } as const;
  const { set, phone } = routed(ok({ fronts: [{ id: 'acme:cli', paid: frontPaid(cli, { billing: 'api' }) }, { id: 'other:cli', paid: frontPaid({ ...cli, id: 'other:cli' }, { billing: null }) }] }));
  const keyed = await phone('role.set', { role: 'front', id: 'acme:cli' })?.({ role: 'front', id: 'acme:cli' });
  expect(keyed?.ok === false ? keyed.error : '').toContain('choosing a model billed to an API key is not something a phone may do');
  expect(await phone('role.set', { role: 'front', id: 'other:cli' })?.({ role: 'front', id: 'other:cli' })).toEqual(ok('front: acme'));
  expect(set).toHaveBeenCalledTimes(1);
});

it('refuses the pick when the list cannot be read, and passes a cleared choice and other calls straight on', async () => {
  const unread = routed(err('no repo attached'));
  expect(await unread.phone('role.set', { role: 'front', id: 'acme:cli' })?.({})).toEqual(err('no repo attached'));
  expect(unread.set).not.toHaveBeenCalled();
  const { set, phone } = routed();
  expect(await phone('role.set', { role: 'builder', id: '' })?.({})).toEqual(ok('front: acme'));
  expect(set).toHaveBeenCalledTimes(1);
  expect(phone('board.list', {})).toBeNull();
});
