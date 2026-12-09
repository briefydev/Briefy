import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { paths } from '../core/paths.js';
import { err, ok } from '../core/result.js';
import type { Shell } from './channel.js';
import { HELPER_APK, treeSource } from './helper.js';

/** adb by script: installed or not, the service enabled or not, a port forwarded — on an emulator whose `qemu`
 *  property says 1 (`ro.boot.qemu` from Android 12, `ro.kernel.qemu` before), or on a real phone (`qemu: ''`). */
const adbSaying = (o: { readonly installed: boolean; readonly enabled: boolean; readonly qemu?: string }, calls: string[]): Shell => (_file, args) => {
  const line = args.join(' ');
  calls.push(line);
  if (line.includes('getprop ')) return Promise.resolve(ok(line.endsWith(` getprop ${o.qemu ?? 'ro.boot.qemu'}`) ? '1\n' : '\n'));
  if (line.includes('pm list packages')) return Promise.resolve(ok(o.installed ? 'package:com.artemis.helper\n' : ''));
  if (line.includes('get secure enabled_accessibility_services')) return Promise.resolve(ok(o.enabled ? 'com.artemis.helper/.ArtemisAccessibilityService\n' : 'null\n'));
  if (line.includes('forward tcp:0')) return Promise.resolve(ok('40123\n'));
  if (line.includes('am broadcast')) return Promise.resolve(ok('Broadcast completed: result=0\n'));
  return Promise.resolve(ok(''));
};

/** The helper as a test pins it: bytes it can make, by their own sha256. */
const APK = { url: 'https://example.test/helper.apk', sha256: createHash('sha256').update('APK').digest('hex') };

describe('treeSource', () => {
  it('attaches to a helper that is there — the token pushed, the port forwarded — and serves the dump when the card is refused, once', async () => {
    const calls: string[] = [];
    const there = await treeSource({ sh: adbSaying({ installed: true, enabled: false }, calls), adb: 'adb', serial: 'e1', card: () => Promise.reject(new Error('never asked')), ping: () => Promise.resolve(true) }, new Set());
    expect(there).toMatchObject({ kind: 'helper', port: 40123 });
    expect(calls.some((c) => c.includes('put secure enabled_accessibility_services com.artemis.helper/.ArtemisAccessibilityService'))).toBe(true);
    expect(calls.some((c) => c.includes('put secure accessibility_enabled 1'))).toBe(true);
    expect(calls.some((c) => c.startsWith('-s e1 shell am broadcast -n com.artemis.helper/.TokenReceiver -a com.artemis.helper.SET_TOKEN --es token '))).toBe(true);
    const asked: string[] = [];
    const refused = new Set<string>();
    const dumped = await treeSource({ sh: adbSaying({ installed: false, enabled: false }, []), adb: 'adb', serial: 'e2', card: (what) => { asked.push(what); return Promise.resolve(false); } }, refused);
    expect(dumped).toEqual({ kind: 'dump' });
    expect(asked).toHaveLength(1);
    expect(refused.has('e2')).toBe(true);
    await treeSource({ sh: adbSaying({ installed: false, enabled: false }, []), adb: 'adb', serial: 'e2', card: (what) => { asked.push(what); return Promise.resolve(true); } }, refused);
    expect(asked).toHaveLength(1);
  });

  it('installs the helper when the card allows it — fetched once into the daemon\'s home — and serves the dump when the fetch fails', async () => {
    const calls: string[] = [];
    const fetched: string[] = [];
    const put = await treeSource({ sh: adbSaying({ installed: false, enabled: false }, calls), adb: 'adb', serial: 'e3', card: () => Promise.resolve(true), fetchApk: (url) => { fetched.push(url); return Promise.resolve(ok(Buffer.from('APK'))); }, ping: () => Promise.resolve(true), pin: APK }, new Set());
    expect(put).toMatchObject({ kind: 'helper', port: 40123 });
    expect(fetched).toEqual([APK.url]);
    expect(calls.some((c) => c.startsWith('-s e3 install -r ') && c.endsWith('helper.apk'))).toBe(true);
    const again = await treeSource({ sh: adbSaying({ installed: false, enabled: false, qemu: 'ro.kernel.qemu' }, []), adb: 'adb', serial: 'e4', card: () => Promise.resolve(true), fetchApk: () => Promise.reject(new Error('not asked twice')), ping: () => Promise.resolve(true), pin: APK }, new Set());
    expect(again).toMatchObject({ kind: 'helper' });
    const silent = await treeSource({ sh: adbSaying({ installed: true, enabled: true }, []), adb: 'adb', serial: 'e6', card: () => Promise.resolve(true), ping: () => Promise.resolve(false) }, new Set());
    expect(silent).toEqual({ kind: 'dump' });
    rmSync(join(paths.home, 'device', 'helper.apk'), { force: true });
    const offline = await treeSource({ sh: adbSaying({ installed: false, enabled: false }, []), adb: 'adb', serial: 'e5', card: () => Promise.resolve(true), fetchApk: () => Promise.resolve(err('no network')) }, new Set());
    expect(offline).toEqual({ kind: 'dump' });
  });

  // The helper is given every accessibility right on the device it goes on (security pass, 2026-09-25): it was
  // fetched from google/artemis's moving `main` with no check and installed on whatever `adb` listed.
  it('fetches the APK pinned by commit and sha256, and installs no bytes that do not hash to it — fetched or kept', async () => {
    expect(HELPER_APK.url).toMatch(/^https:\/\/raw\.githubusercontent\.com\/google\/artemis\/[0-9a-f]{40}\//u);
    expect(HELPER_APK.sha256).toMatch(/^[0-9a-f]{64}$/u);
    const kept = join(paths.home, 'device', 'helper.apk');
    rmSync(kept, { force: true });
    const calls: string[] = [];
    const swapped = await treeSource({ sh: adbSaying({ installed: false, enabled: false }, calls), adb: 'adb', serial: 'e7', card: () => Promise.resolve(true), fetchApk: () => Promise.resolve(ok(Buffer.from('NOT THE HELPER'))), ping: () => Promise.resolve(true) }, new Set());
    expect(swapped).toEqual({ kind: 'dump' });
    expect(calls.some((c) => c.includes(' install '))).toBe(false);
    expect(existsSync(kept)).toBe(false);
    // A copy kept from before the pin — or changed on disk since — is fetched again, never installed as it is.
    mkdirSync(join(paths.home, 'device'), { recursive: true });
    writeFileSync(kept, 'NOT THE HELPER');
    const fetched: string[] = [];
    await treeSource({ sh: adbSaying({ installed: false, enabled: false }, []), adb: 'adb', serial: 'e8', card: () => Promise.resolve(true), fetchApk: (url) => { fetched.push(url); return Promise.resolve(ok(Buffer.from('APK'))); }, ping: () => Promise.resolve(true), pin: APK }, new Set());
    expect(fetched).toEqual([APK.url]);
    rmSync(kept, { force: true });
  });

  it('never installs or switches anything on a real phone: its tree is the dump, and no card asks', async () => {
    for (const installed of [false, true]) {
      const calls: string[] = [];
      const phone = await treeSource({ sh: adbSaying({ installed, enabled: false, qemu: '' }, calls), adb: 'adb', serial: 'R58M123', card: () => Promise.reject(new Error('never asked')), fetchApk: () => Promise.reject(new Error('never fetched')), ping: () => Promise.resolve(true) }, new Set());
      expect(phone).toEqual({ kind: 'dump' });
      expect(calls.filter((c) => c.includes(' install ') || c.includes('settings put') || c.includes('am broadcast'))).toEqual([]);
    }
    const asked: string[] = [];
    await treeSource({ sh: adbSaying({ installed: false, enabled: false }, []), adb: 'adb', serial: 'emulator-5554', card: (what) => { asked.push(what); return Promise.resolve(false); } }, new Set());
    expect(asked[0]).toContain('emulator-5554');
  });
});
