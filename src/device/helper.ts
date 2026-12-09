// The Android accessibility helper (T22): Artemis's service APK (google/artemis, Apache-2), which serves the
// screen's hierarchy over a loopback port on the device without taking the UiAutomation connection — so nothing
// else on the device is fought, and it pushes what `uiautomator dump` would have to be asked for. It is never
// installed behind the user's back (D18): the first Android goal raises one card; refused, the tree comes from
// `uiautomator dump` and the card is not raised again while this daemon runs. The port is reached through
// `adb forward`, the service answers nothing without the token this daemon pushed by broadcast.
//
// The helper is given every accessibility right on the device it goes on — it can read and press anything there —
// so it goes on an emulator only, and only as the bytes that were measured (security pass, 2026-09-25): it had been
// fetched from the repo's moving `main` with no check, and offered for any device `adb` listed, a phone plugged in
// with USB debugging on among them, under a card that said "the emulator".
import { createHash, randomBytes } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { download } from '../core/download.js';
import { paths } from '../core/paths.js';
import { err, ok, type Result } from '../core/result.js';
import { sleep } from '../core/time.js';
import type { TreeSource } from './android.js';
import type { Shell } from './channel.js';

const PACKAGE = 'com.artemis.helper';
const SERVICE = `${PACKAGE}/.ArtemisAccessibilityService`;
const RECEIVER = `${PACKAGE}/.TokenReceiver`;
const TOKEN_ACTION = `${PACKAGE}.SET_TOKEN`;
const DEVICE_PORT = 18888;
/** The APK as measured (T22): the commit that last changed it (2026-09-11) and the sha256 of its bytes. */
export const HELPER_APK = {
  url: 'https://raw.githubusercontent.com/google/artemis/52749c7f23c00cd56b9de6a9a9508651e24c59c1/packages/artemis-accessibility-helper/ArtemisAccessibilityHelper.apk',
  sha256: '133e373fe03615c251cd74b03a38539c844d09a074954bca2d2dde6684561969',
} as const;
type Pin = { readonly url: string; readonly sha256: string };
/** How much of a checksum a person needs to see to know two are not the same one. */
const SUM_CHARS = 12;
/** What says a device is an emulator: Android's own `Build.IS_EMULATOR` reads the first from Android 12 on, the
 *  second before. No phone sets either. */
const QEMU = ['ro.boot.qemu', 'ro.kernel.qemu'] as const;
const TOKEN_BYTES = 16;
const PORT_IN = /tcp:(\d+)/u;
/** The service binds a moment after it is switched on: pinged until it answers, eight seconds at most. */
const PING_WITHIN_MS = 8000;
const PING_EVERY_MS = 250;

const dir = (): string => join(paths.home, 'device');
const apkPath = (): string => join(dir(), 'helper.apk');
const tokenPath = (): string => join(dir(), 'helper.token');

/** One token per daemon home, made once: every attach pushes the same one. */
const token = (): string => {
  mkdirSync(dir(), { recursive: true });
  if (existsSync(tokenPath())) return readFileSync(tokenPath(), 'utf8').trim();
  const made = randomBytes(TOKEN_BYTES).toString('hex');
  writeFileSync(tokenPath(), made);
  return made;
};

const sha256 = (bytes: Buffer): string => createHash('sha256').update(bytes).digest('hex');

/** The APK, fetched once into the daemon's home; a fetch that fails is said. Bytes that do not hash to the pin —
 *  fetched, or kept from before it — are never installed: the kept copy is fetched again, a fetched one refused. */
const apk = async (fetchApk: (url: string) => Promise<Result<Buffer, string>>, pin: Pin): Promise<Result<string, string>> => {
  if (existsSync(apkPath()) && sha256(readFileSync(apkPath())) === pin.sha256) return ok(apkPath());
  const got = await fetchApk(pin.url);
  if (!got.ok) return got;
  const sum = sha256(got.value);
  if (sum !== pin.sha256) return err(`device: ${pin.url} did not match its pinned checksum — ${sum.slice(0, SUM_CHARS)} for ${pin.sha256.slice(0, SUM_CHARS)}; nothing was installed`);
  mkdirSync(dir(), { recursive: true });
  writeFileSync(apkPath(), got.value);
  return ok(apkPath());
};

const fetchBytes = (url: string): Promise<Result<Buffer, string>> => download('device', url);

export type HelperDeps = {
  readonly sh: Shell;
  readonly adb: string;
  readonly serial: string;
  /** The one card: true when the install is allowed. */
  readonly card: (what: string) => Promise<boolean>;
  readonly fetchApk?: (url: string) => Promise<Result<Buffer, string>>;
  /** The APK a test pins in place of `HELPER_APK`: bytes it can make, by their own sha256. */
  readonly pin?: Pin;
  /** Whether the helper answers on a port of this Mac: the ping, or a test's word for it. */
  readonly ping?: (port: number) => Promise<boolean>;
};

const adbOn = (d: HelperDeps) => (args: readonly string[]): Promise<Result<string, string>> => d.sh(d.adb, ['-s', d.serial, ...args]);

/** Whether the device says it is an emulator. */
const emulator = async (d: HelperDeps): Promise<boolean> => {
  for (const prop of QEMU) {
    const said = await adbOn(d)(['shell', 'getprop', prop]);
    if (said.ok && said.value.trim() === '1') return true;
  }
  return false;
};

const installed = async (d: HelperDeps): Promise<boolean> => {
  const said = await adbOn(d)(['shell', 'pm', 'list', 'packages', PACKAGE]);
  return said.ok && said.value.includes(PACKAGE);
};

/** The service added to the secure setting, and accessibility switched on. */
const enable = async (d: HelperDeps): Promise<Result<string, string>> => {
  const adb = adbOn(d);
  const current = await adb(['shell', 'settings', 'get', 'secure', 'enabled_accessibility_services']);
  const services = (current.ok ? current.value.trim() : '').split(':').filter((s) => s !== '' && s !== 'null');
  if (!services.includes(SERVICE)) {
    const put = await adb(['shell', 'settings', 'put', 'secure', 'enabled_accessibility_services', [...services, SERVICE].join(':')]);
    if (!put.ok) return put;
  }
  return adb(['shell', 'settings', 'put', 'secure', 'accessibility_enabled', '1']);
};

/** The token pushed and the port forwarded: where the tree is served from on this Mac. */
const attach = async (d: HelperDeps): Promise<Result<TreeSource, string>> => {
  const adb = adbOn(d);
  const pushed = await adb(['shell', 'am', 'broadcast', '-n', RECEIVER, '-a', TOKEN_ACTION, '--es', 'token', token()]);
  if (!pushed.ok) return pushed;
  const forwarded = await adb(['forward', 'tcp:0', `tcp:${String(DEVICE_PORT)}`]);
  if (!forwarded.ok) return forwarded;
  const port = Number(PORT_IN.exec(forwarded.value)?.[1] ?? forwarded.value.trim());
  if (!Number.isFinite(port) || port <= 0) return err(`device: adb forward did not name a port (${forwarded.value.trim()})`);
  return (await (d.ping ?? answering)(port)) ? ok({ kind: 'helper', port, token: token() }) : err('device: the accessibility helper did not answer its ping');
};

/** Whether the helper answers on the port — asked again every quarter second until it does, or the time is up. */
const answering = async (port: number): Promise<boolean> => {
  const until = Date.now() + PING_WITHIN_MS;
  while (Date.now() < until) {
    try {
      const res = await fetch(`http://127.0.0.1:${String(port)}/ping`);
      if (res.ok) return true;
    } catch {
      // not bound yet
    }
    await sleep(PING_EVERY_MS);
  }
  return false;
};

const card = (serial: string): string => `device: install the accessibility helper on the emulator ${serial}? One APK (Artemis's, Apache-2, pinned by its checksum) that reads the screen without fighting other tools; refused, the screen is read with \`uiautomator dump\`, slower and only when asked`;

/** The helper installed on the emulator when its card allows it: false when refused, or when the APK could not be had. */
const putOn = async (d: HelperDeps, refused: Set<string>): Promise<boolean> => {
  if (refused.has(d.serial) || !(await d.card(card(d.serial)))) {
    refused.add(d.serial);
    return false;
  }
  const file = await apk(d.fetchApk ?? fetchBytes, d.pin ?? HELPER_APK);
  const put = file.ok ? await adbOn(d)(['install', '-r', file.value]) : file;
  return put.ok;
};

/** Where the tree comes from on this device: the helper when it is there or is allowed in, the dump otherwise. A
 *  real phone is read by the dump alone: nothing on it is installed or switched on, and no card asks. */
export const treeSource = async (d: HelperDeps, refused: Set<string>): Promise<TreeSource> => {
  if (!(await emulator(d)) || (!(await installed(d)) && !(await putOn(d, refused)))) return { kind: 'dump' };
  const on = await enable(d);
  const source = on.ok ? await attach(d) : on;
  return source.ok ? source.value : { kind: 'dump' };
};
