// A chat line the network lost goes again by itself when the network is back — and only while it is still the
// owner's newest line (the owner, 2026-09-25: "it should work automatically when internet is back").
import { describe, expect, it, vi } from 'vitest';
import { createBus, type EventBus } from '../core/events.js';
import { bootWithoutOwnCalls } from './own-calls-fixture.js';
import { NOTHING_SIGNED_IN } from '../providers/auth.js';
import { KEYS } from '../providers/keys.js';
import { offlineCandidate } from '../providers/offline.js';
import { EMPTY_USAGE, lastUserContent, type Provider } from '../providers/types.js';
import { until } from '../workers/fixture.js';
import { LIMIT_LEAD, LOST_LEAD, planShut, whenOnline } from './front-offline.js';
import { onlyModel } from './model-fixture.js';
import type { Net } from './offline.js';

const LOST = "API Error: Can't reach the API server — check your internet or DNS (ENOTFOUND)";
const WAIT_MS = 5_000;
const QUIET_MS = 50;

/** The chat on the codex plan (`codex-thread`), which fails while `failing.now` and answers after; each turn's newest
 *  message goes onto `sent`. Codex's words for a spent plan as the chat heard them in S128: the network's, and a 401 —
 *  a lapsed login's. */
const sent: string[] = [];
const failing = { now: true };
const CHAT = 'codex-thread:m';
const SPENT_CHAT = 'stream disconnected before completion: unexpected status 401 Unauthorized: You have hit your usage limit';
const limitedChat = (): Provider => ({
  ...offlineCandidate().open(),
  keepsHistory: true,
  // eslint-disable-next-line @typescript-eslint/require-await
  async *stream(req) {
    sent.push(lastUserContent(req.messages));
    if (failing.now) {
      yield { type: 'error', message: SPENT_CHAT };
      return;
    }
    yield { type: 'delta', text: 'answered' };
    yield { type: 'done', usage: EMPTY_USAGE, finish: 'stop', providerTtftMs: 0 };
  },
});
vi.mock(import('../providers/index.js'), async (importOriginal) => ({ ...(await importOriginal()), candidates: () => onlyModel(CHAT, limitedChat) }));
// The network always answers, at once: what holds a line here is the plan, never the network or a five-second poll.
vi.mock(import('./offline.js'), async (importOriginal) => ({ ...(await importOriginal()), NET: { probe: () => Promise.resolve(true), everyMs: 5 } }));

/** A network down for `downFor` asks, then up. */
const net = (downFor: number): Net => {
  let asked = 0;
  return { everyMs: 1, probe: () => Promise.resolve((asked += 1) > downFor) };
};

describe('a chat line the network lost', () => {
  it('goes again once the API answers', async () => {
    const leads: string[] = [];
    whenOnline({ error: LOST, front: 'a', net: net(3), stale: () => false, again: (lead) => leads.push(lead) });
    expect(await until(() => leads.length === 1, WAIT_MS)).toBe(true);
    expect(leads).toEqual([LOST_LEAD]);
  });

  it('stays gone once the owner typed something newer, and never goes for an error that was not the network', async () => {
    let sent = 0;
    whenOnline({ error: LOST, front: 'a', net: net(3), stale: () => true, again: () => (sent += 1) });
    whenOnline({ error: 'the model refused', front: 'a', net: net(0), stale: () => false, again: () => (sent += 1) });
    await new Promise((resolve) => setTimeout(resolve, QUIET_MS));
    expect(sent).toBe(0);
  });
});

// S128: on a plan limit the chat retried every ~20 s (~20 times, turn.error + login.lapsed) instead of waiting on the
// limit card the owner answered "Wait". Wait on the card; one retry when it says so.
describe('a chat line your plan’s limit stopped', () => {
  /** Codex's words for a spent plan: they read as the network, and the API still answers. */
  const SPENT = 'stream disconnected before completion: You have hit your usage limit (subscription_sharing_usage_limit_exceeded)';
  const quiet = (): Promise<void> => new Promise((resolve) => setTimeout(resolve, QUIET_MS));
  /** The line went exactly once, said as the limit it was — never as a dropped network. */
  const wentOnceAsLimit = async (leads: readonly string[]): Promise<void> => {
    expect(await until(() => leads.length === 1, WAIT_MS)).toBe(true);
    await quiet();
    expect(leads).toEqual([LIMIT_LEAD]);
  };

  it('is never sent while the plan is shut, and goes exactly once when the card moves the chat off it', async () => {
    const leads: string[] = [];
    let shut = true;
    whenOnline({ error: SPENT, front: 'codex-thread:m', net: net(0), held: () => shut, stale: () => false, again: (lead) => leads.push(lead) });
    await quiet();
    expect(leads).toEqual([]);
    shut = false;
    await wentOnceAsLimit(leads);
  });

  // S206: a spent plan's words are never the network, even before its card holds the chat.
  it('goes once as the limit where no limit held it yet, never as a dropped network', async () => {
    const leads: string[] = [];
    whenOnline({ error: SPENT, front: 'a', net: net(1), held: () => false, stale: () => false, again: (lead) => leads.push(lead) });
    await wentOnceAsLimit(leads);
  });

  it('waits on the card whatever the limit said, and stays gone once the owner typed something newer', async () => {
    let sent = 0;
    let shut = true;
    whenOnline({ error: 'usage limit reached', front: `${KEYS[0]?.plan.family ?? ''}:m`, net: net(0), held: () => shut, stale: () => false, again: () => (sent += 1) });
    whenOnline({ error: SPENT, front: 'codex-thread:m', net: net(0), held: () => shut, stale: () => true, again: () => (sent += 10) });
    await quiet();
    shut = false;
    expect(await until(() => sent === 1, WAIT_MS)).toBe(true);
    await quiet();
    expect(sent).toBe(1);
  });

  it('never goes again for a turn the owner cancelled, or one that failed on anything but the limit', async () => {
    let sent = 0;
    let shut = true;
    for (const error of ['interrupted', 'a tool failed: file_task refused the brief']) whenOnline({ error, front: CHAT, net: net(0), held: () => shut, stale: () => false, again: () => (sent += 1) });
    await quiet();
    shut = false;
    await quiet();
    expect(sent).toBe(0);
  });

  it('waits on Wait for as long as a window with no reset stays shut, and stops waiting once the owner types', async () => {
    let sent = 0;
    let asked = 0;
    let typed = false;
    whenOnline({ error: SPENT, front: CHAT, net: net(0), held: () => ((asked += 1), true), stale: () => typed, again: () => (sent += 1) });
    await quiet();
    expect([sent, asked > 1]).toEqual([0, true]);
    typed = true;
    await quiet();
    const after = asked;
    await quiet();
    // Nothing went, and nothing is polled for a line the owner moved on from.
    expect([sent, asked]).toEqual([0, after]);
  });
});

describe('the chat at its plan’s limit, end to end', () => {
  it('neither resends nor reopens nor puts news to the plan while it is shut, and sends the line once when it answers', async () => {
    const b = await bootWithoutOwnCalls({ auth: NOTHING_SIGNED_IN, workers: 'none', preferred: CHAT });
    const seen: string[] = [];
    const news = new Set<string>();
    const local: string[] = [];
    b.bus.subscribe((e) => {
      seen.push(e.type);
      if (e.type === 'turn.started' && e.kind === 'event') news.add(e.turnId);
      if (e.type === 'turn.delta' && news.has(e.turnId)) local.push(e.text);
    });
    const quota = (status: 'rejected' | 'allowed'): void => {
      b.bus.emit({ type: 'worker.quota', adapter: 'codex', status, utilization: null, resetsAt: null, window: 'usage limit' });
    };
    sent.length = 0;
    quota('rejected');
    const r = await b.front.run('add a split view');
    expect(r.ok).toBe(false);
    failing.now = false;
    await new Promise((resolve) => setTimeout(resolve, QUIET_MS));
    // No second send and no sign-in card: the limit is not a lapsed login.
    expect([sent.length, seen.filter((t) => t === 'login.lapsed' || t === 'front.restarted')]).toEqual([1, []]);
    b.bus.emit({ type: 'task.failed', taskId: '4', message: 'verifier: test failed' });
    expect(await until(() => local.length === 1, WAIT_MS)).toBe(true);
    expect(sent).toHaveLength(1);
    quota('allowed');
    expect(await until(() => sent.length === 2, WAIT_MS)).toBe(true);
    await new Promise((resolve) => setTimeout(resolve, QUIET_MS));
    expect(sent).toHaveLength(2);
    expect(sent[1]).toContain(`${LIMIT_LEAD}add a split view`);
    await b.stop();
  });
});

describe('the chat’s plan at its limit', () => {
  const quota = (adapter: string, status: 'rejected' | 'allowed', resetsAt: number | null, window = 'usage limit'): Parameters<EventBus['emit']>[0] => ({ type: 'worker.quota', adapter, status, utilization: null, resetsAt, window });
  /** The first vendor's plan: its CLI's word, and its chat's model id. */
  const first = { adapter: KEYS[0]?.plan.adapter ?? '', chat: `${KEYS[0]?.plan.family ?? ''}:m` };

  it('is shut from the plan’s word until it answers again or its reset passes — the plan, never your key', () => {
    const bus = createBus();
    let chat = 'codex-thread:gpt-5';
    const plans = planShut(bus, () => chat);
    const heldOn = (ids: readonly string[]): boolean[] => ids.map((id) => {
      chat = id;
      return plans.held();
    });
    bus.emit(quota('codex', 'rejected', null));
    expect(heldOn(['codex-thread:gpt-5', 'openai-api:gpt-5', first.chat])).toEqual([true, false, false]);
    // Another window open is not the shut one open.
    bus.emit(quota('codex', 'allowed', null, 'five_hour'));
    expect(heldOn(['codex-thread:gpt-5'])).toEqual([true]);
    bus.emit(quota('codex', 'allowed', null));
    expect(heldOn(['codex-thread:gpt-5'])).toEqual([false]);
    bus.emit(quota(first.adapter, 'rejected', Date.now() - 1));
    expect(heldOn([first.chat])).toEqual([false]);
    bus.emit(quota(first.adapter, 'rejected', Date.now() + WAIT_MS));
    expect(heldOn([first.chat])).toEqual([true]);
    plans.stop();
    bus.emit(quota(first.adapter, 'allowed', null));
    expect(heldOn([first.chat])).toEqual([true]);
  });
});
