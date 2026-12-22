// Keep source turn identity through late delivery; never attribute an unmapped notice to the current turn.
import { z } from 'zod';
import { NATIVE_USAGE_MODEL, type NativeTokens, type NativeUsageObservation, type NativeUsageSink } from '../core/native-usage.js';
import { isObject } from '../core/schema.js';
import { attempt } from '../core/result.js';
import type { NativeLease } from './native-lease.js';

const count = z.number().int();
const counters = z.object({ inputTokens: count, outputTokens: count, cachedInputTokens: count.optional(), cacheWriteInputTokens: count.default(0), totalTokens: count.optional(), reasoningOutputTokens: count.optional() });
const read = (v: unknown): NativeTokens | null => {
  const parsed = counters.safeParse(v);
  if (!parsed.success) return null;
  const n = parsed.data;
  return { inputTokens: n.inputTokens, outputTokens: n.outputTokens, cachedInputTokens: n.cachedInputTokens ?? 0, cacheWriteInputTokens: n.cacheWriteInputTokens, ...(n.cachedInputTokens === undefined ? { cacheKnown: false } : {}), ...(n.totalTokens === undefined ? {} : { totalTokens: n.totalTokens }), ...(n.reasoningOutputTokens === undefined ? {} : { reasoningOutputTokens: n.reasoningOutputTokens }) };
};
type Facts = { readonly before: NativeTokens | null; readonly fresh: boolean; readonly askedModel: string | null };
type Recipient = { readonly sink: NativeUsageSink; readonly facts: Facts; readonly failed: () => void; seen: boolean };
export type NativeMeter = { readonly begin: (sink: NativeUsageSink, facts: Facts, failed: () => void) => (turnId: string) => void; readonly finish: (id: string) => void; readonly unsettled: () => boolean; readonly reconcile: () => boolean; /** Settles once the turn begun last has a usage observation or has ended: cutting it sooner leaves usage nobody can learn. */ readonly metered: () => Promise<void>; readonly close: () => void };

export const nativeMeter = (lease: Pick<NativeLease, 'id' | 'server'>, profile: string, initial: NativeUsageSink, committed: (total: NativeTokens) => void = () => undefined): NativeMeter => {
  const turns = new Map<string, Recipient>();
  const rerouted = new Set<string>();
  const ended = new Set<string>();
  const failures = new Map<string, { readonly recipient: Recipient; readonly observation: NativeUsageObservation }>();
  let fallback: Recipient = { sink: initial, facts: { before: null, fresh: false, askedModel: null }, failed: () => undefined, seen: false };
  let pending: NativeUsageObservation[] = [];
  let awaiting = false;
  let live: Recipient | null = null;
  let waiters: (() => void)[] = [];
  const settle = (): void => { const all = waiters; waiters = []; for (const done of all) done(); };
  const send = (recipient: Recipient, o: NativeUsageObservation): boolean => {
    const identity = JSON.stringify([o.threadId, o.turnId, o.total, o.last, o.reason === 'native usage source turn is not mapped' ? '' : o.reason]);
    const saved = attempt(() => recipient.sink(o));
    if (!saved.ok || !saved.value.ok) { failures.set(identity, { recipient, observation: o }); recipient.failed(); return false; }
    failures.delete(identity);
    if (o.mapped && o.reason === '' && o.total !== null) committed(o.total);
    return true;
  };
  const deliver = (o: NativeUsageObservation): void => {
    const known = turns.get(o.turnId);
    if (known === undefined || o.reason !== '') {
      if (awaiting && o.reason === '') pending.push(o);
      send(fallback, { ...o, mapped: false, reason: o.reason || 'native usage source turn is not mapped' });
      return;
    }
    const saved = send(known, { ...o, ...known.facts, mapped: true, reason: rerouted.has(o.turnId) ? NATIVE_USAGE_MODEL : '' });
    if (saved) { known.seen = true; if (known === live) settle(); }
  };
  const finish = (id: string): void => {
    const recipient = turns.get(id);
    if (recipient === undefined) { send(fallback, { profile, threadId: lease.id, turnId: id, total: null, last: null, before: null, fresh: false, askedModel: null, mapped: false, reason: 'native turn ended without a usage observation' }); return; }
    const reason = !ended.has(id) ? 'native observation ended without confirmed remote turn completion' : !recipient.seen ? 'native turn ended without a usage observation' : '';
    if (reason !== '') send(recipient, { profile, threadId: lease.id, turnId: id, total: null, last: null, ...recipient.facts, mapped: true, reason });
  };
  const modelChanged = (id: string): void => {
    rerouted.add(id);
    const known = turns.get(id), recipient = known ?? fallback;
    const facts = known?.facts ?? { before: null, fresh: false, askedModel: null };
    send(recipient, { profile, threadId: lease.id, turnId: id, total: null, last: null, ...facts, mapped: known !== undefined, reason: NATIVE_USAGE_MODEL });
  };
  const observed = (params: Readonly<Record<string, unknown>>): void => {
    const u = params['tokenUsage'], turnId = params['turnId'];
    const validSource = params['threadId'] === lease.id && typeof turnId === 'string' && turnId !== '';
    const usage = isObject(u) ? u : {};
    deliver({ profile, threadId: lease.id, turnId: typeof turnId === 'string' ? turnId : '', total: read(usage['total']), last: read(usage['last']), before: null, fresh: false, askedModel: null, mapped: false, reason: validSource ? '' : 'native usage source identity is missing or mismatched' });
  };
  const off = lease.server.listen(lease.id, (notice) => {
    if (notice.method === 'model/rerouted' && typeof notice.params['turnId'] === 'string') modelChanged(notice.params['turnId']);
    if (notice.method === 'thread/tokenUsage/updated') observed(notice.params);
    if (notice.method !== 'turn/completed' || !isObject(notice.params['turn'])) return;
    const id = notice.params['turn']['id'];
    if (typeof id !== 'string') return;
    ended.add(id);
    finish(id);
    if (turns.get(id) === live) { live = null; settle(); }
  });
  return {
    begin: (sink, facts, failed) => {
      const recipient: Recipient = { sink, facts, failed, seen: false };
      fallback = recipient;
      live = recipient;
      pending = []; awaiting = true;
      return (id) => {
        turns.set(id, recipient);
        awaiting = false;
        const waiting = pending; pending = [];
        for (const o of waiting) if (o.turnId === id && o.reason === '') deliver(o);
        if (rerouted.has(id)) modelChanged(id);
        if (ended.has(id)) send(recipient, { profile, threadId: lease.id, turnId: id, total: null, last: null, ...facts, mapped: true, reason: 'native turn ended without a usage observation' });
      };
    },
    finish, unsettled: () => failures.size > 0,
    reconcile: () => { for (const f of [...failures.values()]) { if (send(f.recipient, f.observation) && f.observation.mapped) f.recipient.seen = true; } return failures.size === 0; },
    metered: () => (live === null || live.seen ? Promise.resolve() : new Promise((done) => { waiters.push(done); })),
    close: () => { off(); live = null; settle(); },
  };
};
