import { mkdtemp } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { expect, it } from 'vitest';
import { readConfig, writeConfig } from '../core/config.js';
import type { Stamped } from '../core/events.js';
import { isObject } from '../core/schema.js';
import { recordedHarness } from './fixture.js';
import { ok } from '../core/result.js';
import { sealContext, unseal } from '../core/seal.js';
import { fakeGateway, TEST_TOKENS } from './relay-fixture.js';
import { onHost } from '../workers/jail-fixture.js';
import { summaryAt, summaryEvents, summaryOf, summaryRoute, summaryTick } from './relay-summary.js';

const OK = 200;
/** A day as the store holds it: three landed, one task that failed twice, two cards asked and one answered. */
const day = (): { readonly events: readonly Stamped[]; readonly words: { readonly headline: string; readonly lines: readonly string[] } } => {
  const h = recordedHarness();
  for (const taskId of ['1', '2', '3']) h.bus.emit({ type: 'task.merged', taskId, branch: 'b', files: [], auto: false });
  for (const message of ['x', 'again']) h.bus.emit({ type: 'task.failed', taskId: '4', message });
  for (const questionId of ['q1', 'q2']) h.bus.emit({ type: 'question.asked', questionId, text: 'may it?', options: [] });
  h.bus.emit({ type: 'question.answered', questionId: 'q1', answer: 'y' });
  // The bare harness stands in no project; a daemon's events each name theirs.
  const events = summaryEvents(h.store)(0).map((e) => ({ ...e, repo: '/work/shop' }));
  h.store.close();
  return { events, words: { headline: 'Today: 3 landed · 1 failed · 1 card waiting on you', lines: ['shop: 3 landed'] } };
};

it('counts what landed, what failed once per task, and the cards still unanswered; a quiet day is no summary', () => {
  const { events, words } = day();
  expect(summaryOf(events)).toEqual(words);
  expect(summaryOf(events.filter((e) => e.type === 'question.answered' || (e.type === 'question.asked' && e.questionId === 'q1')))).toBeNull();
  expect(summaryOf([])).toBeNull();
});

it('says a goal’s tasks landed on its branch, each once, apart from what was merged', () => {
  const h = recordedHarness();
  const landing = (taskId: string, outcome: 'landed' | 'conflict'): void => { h.bus.emit({ type: 'goal.landed', goalId: 'g1', taskId, outcome, detail: '', fixTaskId: '' }); };
  landing('5', 'landed');
  landing('6', 'landed');
  landing('6', 'landed');
  landing('7', 'conflict');
  const parts = summaryEvents(h.store)(0);
  expect(summaryOf(parts)?.headline).toBe('Today: 2 landed on a goal’s branch');
  h.bus.emit({ type: 'task.merged', taskId: '1', branch: 'b', files: [], auto: false });
  expect(summaryOf(summaryEvents(h.store)(0))?.headline).toBe('Today: 1 landed · 2 landed on a goal’s branch');
  h.store.close();
});

it('counts a whole goal merged, apart from the tasks, and names its project', () => {
  const h = recordedHarness();
  const inShop = () => summaryOf(summaryEvents(h.store)(0).map((e) => ({ ...e, repo: '/work/shop' })));
  h.bus.emit({ type: 'goal.merged', goalId: 'g1', branch: 'feat/checkout' });
  expect(inShop()).toEqual({ headline: 'Today: 1 goal landed', lines: ['shop: 1 landed'] });
  h.bus.emit({ type: 'goal.merged', goalId: 'g2', branch: 'feat/search' });
  h.bus.emit({ type: 'task.merged', taskId: '1', branch: 'b', files: [], auto: false });
  expect(inShop()).toEqual({ headline: 'Today: 1 landed · 2 goals landed', lines: ['shop: 3 landed'] });
  h.store.close();
});

onHost('a phone names the time; the summary goes once at that time, sealed, and not again that day', async () => {
  const path = join(await mkdtemp(join(tmpdir(), 'summary-')), 'config.json');
  const sealKey = TEST_TOKENS.sealKey;
  const noon = new Date(2026, 10, 23, 12, 0, 0).getTime(), evening = new Date(2026, 10, 23, 18, 30, 0).getTime();
  await writeConfig(path, { relay: { ...(await readConfig(path)).relay, pushTickets: ['phone'] } });
  const route = summaryRoute(() => () => Promise.resolve(ok('routed')), path);
  expect((await route('push.summary', {})?.({ at: '25:00' }))?.ok).toBe(false);
  expect(await route('status', {})?.({})).toEqual(ok('routed'));
  const g = await fakeGateway(() => ({ status: OK, text: 'ok' }));
  const asked: number[] = [];
  const { events: DAY, words } = day();
  const o = (now: number) => ({ id: 'mac', sealKey, path, gateway: g.url, log: () => undefined, tickets: () => Promise.resolve(['phone']), spend: () => Promise.resolve(), events: (from: number) => { asked.push(from); return DAY; }, now: () => now });
  try {
    // No time named: nothing is sent.
    await summaryTick(o(evening), new Map());
    expect(g.got).toHaveLength(0);
    // Named at noon for 18:00: the first one waits for 18:00, though 18:00 "was" yesterday too.
    expect(await summaryAt(path, { at: '18:00' }, noon)).toEqual(ok('daily summary at 18:00'));
    await summaryTick(o(noon + 1), new Map());
    expect(g.got).toHaveLength(0);
    await summaryTick(o(evening), new Map());
    await summaryTick(o(evening + 60_000), new Map());
    expect(g.got).toHaveLength(1);
    const sent: unknown = JSON.parse(g.got[0] ?? '{}');
    if (!isObject(sent) || typeof sent['box'] !== 'string') throw new Error('nothing sealed was sent');
    expect([sent['ticket'], sent['category']]).toEqual(['phone', 'open']);
    expect(await unseal(sealKey, sealContext.event('mac'), sent['box'])).toEqual(ok({ repo: '', question: `summary-${String(new Date(2026, 10, 23, 18, 0, 0).getTime())}`, headline: words.headline, options: [], summary: true, lines: words.lines }));
    // The day it read: the 24 hours before 18:00.
    expect(asked).toEqual([new Date(2026, 10, 22, 18, 0, 0).getTime()]);
    expect((await route('push.summary', {})?.({ at: '' }))).toEqual(ok('no daily summary'));
  } finally { g.close(); }
});

// 2026-11-27: the relay was read first and written whole after, so what another write changed in between was undone.
it('a time of day named, and a day marked, keep the ticket a phone registers at that moment', async () => {
  const path = join(await mkdtemp(join(tmpdir(), 'summary-turn-')), 'config.json');
  const noon = new Date(2026, 10, 23, 12, 0, 0).getTime(), evening = new Date(2026, 10, 23, 18, 30, 0).getTime();
  const registers = (ticket: string): Promise<unknown> => writeConfig(path, ({ relay }) => ({ relay: { ...relay, pushTickets: [...relay.pushTickets, ticket] } }));
  await Promise.all([summaryAt(path, { at: '18:00' }, noon), registers('first')]);
  expect((await readConfig(path)).relay).toMatchObject({ summaryAt: '18:00', summarySent: noon, pushTickets: ['first'] });
  // A quiet day: the day is marked and nothing is sent, so no gateway is asked.
  const quiet = { id: 'mac', sealKey: TEST_TOKENS.sealKey, path, gateway: 'http://127.0.0.1:1', log: () => undefined, tickets: () => Promise.resolve(['first']), spend: () => Promise.resolve(), events: () => [], now: () => evening };
  await Promise.all([summaryTick(quiet, new Map()), registers('second')]);
  expect((await readConfig(path)).relay).toMatchObject({ summarySent: evening, pushTickets: ['first', 'second'] });
});
