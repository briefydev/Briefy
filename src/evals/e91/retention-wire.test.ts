import { describe, expect, it, vi } from 'vitest';
import { fakeClient } from '../frame-fixture.js';
import { retentionWire } from './retention-wire.js';

describe('retention workload socket controls', () => {
  it('delays only the next transcript answer while unrelated reads continue, then retires the hold', async () => {
    const raw = fakeClient(() => ['old project transcript']);
    const wire = retentionWire(raw.client, () => Promise.resolve(raw.client));
    const hold = wire.hold('transcript.tail');
    const answered = vi.fn();
    const pending = wire.current().call('transcript.tail').then(answered);
    expect(hold.waiting()).toBe(1);
    expect(wire.count('transcript.tail')).toEqual({ calls: 1, answers: 0 });
    expect(await wire.current().call('task.hunks', { taskId: '3' })).toEqual({ ok: true, value: ['old project transcript'] });
    expect(answered).not.toHaveBeenCalled();
    expect(() => wire.hold('transcript.tail')).toThrow('already held');
    hold.release();
    await pending;
    expect(answered).toHaveBeenCalledWith({ ok: true, value: ['old project transcript'] });
    expect(wire.count('transcript.tail')).toEqual({ calls: 1, answers: 1 });
    const later = wire.hold('transcript.tail');
    hold.release();
    const again = wire.current().call('transcript.tail');
    expect(later.waiting()).toBe(1);
    expect(wire.count('transcript.tail')).toEqual({ calls: 2, answers: 1 });
    wire.close();
    await again;
    expect(wire.calls()).toBe(3);
  });

  it('keeps holds instance-local and releases an unused hold on shutdown', async () => {
    const raw = fakeClient(() => null);
    const first = retentionWire(raw.client, () => Promise.resolve(raw.client));
    const second = retentionWire(raw.client, () => Promise.resolve(raw.client));
    first.hold('transcript.tail');
    second.hold('transcript.tail');
    first.close();
    second.close();
    expect(await second.again()).toEqual({ ok: false, error: 'retention wire is closed' });
    expect(second.connections()).toBe(1);
  });

  it.each(['task.hunks', 'task.timeline'] as const)('holds N %s answers, releases the batch on closure and forgets its gate', async (method) => {
    const raw = fakeClient(() => ({ rows: ['payload'] }));
    const wire = retentionWire(raw.client, () => Promise.resolve(raw.client));
    const hold = wire.hold(method, 24);
    const pending = Array.from({ length: 24 }, (_, taskId) => wire.current().call(method, { taskId }));
    expect(hold.waiting()).toBe(24);
    expect(wire.count(method)).toEqual({ calls: 24, answers: 0 });
    expect(await wire.current().call('status')).toEqual({ ok: true, value: { rows: ['payload'] } });
    wire.close();
    expect(await Promise.all(pending)).toEqual(Array.from({ length: 24 }, () => ({ ok: true, value: { rows: ['payload'] } })));
    expect(wire.count(method)).toEqual({ calls: 24, answers: 24 });
    expect(() => wire.hold(method)).toThrow('closed');
  });

  it.each([0, -1, 1.5, 33, Number.NaN])('refuses an invalid delayed batch size %s without taking the gate', (size) => {
    const raw = fakeClient(() => null);
    const wire = retentionWire(raw.client, () => Promise.resolve(raw.client));
    try {
      expect(() => wire.hold('task.hunks', size)).toThrow('1–32 answers');
      expect(wire.hold('task.hunks').waiting()).toBe(0);
    } finally { wire.close(); }
  });

  it('reports rejected reads and retires their pending count', async () => {
    const raw = fakeClient(() => Promise.reject(new Error('read refused')));
    const wire = retentionWire(raw.client, () => Promise.resolve(raw.client));
    try {
      await expect(wire.current().call('task.timeline')).rejects.toThrow('read refused');
      expect(wire.count('task.timeline')).toEqual({ calls: 1, answers: 1 });
    } finally { wire.close(); }
  });

  it('notifies socket loss, uses the reopened socket, and preserves aggregate call counts', async () => {
    const first = fakeClient(() => 'before'), next = fakeClient(() => 'after');
    const wire = retentionWire(first.client, () => Promise.resolve(next.client));
    const dead = vi.fn();
    const off = wire.current().onClose?.(dead);
    await wire.current().call('status');
    wire.disconnect();
    expect(dead).toHaveBeenCalledWith('disconnected: E91 retention reconnect');
    off?.();
    const reopened = await wire.again();
    expect(reopened.ok && await reopened.value.call('status')).toEqual({ ok: true, value: 'after' });
    expect(wire.current()).toBe(reopened.ok && reopened.value);
    expect(wire.connections()).toBe(2);
    expect(wire.count('status')).toEqual({ calls: 2, answers: 2 });
    expect(first.calls).toEqual(['status']);
    expect(next.calls).toEqual(['status']);
    wire.close();
  });

  it('returns reconnect failures and closes a socket whose connect completes after cleanup', async () => {
    const raw = fakeClient(() => null);
    let finish: (client: typeof raw.client) => void = () => undefined;
    const connect = vi.fn<() => Promise<typeof raw.client>>()
      .mockRejectedValueOnce(new Error('socket refused'))
      .mockImplementationOnce(() => new Promise((resolve) => { finish = resolve; }));
    const wire = retentionWire(raw.client, connect);
    expect(await wire.again()).toEqual({ ok: false, error: 'socket refused' });
    expect(wire.connections()).toBe(1);
    const closing = wire.again();
    const close = vi.fn();
    wire.close();
    finish({ ...raw.client, close });
    expect(await closing).toEqual({ ok: false, error: 'retention wire is closed' });
    expect(close).toHaveBeenCalledOnce();
  });
});
