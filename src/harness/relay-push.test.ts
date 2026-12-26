import { mkdtemp } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { z } from 'zod';
import { readConfig } from '../core/config.js';
import { createBus } from '../core/events.js';
import { ok } from '../core/result.js';
import { sealContext, unseal } from '../core/seal.js';
import { fakeGateway, TEST_TOKENS } from './relay-fixture.js';
import { keepEnded } from './relay-activity.js';
import { relayKeys, watchRelay } from './relay-keys.js';
import { familyOf, pushRoute, spendTicket, startPushing } from './relay-push.js';
import { onHost } from '../workers/jail-fixture.js';
import { doorsMap } from '../providers/openai-fixture.js';

describe('which buttons a pushed card may carry', () => {
  it('is the app\'s families: a permission\'s light answers, a yes or no, and every other card opens', () => {
    expect(familyOf({ kind: 'permission', options: ['allow', 'deny', 'always'] })).toBe('permission');
    expect(familyOf({ options: ['y', 'n'] })).toBe('confirmation');
    expect(familyOf({ options: ['y', 'n'], several: true })).toBe('open');
    expect(familyOf({ kind: 'plan', options: ['Yes, and use auto mode', 'No, drop this plan'] })).toBe('open');
    expect(familyOf({ options: [] })).toBe('open');
    // No answer from the Lock Screen to a card only the terminal at the computer answers.
    expect([familyOf({ kind: 'permission', options: ['allow', 'deny', 'always'], here: true }), familyOf({ options: ['y', 'n'], here: true })]).toEqual(['open', 'open']);
  });
});

const OK = 200;

describe('a card asked, pushed', () => {
  onHost('reaches the gateway once per ticket, sealed, its words never in the clear — and a secret card never', async () => {
    const gateway = await fakeGateway(() => ({ status: OK, text: '{}' }));
    const { got } = gateway;
    const bus = createBus();
    const stop = startPushing({ bus, id: 'mac', sealKey: TEST_TOKENS.sealKey, tickets: () => Promise.resolve(['t1', 't2']), spend: () => Promise.resolve(), gateway: gateway.url, log: () => undefined });
    bus.emit({ type: 'question.asked', questionId: 'q7', text: 'may codex run npm install?\nin this worktree', options: ['y', 'n'], taskId: '42' });
    bus.emit({ type: 'question.asked', questionId: 'q9', text: 'may codex push?', options: ['y', 'n'], here: true });
    bus.emit({ type: 'question.asked', questionId: 'q8', text: 'the password', options: [], secret: true });
    await new Promise((resolve) => setTimeout(resolve, 300));
    stop();
    gateway.close();
    expect(got).toHaveLength(4);
    const opened = async (questionId: string): Promise<unknown> => {
      const { box } = z.object({ box: z.string() }).parse(JSON.parse(got.find((body) => body.includes(`${questionId}@mac`)) ?? '{}'));
      return unseal(TEST_TOKENS.sealKey, sealContext.event('mac'), box);
    };
    const sent: unknown = JSON.parse(got.find((body) => body.includes('q7@mac')) ?? '{}');
    expect(sent).toMatchObject({ category: 'confirmation', collapse: 'q7@mac' });
    expect(got.map((body) => z.object({ ticket: z.string() }).parse(JSON.parse(body)).ticket).toSorted()).toEqual(['t1', 't1', 't2', 't2']);
    expect(got.join('')).not.toContain('npm install');
    expect(await opened('q9')).toEqual(ok({ repo: '', question: 'q9', headline: 'may codex push?', here: true, options: [] }));
    expect(await opened('q7')).toEqual(ok({ repo: '', question: 'q7', headline: 'may codex run npm install?', options: ['y', 'n'], taskId: '42' }));
  });
});

// A ticket refused for good (410, 401) is dropped; one whose Briefy Pro ended (402) is kept and rests six hours, as it
// may be renewed with the app never opened (2026-11-24). Each is said once, and a burst after it skips it.
describe('a ticket the gateway refuses', () => {
  onHost('is dropped on 410 or 401 and rests on 402, said once however many cards follow; the others still get theirs', async () => {
    const ticketOf = (body: string): string => {
      const sent: unknown = JSON.parse(body);
      return typeof sent === 'object' && sent !== null && 'ticket' in sent ? String(sent.ticket) : '';
    };
    const gateway = await fakeGateway((body) => {
      const t = ticketOf(body);
      return t === 'ended' ? { status: 402, text: 'Briefy Pro has ended' } : t === 'gone' ? { status: 410, text: 'the phone left' } : t === 'unsigned' ? { status: 401, text: 'not a ticket' } : { status: OK, text: 'sent' };
    });
    const path = join(await mkdtemp(join(tmpdir(), 'spend-')), 'config.json');
    const route = pushRoute(() => null, path);
    for (const ticket of ['ended', 'ok', 'gone', 'unsigned']) await route('push.register', {})?.({ ticket });
    const lines: string[] = [];
    let now = 1_000;
    const bus = createBus();
    const stop = startPushing({ now: () => now, bus, id: 'mac', sealKey: TEST_TOKENS.sealKey, tickets: async () => (await readConfig(path)).relay.pushTickets, spend: (ticket) => spendTicket(path, ticket), gateway: gateway.url, log: (line) => lines.push(line) });
    const ask = async (q: string): Promise<void> => {
      bus.emit({ type: 'question.asked', questionId: q, text: 'may codex run npm install?', options: ['y', 'n'] });
      await new Promise((resolve) => setTimeout(resolve, 0));
    };
    // A push that must arrive is waited for by its count; the 300 ms after it only lets the rest of a burst land. On a
    // loaded machine the fixed wait alone lost the last push: three of four, on main's nightly run and on a pull
    // request's the same day (2026-11-26).
    const arrived = (n: number): Promise<void> => expect.poll(() => gateway.got.map(ticketOf).filter((t) => t === 'ok'), { timeout: 5000 }).toHaveLength(n);
    // Three cards at once: each may reach a spent ticket before it is dropped, and still it is said once.
    for (const q of ['q1', 'q2', 'q3']) await ask(q);
    await arrived(3);
    await new Promise((resolve) => setTimeout(resolve, 300));
    const burst = gateway.got.length;
    await ask('q4');
    await arrived(4);
    await new Promise((resolve) => setTimeout(resolve, 300));
    const before = gateway.got.length;
    now += 6 * 3_600_000;
    await ask('q5');
    await new Promise((resolve) => setTimeout(resolve, 300));
    stop();
    gateway.close();
    const got = gateway.got.map(ticketOf);
    expect(got.filter((t) => t === 'ok')).toHaveLength(5);
    expect(got.slice(burst, before)).toEqual(['ok']);
    expect(got.slice(before)).toEqual(['ended', 'ok']);
    // The resting one again, once its six hours were over.
    for (const [status, times] of [['402', 2], ['410', 1], ['401', 1]] as const) expect(lines.filter((l) => l.includes(status))).toHaveLength(times);
    expect(lines).toHaveLength(4);
    expect((await readConfig(path)).relay.pushTickets).toEqual(['ended', 'ok']);
    // The phone registers again, with the ticket the gateway gave it now.
    await route('push.register', {})?.({ ticket: 'renewed' });
    expect((await readConfig(path)).relay.pushTickets).toEqual(['ended', 'ok', 'renewed']);
  });
});

// 2026-11-27: each change read the file, then asked for its write; the later write put back what the earlier took out.
describe('tickets changed at once', () => {
  it('keep every change: three registered, then two spent and one more registered, none undoing another', async () => {
    const path = join(await mkdtemp(join(tmpdir(), 'at-once-')), 'config.json');
    const register = pushRoute(() => null, path)('push.register', {});
    if (register === null) throw new Error('push.register has no route');
    await Promise.all(['ended', 'ok', 'gone'].map((ticket) => register({ ticket })));
    expect((await readConfig(path)).relay.pushTickets).toEqual(['ended', 'ok', 'gone']);
    await Promise.all([spendTicket(path, 'ended'), register({ ticket: 'new' }), spendTicket(path, 'gone')]);
    expect((await readConfig(path)).relay.pushTickets).toEqual(['ok', 'new']);
  });
});

describe('push.register from a phone', () => {
  it('drops every ticket spent at the same moment', async () => {
    const path = join(await mkdtemp(join(tmpdir(), 'at-once-')), 'config.json');
    for (const ticket of ['a', 'b', 'c']) await pushRoute(() => null, path)('push.register', {})?.({ ticket });
    await Promise.all(['a', 'b', 'c'].map((t) => spendTicket(path, t)));
    expect((await readConfig(path)).relay.pushTickets).toEqual([]);
  });

  it('keeps its ticket once, beside the relay keys, and passes every other call on', async () => {
    const path = join(await mkdtemp(join(tmpdir(), 'push-')), 'config.json');
    const route = pushRoute(() => () => Promise.resolve(ok('routed')), path);
    expect(await route('push.register', {})?.({ ticket: 'abc' })).toEqual(ok(true));
    expect(await route('push.register', {})?.({ ticket: 'abc' })).toEqual(ok(true));
    expect((await readConfig(path)).relay.pushTickets).toEqual(['abc']);
    expect((await route('push.register', {})?.({}))?.ok).toBe(false);
    expect(await route('status', {})?.({})).toEqual(ok('routed'));
  });

  it('keeps one ticket a phone, however many times it is minted; another phone, environment or kind is its own', async () => {
    const path = join(await mkdtemp(join(tmpdir(), 'push-')), 'config.json');
    const route = pushRoute(() => null, path);
    const minted = (body: Record<string, unknown>): string => `${Buffer.from(JSON.stringify(body)).toString('base64url')}.sig`;
    const first = minted({ d: 'aa', s: false, m: 'mac', e: 1 }), again = minted({ d: 'aa', s: false, m: 'mac', e: 2 });
    const others = [minted({ d: 'bb', s: false }), minted({ d: 'aa', s: true }), minted({ d: 'aa', s: false, k: 'a' }), 'unreadable', 'unreadable-2'];
    for (const ticket of [first, ...others, again, 'unreadable']) await route('push.register', {})?.({ ticket });
    expect((await readConfig(path)).relay.pushTickets).toEqual([...others.filter((t) => t !== 'unreadable'), again, 'unreadable']);
  });
});

describe('the relay watch, as a push ticket is kept', () => {
  it('keeps its dial: a ticket, or an activity that ended, is no reason to hang up', async () => {
    const path = join(await mkdtemp(join(tmpdir(), 'watch-')), 'config.json');
    const doors = doorsMap();
    const made = await relayKeys(path, doors, 'http://127.0.0.1:1');
    expect(made.ok).toBe(true);
    let starts = 0;
    const watch = watchRelay({ path, log: () => undefined, doors, everyMs: 20, start: () => ((starts += 1), { stop: () => undefined, connects: () => 0, phone: () => false, cut: () => Promise.resolve() }) });
    await new Promise((resolve) => setTimeout(resolve, 100));
    await pushRoute(() => null, path)('push.register', {})?.({ ticket: 't' });
    await keepEnded(path, 1);
    await new Promise((resolve) => setTimeout(resolve, 100));
    watch.stop();
    expect(starts).toBe(1);
  });
});
