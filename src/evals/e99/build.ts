// The fixture app, built once (E99, T22): an Expo app under `app/` — five screens the phone gate drives — copied
// into a cache keyed by its sources' hash, its dependencies installed, its release build made for the simulator
// (`expo run:ios`, a `.app`) and for the emulator (`expo run:android`, an `.apk`), and installed on the target
// every run. The build is the slow part, four minutes cold, and it happens once per machine per source change:
// the cache is `~/Library/Caches/briefy-evals/e99/<hash>`, outside the eval's own throwaway home on purpose.
import { execFile } from 'node:child_process';
import { createHash } from 'node:crypto';
import { cpSync, existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { join, resolve } from 'node:path';
import { err, ok, type Result } from '../../core/result.js';
import { shell } from '../../device/channel.js';

const SOURCE = resolve('src/evals/e99/app');
const CACHE = join(homedir(), 'Library', 'Caches', 'briefy-evals', 'e99');
export const APP_ID = 'dev.briefy.fixture';
const HASH_CHARS = 12;
const BUILD_MS = 1_200_000;
const MAX_BUFFER = 64_000_000;
const TAIL_LINES = 12;

const hashOf = (): string => {
  const h = createHash('sha256');
  for (const name of readdirSync(SOURCE).sort()) h.update(name).update(readFileSync(join(SOURCE, name)));
  return h.digest('hex').slice(0, HASH_CHARS);
};

/** A build tool run in `cwd` with the build's own patience, `CI=1` so nothing prompts; a failure keeps the
 *  last lines of what it said. */
const sh = async (cwd: string, file: string, args: readonly string[], env: Readonly<Record<string, string>> = {}): Promise<Result<string, string>> => {
  const r = await shell(file, args, { cwd, timeoutMs: BUILD_MS, env: { CI: '1', ...env } });
  return r.ok ? r : err(`${file} ${args.join(' ')} failed:\n${r.error.split('\n').slice(-TAIL_LINES).join('\n')}`);
};

/** The cache dir with the sources copied and the dependencies installed — once. */
const prepared = async (log: (line: string) => void): Promise<Result<string, string>> => {
  const dir = join(CACHE, hashOf());
  if (!existsSync(join(dir, 'node_modules'))) {
    log(`  fixture: installing under ${dir} (once)`);
    mkdirSync(dir, { recursive: true });
    cpSync(SOURCE, dir, { recursive: true });
    const installed = await sh(dir, 'npm', ['install', '--no-audit', '--no-fund']);
    if (!installed.ok) return installed;
  }
  return ok(dir);
};

/** An artefact built once: found in the cache dir, else made there and found again; then installed. */
type Build = { readonly find: (dir: string) => string | null; readonly make: (dir: string) => Promise<Result<string, string>>; readonly install: (path: string, dir: string) => Promise<Result<string, string>> };
const builtOnce = async (log: (line: string) => void, b: Build): Promise<Result<string, string>> => {
  const dir = await prepared(log);
  if (!dir.ok) return dir;
  let path = b.find(dir.value);
  if (path === null) {
    const made = await b.make(dir.value);
    if (!made.ok) return made;
    path = made.value;
  }
  const installed = await b.install(path, dir.value);
  return installed.ok ? ok(path) : installed;
};

/** Where the `.app` went: Xcode's DerivedData, said by `expo run:ios` on its `Installing` line and kept in a
 *  note beside the sources so the next run finds it without building. */
const APP_NOTE = 'ios-app.txt';
const INSTALLING = /Installing (\/\S+\.app)/u;
const findApp = (dir: string): string | null => {
  const note = join(dir, APP_NOTE);
  if (!existsSync(note)) return null;
  const app = readFileSync(note, 'utf8').trim();
  return existsSync(app) ? app : null;
};

/** The `.app` for the simulator, built once with `expo run:ios` (which also installs and opens it on the
 *  target the first time), then installed on `udid` with `simctl`. */
export const iosBuilt = (udid: string, log: (line: string) => void): Promise<Result<string, string>> =>
  builtOnce(log, {
    find: findApp,
    make: async (dir) => {
      log('  fixture: building for the simulator (once, ~2 min)');
      const built = await sh(dir, 'npx', ['expo', 'run:ios', '--configuration', 'Release', '--no-bundler', '--device', udid]);
      if (!built.ok) return built;
      const app = INSTALLING.exec(built.value)?.[1] ?? null;
      if (app === null || !existsSync(app)) return err('the fixture built, but expo did not say where the .app went');
      writeFileSync(join(dir, APP_NOTE), app);
      return ok(app);
    },
    install: (app, dir) => sh(dir, 'xcrun', ['simctl', 'install', udid, app]),
  });

const findApk = (dir: string): string | null => {
  const apk = join(dir, 'android', 'app', 'build', 'outputs', 'apk', 'release', 'app-release.apk');
  return existsSync(apk) ? apk : null;
};

const EMULATOR = join(homedir(), 'Library', 'Android', 'sdk', 'emulator', 'emulator');
const AVD_NAME = /^[\w.-]+$/u;

/** The emulator's AVD: the one `BRIEFY_E99_AVD` names, else the first `emulator -list-avds` prints — each machine
 *  runs its own phone, and no one's is written here. Newer emulators print INFO lines first; those are not names. */
export const avdOf = (named: string | undefined, listed: string): string | null =>
  named !== undefined && named !== '' ? named : (listed.split('\n').map((l) => l.trim()).find((l) => AVD_NAME.test(l)) ?? null);

let avd: Promise<Result<string, string>> | null = null;

/** This machine's AVD, looked up once a run. */
const avdHere = (): Promise<Result<string, string>> => {
  avd ??= (async () => {
    const named = process.env['BRIEFY_E99_AVD'];
    const listed = named === undefined || named === '' ? await sh(process.cwd(), EMULATOR, ['-list-avds']) : ok('');
    const name = avdOf(named, listed.ok ? listed.value : '');
    return name === null ? err(`no Android virtual device: ${listed.ok ? 'make one in Android Studio' : listed.error}, or name one in BRIEFY_E99_AVD`) : ok(name);
  })();
  return avd;
};

/** The `.apk` for the emulator, built once with `expo run:android` (which names the emulator by its AVD, not
 *  its serial), then installed on `serial` with `adb`. */
export const androidBuilt = (serial: string, adb: string, log: (line: string) => void): Promise<Result<string, string>> =>
  builtOnce(log, {
    find: findApk,
    make: async (dir) => {
      const name = await avdHere();
      if (!name.ok) return name;
      log('  fixture: building for the emulator (once, ~5 min the first time)');
      const built = await sh(dir, 'npx', ['expo', 'run:android', '--variant', 'release', '--no-bundler', '--device', name.value], { ANDROID_HOME: process.env['ANDROID_HOME'] ?? join(homedir(), 'Library', 'Android', 'sdk') });
      if (!built.ok) return built;
      const apk = findApk(dir);
      return apk === null ? err('the fixture built, but no apk was found under android/app/build') : ok(apk);
    },
    install: (apk, dir) => sh(dir, adb, ['-s', serial, 'install', '-r', apk]),
  });

/** A note beside the cache saying what it is, for whoever finds the folder. */
export const noted = (): void => {
  mkdirSync(CACHE, { recursive: true });
  writeFileSync(join(CACHE, 'README.txt'), 'Briefy E99 fixture builds, one folder per source hash. Safe to delete; the next run rebuilds (~4 min).\n');
};

const BOOT_MS = 180_000;
const BOOT_POLL_MS = 1000;
const MS_PER_S = 1000;

type Emulator = { readonly serial: string; readonly down: () => Promise<void> };
let emulator: Promise<Result<Emulator, string>> | null = null;

/** The emulator (`avdHere`) booted and answering `adb` — as it is when one is up, else started headless here, once
 *  per eval run — and the way to put it down again when this eval started it. */
export const androidUp = (adb: string, log: (line: string) => void): Promise<Result<Emulator, string>> => {
  emulator ??= boot(adb, log);
  return emulator;
};

/** The emulator put down when this run booted it; nothing when it never asked for one. */
export const androidDown = async (): Promise<void> => {
  const up = await emulator;
  if (up?.ok === true) await up.value.down();
};

/** The serial of an emulator `adb` sees as a device, or null. */
const emulatorSerial = async (adb: string): Promise<string | null> => {
  const listed = await sh(process.cwd(), adb, ['devices']);
  return listed.ok ? (listed.value.split('\n').map((l) => l.trim().split(/\s+/u)).find((w) => w[0]?.startsWith('emulator-') === true && w[1] === 'device')?.[0] ?? null) : null;
};

/** Whether the emulator has finished booting. */
const bootedUp = async (adb: string, serial: string): Promise<boolean> => {
  const said = await sh(process.cwd(), adb, ['-s', serial, 'shell', 'getprop', 'sys.boot_completed']);
  return said.ok && said.value.trim() === '1';
};

const boot = async (adb: string, log: (line: string) => void): Promise<Result<Emulator, string>> => {
  const serial = await emulatorSerial(adb);
  if (serial !== null) return ok({ serial, down: () => Promise.resolve() });
  if (!existsSync(EMULATOR)) return err(`no emulator at ${EMULATOR}`);
  const name = await avdHere();
  if (!name.ok) return name;
  log(`  emulator: booting ${name.value} headless (~1 min)`);
  const child = execFile(EMULATOR, ['-avd', name.value, '-no-window', '-no-audio', '-no-boot-anim', '-no-snapshot-save'], { maxBuffer: MAX_BUFFER }, () => undefined);
  child.unref();
  const began = Date.now();
  while (Date.now() - began < BOOT_MS) {
    await new Promise((r) => setTimeout(r, BOOT_POLL_MS));
    const found = await emulatorSerial(adb);
    if (found !== null && (await bootedUp(adb, found))) return ok({ serial: found, down: async () => { await sh(process.cwd(), adb, ['-s', found, 'emu', 'kill']); } });
  }
  return err(`${name.value} did not boot within ${String(BOOT_MS / MS_PER_S)} s`);
};
