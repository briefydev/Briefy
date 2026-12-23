import { describe, expect, it } from 'vitest';
import { newSealKey, seal, sealContext, unseal } from './seal.js';

describe('a sealed box', () => {
  it('opens with its key and context, and nowhere else', async () => {
    const key = newSealKey();
    const box = await seal(key, sealContext.call('mac-1'), { method: 'task.merge', params: { taskId: '7' } });
    expect(box).not.toContain('task.merge');
    expect(await unseal(key, sealContext.call('mac-1'), box)).toEqual({ ok: true, value: { method: 'task.merge', params: { taskId: '7' } } });
    expect((await unseal(newSealKey(), sealContext.call('mac-1'), box)).ok).toBe(false);
    expect((await unseal(key, sealContext.call('mac-2'), box)).ok).toBe(false);
    expect((await unseal(key, sealContext.answer('mac-1'), box)).ok).toBe(false);
  });

  it('refuses a box changed on the way, and two boxes of one value differ', async () => {
    const key = newSealKey();
    const box = await seal(key, sealContext.event('m'), 'hi');
    // Well inside the box: the last character holds bits that are part of no byte, and changing those changes nothing.
    const at = Math.floor(box.length / 2);
    const flipped = `${box.slice(0, at)}${box.charAt(at) === 'A' ? 'B' : 'A'}${box.slice(at + 1)}`;
    expect((await unseal(key, sealContext.event('m'), flipped)).ok).toBe(false);
    expect(await seal(key, sealContext.event('m'), 'hi')).not.toBe(box);
  });
});
