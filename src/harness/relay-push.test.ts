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
import { describePermission } from '../workers/describe.js';
import { onHost } from '../workers/jail-fixture.js';
import { doorsMap } from '../providers/openai-fixture.js';

describe('which buttons a pushed card may carry', () => {
  it('is the app\'s families: a permission\'s light answers, a yes or no, and every other card opens', () => {
    expect(familyOf({ text: 'w1: npm test', kind: 'permission', options: ['allow', 'deny', 'always'] })).toBe('permission');
    expect(familyOf({ text: 'Carry on?', options: ['y', 'n'] })).toBe('confirmation');
    expect(familyOf({ text: 'The plan', kind: 'plan', options: ['Yes, and use auto mode', 'No, drop this plan'] })).toBe('open');
    expect(familyOf({ text: 'Which one?', options: [] })).toBe('open');
  });

  it.each([
    ['a second line', 'w1: npm test\nin this worktree'],
    ['a carriage return', 'w1: npm test\rin this worktree'],
    ['a mark that turns the reading direction', 'w1: run: npm \u202Etest'],
    ['more than an alert holds', `w1: ${'x'.repeat(160)}`],
  ])('is none for a card with %s: it opens, where the whole card is read', (_, text) => {
    expect(familyOf({ text, kind: 'permission', options: ['allow', 'deny', 'always'] })).toBe('open');
    expect(familyOf({ text, options: ['y', 'n'] })).toBe('open');
  });

  it('is none where the card carries more than its line: a file\'s change, a run\'s folder, or what an answer costs or makes true', () => {
    const asked = { kind: 'permission' as const, options: ['allow', 'deny'] };
    const edit = describePermission('Edit', { file_path: 'src/a.ts', old_string: 'a', new_string: 'b' });
    expect(familyOf({ ...asked, text: `w1: ${edit.what}`, input: edit.input })).toBe('open');
    const outside = { command: 'make', cwd: '/work' };
    expect(familyOf({ ...asked, text: 'w1: run outside the sandbox: make', input: outside })).toBe('open');
    const beside = describePermission('Bash', { command: 'npm test', dangerouslyDisableSandbox: true });
    expect(familyOf({ ...asked, text: `w1: ${beside.what}`, input: beside.input })).toBe('open');
    const named = describePermission('mcp__files__apply', { command: 'create', content: 'b' });
    expect(familyOf({ ...asked, text: `w1: ${named.what}`, input: named.input })).toBe('open');
    expect(familyOf({ text: 'Set it up?', options: ['y', 'n'], consequences: { y: 'writes three files' } })).toBe('open');
    expect(familyOf({ text: 'Sign in?', options: ['y', 'n'], outcomes: { y: 'signing in' } })).toBe('open');
  });

  it.each([
    ['a command', 'Bash', { command: 'npm test', description: 'Run the tests' }],
    ['another tool\'s call', 'WebFetch', { url: 'https://example.com' }],
  ])('are still there for %s its line holds', (_, tool, input) => {
    const req = describePermission(tool, input);
    expect(familyOf({ text: `w1: ${req.what}`, input: req.input, kind: 'permission', options: ['allow', 'deny'] })).toBe('permission');
  });

  it('are still there for a line that just fits, a line break at its end aside', () => {
    expect(familyOf({ text: `${'x'.repeat(160)}\n`, options: ['y', 'n'] })).toBe('confirmation');
  });
});

const OK = 200;

describe('a card asked, pushed', () => {
  onHost('reaches the gateway once per ticket, sealed, its words never in the clear — and a secret card never', async () => {
    const gateway = await fakeGateway(() => ({ status: OK, text: '{}' }));
    const { got } = gateway;
    const bus = createBus();
    const stop = startPushing({ bus, id: 'mac', sealKey: TEST_TOKENS.sealKey, tickets: () => Promise.resolve(['t1', 't2']), spend: () => Promise.resolve(), gateway: gateway.url, log: () => undefined });
    bus.emit({ type: 'question.asked', questionId: 'q7', text: 'may codex run npm install?', options: ['y', 'n'], taskId: '42' });
    bus.emit({ type: 'question.asked', questionId: 'q8', text: 'the password', options: [], secret: true });
    await new Promise((resolve) => setTimeout(resolve, 300));
    stop();
    gateway.close();
    expect(got).toHaveLength(2);
    const sent: unknown = JSON.parse(got[0] ?? '{}');
    expect(sent).toMatchObject({ ticket: 't1', category: 'confirmation', collapse: 'q7@mac' });
    expect(got[0]).not.toContain('npm install');
    const box = typeof sent === 'object' && sent !== null && 'box' in sent && typeof sent.box === 'string' ? sent.box : '';
    expect(await unseal(TEST_TOKENS.sealKey, sealContext.event('mac'), box)).toEqual(ok({ repo: '', question: 'q7', headline: 'may codex run npm install?', options: ['y', 'n'], taskId: '42' }));
  });
});

describe('what the phone opens', () => {
  onHost('is a line cut with an ellipsis where the card is longer, and never an "always" beside a line', async () => {
    const gateway = await fakeGateway(() => ({ status: OK, text: '{}' })), bus = createBus();
    const stop = startPushing({ bus, id: 'mac', sealKey: TEST_TOKENS.sealKey, tickets: () => Promise.resolve(['t1']), spend: () => Promise.resolve(), gateway: gateway.url, log: () => undefined });
    const asked = { type: 'question.asked' as const, kind: 'permission' as const, options: ['allow', 'deny', 'always'] };
    bus.emit({ ...asked, questionId: 'long', text: `w1: run: ${'😀'.repeat(200)}` });
    bus.emit({ ...asked, questionId: 'short', text: 'w1: run: npm test' });
    await expect.poll(() => gateway.got.length).toBe(2);
    stop();
    gateway.close();
    const opened = await Promise.all(gateway.got.map(async (body) => {
      const { box, category } = z.object({ box: z.string(), category: z.string() }).parse(JSON.parse(body));
      return { category, card: await unseal(TEST_TOKENS.sealKey, sealContext.event('mac'), box) };
    }));
    expect(opened).toEqual(expect.arrayContaining([
      { category: 'open', card: ok({ repo: '', question: 'long', headline: `w1: run: ${'😀'.repeat(150)}…`, options: ['allow', 'deny', 'always'] }) },
      { category: 'permission', card: ok({ repo: '', question: 'short', headline: 'w1: run: npm test', options: ['allow', 'deny'] }) },
    ]));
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
    const watch = watchRelay({ path, log: () => undefined, doors, everyMs: 20, start: () => ((starts += 1), { stop: () => undefined, connects: () => 0, phone: () => false }) });
    await new Promise((resolve) => setTimeout(resolve, 100));
    await pushRoute(() => null, path)('push.register', {})?.({ ticket: 't' });
    await keepEnded(path, 1);
    await new Promise((resolve) => setTimeout(resolve, 100));
    watch.stop();
    expect(starts).toBe(1);
  });
});
