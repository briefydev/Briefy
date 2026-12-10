import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { ADAPTER_IDS, denialOf, routeCan, type AdapterId, type RouteControls, type WorkerAdapter } from './adapter.js';
import { claudeCodeAdapter, claudeCodeKeyAdapter } from './claude-code.js';
import { codexAdapterFor } from './codex.js';
import { codexNativeAdapterFor } from './codex-native.js';
import { roomOnlyAdapters } from './index.js';
import { rawAdapter } from './raw.js';

describe('what a refused worker is told', () => {
  it('carries the user\'s own words on a typed refusal, and nothing on an allow', () => {
    expect(denialOf('deny')).toBe('denied by the user');
    expect(denialOf({ deny: 'use pnpm, not npm' })).toBe('denied by the user — they said: use pnpm, not npm');
    expect(denialOf('allow')).toBeNull();
    expect(denialOf('always')).toBeNull();
    expect(denialOf({ edit: { command: 'ls' } })).toBeNull();
  });
});

// A control a route lacks used to be a call that resolved and did nothing. Each route now says which it has.
describe('the controls a route declares', () => {
  const VALUES: { readonly [K in keyof RouteControls]: readonly RouteControls[K][] } = { stop: ['turn', 'none'], steer: ['mid-turn', 'none'], permissions: ['per-call', 'at-spawn', 'none'], usage: ['during-turn', 'after-turn', 'none'], spendCap: ['hard', 'advisory'], confinement: ['jail', 'commands', 'none'], egress: ['proxied', 'commands', 'open'] };
  const ROUTE_CONTROLS: readonly (keyof RouteControls)[] = ['stop', 'steer', 'permissions', 'usage', 'spendCap', 'confinement', 'egress'];
  /** The controls the first table prints; the jail's two are the second table's (`docs/how-it-works.md`). */
  const RUNNING: readonly (keyof RouteControls)[] = ['stop', 'steer', 'permissions', 'usage', 'spendCap'];
  const CONTAINED: readonly (keyof RouteControls)[] = ['confinement', 'egress'];
  /** Every route this build can register, whatever is signed in. A key or local worker is made only to be read: `open` never runs. */
  const routes: readonly WorkerAdapter[] = [
    claudeCodeAdapter, claudeCodeKeyAdapter, codexAdapterFor(null), codexNativeAdapterFor(null),
    ...(['raw-openai', 'raw-anthropic', 'raw-ollama'] as const).map((id) => rawAdapter({ id, model: '', window: 0, quota: 'api', open: () => { throw new Error('a route read for its controls opens no provider'); } })),
    ...roomOnlyAdapters(),
  ];
  const routesThatCan = (control: keyof RouteControls): { readonly can: readonly AdapterId[]; readonly cannot: readonly AdapterId[] } => ({
    can: routes.filter((a) => routeCan(a.capability, control)).map((a) => a.capability.id),
    cannot: routes.filter((a) => !routeCan(a.capability, control)).map((a) => a.capability.id),
  });
  const declared = (id: AdapterId): RouteControls => {
    const route = routes.find((a) => a.capability.id === id);
    if (route === undefined) throw new Error(`no route ${id}`);
    return route.capability.controls;
  };

  it('are all seven, on every route this build can register', () => {
    expect(ROUTE_CONTROLS).toHaveLength(Object.keys(VALUES).length);
    // Every adapter id but the scripted dry run, which registers through no login.
    expect(routes.map((a) => a.capability.id).toSorted()).toEqual(ADAPTER_IDS.filter((id) => id !== 'dry-run').toSorted());
    expect(routes).toHaveLength(21);
    const cells = routes.flatMap((a) => ROUTE_CONTROLS.map((control) => ({ id: a.capability.id, control, value: a.capability.controls[control] })));
    expect(cells).toHaveLength(21 * 7);
    const allowed = (control: keyof RouteControls): readonly string[] => VALUES[control];
    expect(cells.filter((c) => !allowed(c.control).includes(c.value))).toEqual([]);
  });

  it('answer which routes can do a thing, and say so of the ones that cannot', () => {
    const stop = routesThatCan('stop');
    expect(stop.can).toEqual(['claude-code', 'claude-code-key', 'codex', 'codex-native']);
    expect(stop.cannot).toHaveLength(17);
    expect(routesThatCan('permissions').can).toEqual(['codex', 'codex-native', 'raw-openai', 'raw-anthropic', 'raw-ollama']);
    for (const id of ['claude-code', 'claude-code-key'] as const) expect(declared(id).permissions).toBe('none');
    expect(routesThatCan('usage').can).toHaveLength(7);
    // Only the plan's installed CLI takes a line into the turn it runs; only the routes whose calls Briefy makes itself
    // hold each one to its room.
    expect(routesThatCan('steer')).toMatchObject({ can: ['claude-code'] });
    expect(routesThatCan('spendCap')).toMatchObject({ can: ['raw-openai', 'raw-anthropic', 'raw-ollama'] });
    expect(routesThatCan('steer').cannot).toHaveLength(20);
  });

  it('are the native session’s own, not the exec route’s by inheritance', () => {
    expect(codexNativeAdapterFor(null).capability.controls).not.toBe(declared('codex'));
    expect(declared('codex-native')).toEqual({ stop: 'turn', steer: 'none', permissions: 'at-spawn', usage: 'after-turn', spendCap: 'advisory', confinement: 'commands', egress: 'commands' });
  });

  it('say none where the worker’s interrupt does nothing', () => {
    for (const id of ['raw-openai', 'raw-anthropic', 'raw-ollama'] as const) expect(routeCan({ controls: declared(id) }, 'stop'), id).toBe(false);
    expect(declared('raw-openai')).toEqual({ stop: 'none', steer: 'none', permissions: 'per-call', usage: 'during-turn', spendCap: 'hard', confinement: 'commands', egress: 'commands' });
  });

  it('match the table the docs print, row for row', () => {
    const doc = readFileSync(new URL('../../docs/how-it-works.md', import.meta.url), 'utf8');
    const table = doc.slice(doc.indexOf('## What Briefy can control on each route'), doc.indexOf('## Under the hood'));
    const rows = [...table.matchAll(/^\| ([^|]+) \| (\S+) \| (\S+) \| (\S+) \| (\S+) \| (\S+) \|$/gmu)].filter((m) => m[1] !== 'Route' && m[1] !== '---').map((m) => m.slice(2, 7));
    // One row a route, in the order the build registers them; routes of one kind share a row.
    const printed = [['codex'], ['codex-native'], ['claude-code'], ['claude-code-key'], ['raw-openai', 'raw-anthropic', 'raw-ollama'], roomOnlyAdapters().map((a) => a.capability.id)] as const;
    expect(rows).toHaveLength(printed.length);
    expect(printed.flat()).toHaveLength(21);
    printed.forEach((ids, row) => { for (const id of ids) expect(RUNNING.map((control) => declared(id)[control]), id).toEqual(rows[row]); });
    // The jail's two, in a table of their own beside it: the same routes, in the same order.
    const contained = [...table.matchAll(/^\| ([^|]+) \| (\S+) \| (\S+) \|$/gmu)].filter((m) => m[1] !== 'Route' && m[1] !== '---');
    expect(contained.map((m) => m[1])).toEqual([...table.matchAll(/^\| ([^|]+) \| (\S+) \| (\S+) \| (\S+) \| (\S+) \| (\S+) \|$/gmu)].map((m) => m[1]).filter((r) => r !== 'Route' && r !== '---'));
    printed.forEach((ids, row) => { for (const id of ids) expect(CONTAINED.map((control) => declared(id)[control]), id).toEqual(contained[row]?.slice(2, 4)); });
  });

  // S1: `jail` only where the agent itself starts inside Briefy's jail — never where it runs outside and sends only its
  // commands in — and the network held whole exactly where the process is.
  it('say the jail holds a route whole only where its agent starts inside it', () => {
    const whole = routes.filter((a) => a.capability.controls.confinement === 'jail').map((a) => a.capability.id);
    expect(whole).toEqual(['codex', ...roomOnlyAdapters().map((a) => a.capability.id)]);
    for (const id of ['codex-native', 'claude-code', 'claude-code-key', 'raw-openai', 'raw-anthropic', 'raw-ollama'] as const) expect([declared(id).confinement, declared(id).egress], id).toEqual(['commands', 'commands']);
    expect(routes.filter((a) => a.capability.controls.egress === 'proxied').map((a) => a.capability.id)).toEqual(whole);
    expect(routesThatCan('confinement').cannot).toEqual([]);
  });
});
