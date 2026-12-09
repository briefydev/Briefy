import { describe, expect, it } from 'vitest';
import { err, ok } from '../core/result.js';
import { pickTarget, rememberScreen, targets, toolPath, type Shell } from './channel.js';

const SIMS = JSON.stringify({ devices: { 'com.apple.CoreSimulator.SimRuntime.iOS-26-5': [{ udid: 'F4AD', name: 'iPhone 17 Pro', state: 'Booted' }, { udid: 'AAAA', name: 'iPad', state: 'Shutdown' }] } });

const sh: Shell = (file, args) => {
  const line = `${file} ${args.join(' ')}`;
  if (line.startsWith('xcrun simctl list')) return Promise.resolve(ok(SIMS));
  if (line === 'adb devices -l') return Promise.resolve(ok('List of devices attached\nemulator-5554          device product:sdk_gphone64_arm64 model:sdk_gphone64_arm64 device:emu64a transport_id:1\n\n'));
  if (line.includes('wm size')) return Promise.resolve(ok('Physical size: 1080x2340\n'));
  if (line.includes('wm density')) return Promise.resolve(ok('Physical density: 440\n'));
  if (line.includes('ro.product.model')) return Promise.resolve(ok('sdk_gphone64_arm64\n'));
  return Promise.resolve(err('unknown'));
};

describe('targets · pickTarget', () => {
  it('lists the booted simulator — its screen unknown until the door said it, then remembered — and the emulator with its in pixels, and picks the one, asks between two, refuses none', async () => {
    const cold = await targets(sh, { idb: 'idb', adb: 'adb' });
    expect(cold[0]).toEqual({ platform: 'ios', udid: 'F4AD', name: 'iPhone 17 Pro', screen: { w: 0, h: 0, scale: 1 } });
    rememberScreen('F4AD', { w: 402, h: 874, scale: 3 });
    const found = await targets(sh, { idb: 'idb', adb: 'adb' });
    expect(found).toEqual([{ platform: 'ios', udid: 'F4AD', name: 'iPhone 17 Pro', screen: { w: 402, h: 874, scale: 3 } }, { platform: 'android', udid: 'emulator-5554', name: 'sdk_gphone64_arm64', screen: { w: 1080, h: 2340, scale: 2.75 } }]);
    const asked: string[] = [];
    const picked = await pickTarget(found, (what, options) => { asked.push(`${what} ${options.join('|')}`); return Promise.resolve(options[1] ?? ''); });
    expect(picked.ok && picked.value.platform).toBe('android');
    expect(asked).toEqual(['device: two targets are booted — which one? iPhone 17 Pro (ios)|sdk_gphone64_arm64 (android)']);
    expect(await pickTarget(found.slice(0, 1), () => Promise.resolve(''))).toEqual(ok(found[0]));
    expect((await pickTarget([], () => Promise.resolve(''))).ok).toBe(false);
    expect((await pickTarget(found, () => Promise.resolve('neither'))).ok).toBe(false);
    const none = await targets(() => Promise.resolve(err('no xcrun')), { idb: 'idb', adb: 'adb' });
    expect(none).toEqual([]);
  });

  it('finds a program where this Mac keeps it, or leaves its name to PATH', () => {
    expect(toolPath('idb').endsWith('idb')).toBe(true);
    expect(toolPath('adb').endsWith('adb')).toBe(true);
    expect(toolPath('nothing-of-the-kind')).toBe('nothing-of-the-kind');
  });
});
