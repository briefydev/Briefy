// The phone's channel (T22): two local programs, no socket and no pairing — `xcrun simctl` and `idb` for an
// iPhone simulator, `adb` for an Android emulator — found where this Mac keeps them, run with a timeout, and
// the booted targets they list. One booted target is the one; two, or none, is a card that says which and how
// (D18: nothing is booted or installed behind the user's back).
import { execFile } from 'node:child_process';
import { existsSync, readdirSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { promisify } from 'node:util';
import { z } from 'zod';
import { err, ok, type Result } from '../core/result.js';
import { ACT_TIMEOUT_MS, type Device } from './protocol.js';

const run = promisify(execFile);
const MAX_BUFFER = 16_000_000;

/** One program run to its end: stdout on success, the first line of stderr on failure. */
export type Shell = (file: string, args: readonly string[], o?: { readonly timeoutMs?: number; readonly env?: Readonly<Record<string, string>>; readonly cwd?: string }) => Promise<Result<string, string>>;

/** What a failed program said: its first real line of stderr — never the runtime's `objc[…]` warnings — else
 *  the error's own words. */
const failing = (e: unknown): string => {
  const record: Record<string, unknown> = typeof e === 'object' && e !== null ? Object.fromEntries(Object.entries(e)) : {};
  const stderr = typeof record['stderr'] === 'string' ? record['stderr'] : '';
  return (stderr.split('\n').find((l) => l.trim() !== '' && !l.startsWith('objc[')) ?? (e instanceof Error ? e.message : String(e))).trim();
};

export const shell: Shell = async (file, args, o = {}) => {
  try {
    const r = await run(file, [...args], { timeout: o.timeoutMs ?? ACT_TIMEOUT_MS, maxBuffer: MAX_BUFFER, env: { ...process.env, ...o.env }, ...(o.cwd === undefined ? {} : { cwd: o.cwd }) });
    return ok(r.stdout);
  } catch (e: unknown) {
    return err(`${file} ${args[0] ?? ''}: ${failing(e)}`);
  }
};

/** Where this Mac keeps the programs that are not on the daemon's PATH: `idb` as pip installs it, `adb` as the
 *  Android SDK does. The first that exists wins; a name alone means "on PATH". */
const HOMES: Readonly<Record<string, readonly string[]>> = {
  idb: [...pythonBins('idb'), '/opt/homebrew/bin/idb', '/usr/local/bin/idb'],
  adb: [join(process.env['ANDROID_HOME'] ?? '', 'platform-tools', 'adb'), join(homedir(), 'Library', 'Android', 'sdk', 'platform-tools', 'adb'), '/opt/homebrew/bin/adb', '/usr/local/bin/adb'],
};

function pythonBins(name: string): readonly string[] {
  const root = join(homedir(), 'Library', 'Python');
  const versions = existsSync(root) ? readdirSync(root).sort().reverse() : [];
  return versions.map((v) => join(root, v, 'bin', name));
}

export const toolPath = (name: string): string => (HOMES[name] ?? []).find((p) => p !== '' && existsSync(p)) ?? name;

const simList = z.object({ devices: z.record(z.string(), z.array(z.object({ udid: z.string(), name: z.string(), state: z.string() }))) });

/** A simulator's screen never changes: the door says it once per udid (`goals.ts attach`, `rememberScreen`),
 *  and the target list carries it from then on — unknown, 0 × 0, until the door has been opened. */
const screens = new Map<string, Device['screen']>();
export const rememberScreen = (udid: string, screen: Device['screen']): void => {
  screens.set(udid, screen);
};
const UNKNOWN_SCREEN: Device['screen'] = { w: 0, h: 0, scale: 1 };

/** The booted simulators, with their screens in points where known. */
const iosTargets = async (sh: Shell): Promise<readonly Device[]> => {
  const listed = await sh('xcrun', ['simctl', 'list', '-j', 'devices', 'booted']);
  if (!listed.ok) return [];
  const parsed = simList.safeParse(JSON.parse(listed.value));
  if (!parsed.success) return [];
  return Object.values(parsed.data.devices).flat().filter((d) => d.state === 'Booted').map((d) => ({ platform: 'ios', udid: d.udid, name: d.name, screen: screens.get(d.udid) ?? UNKNOWN_SCREEN }));
};

// A number starts where its digits do (row 41): from inside a run of them it was read again from each.
const SIZE = /(?<!\d)(\d+)x(\d+)/u;
const DENSITY = /(?<!\d)(\d+)\s*$/u;
const BASE_DPI = 160;

/** The emulators and devices `adb` sees, with their screens in pixels. */
const androidTargets = async (sh: Shell, adb: string): Promise<readonly Device[]> => {
  const listed = await sh(adb, ['devices', '-l']);
  if (!listed.ok) return [];
  const serials = listed.value.split('\n').slice(1).map((l) => l.trim().split(/\s+/u)).filter((w) => w[1] === 'device').map((w) => w[0] ?? '');
  const out: Device[] = [];
  const said = async (args: readonly string[]): Promise<string> => {
    const r = await sh(adb, args);
    return r.ok ? r.value.trim() : '';
  };
  for (const serial of serials) {
    const size = SIZE.exec(await said(['-s', serial, 'shell', 'wm', 'size']));
    const density = DENSITY.exec(await said(['-s', serial, 'shell', 'wm', 'density']));
    const model = (await said(['-s', serial, 'shell', 'getprop', 'ro.product.model'])) || serial;
    out.push({ platform: 'android', udid: serial, name: model, screen: { w: Number(size?.[1] ?? 0), h: Number(size?.[2] ?? 0), scale: Number(density?.[1] ?? BASE_DPI) / BASE_DPI } });
  }
  return out;
};

export type Tools = { readonly idb: string; readonly adb: string };
export const tools = (): Tools => ({ idb: toolPath('idb'), adb: toolPath('adb') });

/** Every booted target this Mac has, iOS first. */
export const targets = async (sh: Shell, t: Tools): Promise<readonly Device[]> => [...(await iosTargets(sh)), ...(await androidTargets(sh, t.adb))];

/** The one target a goal runs on: the only booted one; else a card that says which, or that none is booted. */
export const pickTarget = async (found: readonly Device[], card: (what: string, options: readonly string[]) => Promise<string>): Promise<Result<Device, string>> => {
  if (found.length === 1 && found[0] !== undefined) return ok(found[0]);
  if (found.length === 0) return err('device: nothing is booted — open a simulator in Xcode (`xcrun simctl boot`) or an emulator in Android Studio, then ask again');
  const names = found.map((d) => `${d.name} (${d.platform})`);
  const picked = await card('device: two targets are booted — which one?', names);
  const at = names.indexOf(picked);
  const chosen = found[at];
  return chosen === undefined ? err('device: no target was chosen') : ok(chosen);
};
