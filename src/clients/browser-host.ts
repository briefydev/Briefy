// The native messaging host: how the extension is handed the daemon's key with no hand on it. A browser
// spawns a program it finds registered under a name in its `NativeMessagingHosts` folder — and only for the
// extension whose id the registration allows — and talks to it over stdin and stdout, each message a 4-byte
// little-endian length and the JSON. The daemon writes that registration on every start: a shell script under
// its home, and a manifest in each installed browser's folder naming the script and the extension's id. The
// script runs the host program beside it (`host-program.ts`), never a checkout: macOS holds a browser's child that
// reads ~/Documents or ~/Desktop — where a checkout often lives — on a privacy prompt nobody sees (measured with Brave:
// it hangs in `openat`). The program reads the extension's one ask, asks the daemon `browser.key` on its socket — the
// user's alone, as the token is sealed in the store (`core/sealed-tokens.ts`) and in no file — writes the one answer
// and exits. It never
// starts the daemon — a browser opening is not a reason to boot Briefy; the extension asks again on its own
// beat (`extension/background.ts`) and finds the daemon once it is up. The extension's id is fixed by the `key`
// in its manifest, and the store's copy has one of its own (`STORE_ID`), so each is the same in every browser on
// every machine; the folder's is computed here from that key the way the browser computes it (the SHA-256 of the public key, its first 32 hex digits spelled a–p).
import { shellQuoted } from '../core/shell-word.js';
import { spawn } from 'node:child_process';
import { createHash } from 'node:crypto';
import { existsSync } from 'node:fs';
import { access, chmod, mkdir, readFile, writeFile } from 'node:fs/promises';
import { homedir } from 'node:os';
import { basename, dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { findChrome, personChromes } from '../browser/chrome-find.js';
import { browserOf, defaultBrowser } from '../browser/default-browser.js';
import { fromHost, HOST_NAME, toHost, type FromHost } from '../browser/protocol.js';
import { DIST } from '../browser/page-scripts.js';
import { compiled, self } from '../core/runtime.js';
import { asOpened } from '../workers/owner-mark.js';
import { HOST_PROGRAM_SOURCE } from './host-program.js';
import { paths, TOKEN_FILES } from '../core/paths.js';
import { attempt, err, ok, tryCatch, type Result } from '../core/result.js';
import type { Client } from '../ui/client.js';
import type { Registered } from './browser-steps.js';

/** The folder the extension is loaded from, said in the one hand step. */
export const EXTENSION_DIR = fileURLToPath(DIST);
/** The host script's name under the home. */
const HOST_FILE = 'native-host';
/** The host program beside it (`host-program.ts`): what the script runs. */
const PROGRAM_FILE = 'native-host.mjs';
/** The door's port, beside it: written by the link while the door is bound (`clients/browser.ts`), never the token. */
export const KEY_FILE = TOKEN_FILES.browser;
/** Touched by the script on every ask: an extension is on its way (`clients/browser.ts coming`). */
export const ASKED_FILE = 'browser-asked';
const LENGTH_BYTES = 4;
const ID_BYTES = 16;
const HEX = 16;
const A = 'a'.charCodeAt(0);
const EXECUTABLE = 0o755;
const INDENT = 2;
/** Every Chromium brand answers to the `chrome://` spelling of its own pages. */
const EXTENSIONS_PAGE = 'chrome://extensions';
/** Where the debug toggle is (T44): "Allow remote debugging for this browser instance", Chromium ≥ 144. */
const INSPECT_PAGE = 'chrome://inspect/#remote-debugging';

/** A brand by a word in its binary's path, and where it keeps user-level hosts on each platform — every folder it
 *  reads. Chrome for Testing is the evals' browser (`evals/browser-stand.ts`), never a person's. Brave on macOS
 *  reads **Google Chrome's** folder, not its own (measured 2026-09-24, Brave 1.95: a probe host in
 *  `BraveSoftware/Brave-Browser` was never started, the same one in `Google/Chrome` was, within seconds) — so
 *  Briefy had registered where Brave never looks since T33, and the loaded extension could never pair. */
type Brand = { readonly word: RegExp; readonly mac: string; readonly linux: string; readonly also?: { readonly mac: string; readonly linux: string } };
/** Chrome's own folder: the one the forks that keep no folder of their own read, as Brave does. */
const CHROME_DIR = { mac: 'Google/Chrome', linux: 'google-chrome' };
const BRANDS: readonly Brand[] = [
  { word: /chrome for testing/iu, mac: 'Google/Chrome for Testing', linux: 'google-chrome-for-testing' },
  { word: /chrome beta/iu, mac: 'Google/Chrome Beta', linux: 'google-chrome-beta' },
  { word: /chrome dev|chrome-unstable/iu, mac: 'Google/Chrome Dev', linux: 'google-chrome-unstable' },
  { word: /chrome canary/iu, mac: 'Google/Chrome Canary', linux: 'google-chrome-canary' },
  { word: /google[ -]chrome/iu, mac: 'Google/Chrome', linux: 'google-chrome' },
  { word: /chromium/iu, mac: 'Chromium', linux: 'chromium' },
  { word: /edge beta|edge-beta/iu, mac: 'Microsoft Edge Beta', linux: 'microsoft-edge-beta' },
  { word: /edge dev|edge-dev/iu, mac: 'Microsoft Edge Dev', linux: 'microsoft-edge-dev' },
  { word: /edge canary/iu, mac: 'Microsoft Edge Canary', linux: 'microsoft-edge-canary' },
  { word: /edge/iu, mac: 'Microsoft Edge', linux: 'microsoft-edge' },
  // The rest of the family (2026-09-24): each its own folder, and Chrome's too — Brave taught that a fork may read
  // only Chrome's, and a manifest in a folder a browser never reads costs nothing.
  { word: /\/arc\.app\//iu, mac: 'Arc/User Data', linux: 'arc', also: CHROME_DIR },
  { word: /vivaldi/iu, mac: 'Vivaldi', linux: 'vivaldi', also: CHROME_DIR },
  { word: /opera gx/iu, mac: 'com.operasoftware.OperaGX', linux: 'opera', also: CHROME_DIR },
  { word: /opera/iu, mac: 'com.operasoftware.Opera', linux: 'opera', also: CHROME_DIR },
  { word: /\/comet\.app\//iu, mac: 'Comet', linux: 'comet', also: CHROME_DIR },
  { word: /\/dia\.app\//iu, mac: 'Dia/User Data', linux: 'dia', also: CHROME_DIR },
  { word: /brave/iu, mac: 'BraveSoftware/Brave-Browser', linux: 'BraveSoftware/Brave-Browser', also: CHROME_DIR },
];

/** The id the Chrome Web Store gave the extension: its copy there has a key of the store's own. */
export const STORE_ID = 'gohllfincikeoncfaakapmbbkcnollfg';

/** A word of the manifest in a build's folder; null where it has none, or there is no build to read. */
const inManifest = async (dir: string, name: string): Promise<string | null> => {
  const read = await tryCatch(() => readFile(join(dir, 'manifest.json'), 'utf8'));
  const manifest = read.ok ? attempt((): unknown => JSON.parse(read.value)) : null;
  const word: unknown = manifest?.ok === true && typeof manifest.value === 'object' && manifest.value !== null ? Reflect.get(manifest.value, name) : null;
  return typeof word === 'string' ? word : null;
};
/** The mark of the build in a folder, as an extension loaded from it says it in its hello. */
export const buildIn = (dir: string): Promise<string | null> => inManifest(dir, 'version_name');

/** The id of the build a person loads from a folder, from the `key` in its manifest — null where the build is not there to read. */
export const extensionId = async (dir: string = EXTENSION_DIR): Promise<string | null> => {
  const key = await inManifest(dir, 'key');
  if (key === null) return null;
  const hex = createHash('sha256').update(Buffer.from(key, 'base64')).digest().subarray(0, ID_BYTES).toString('hex');
  return hex.replace(/[0-9a-f]/gu, (c) => String.fromCharCode(A + parseInt(c, HEX)));
};

/** The `NativeMessagingHosts` folders a binary's brand reads, under `home` — none for a binary of no known brand. */
export const hostDirsFor = (binary: string, home: string = homedir(), platform: NodeJS.Platform = process.platform): readonly string[] => {
  const brand = BRANDS.find((b) => b.word.test(binary));
  if (brand === undefined) return [];
  const dir = (f: { readonly mac: string; readonly linux: string }): string => (platform === 'darwin' ? join(home, 'Library', 'Application Support', f.mac, 'NativeMessagingHosts') : join(home, '.config', f.linux, 'NativeMessagingHosts'));
  return [dir(brand), ...(brand.also === undefined ? [] : [dir(brand.also)])];
};

/** The host script: the ask marked, then the host program beside it on this runtime's binary — nothing outside this
 *  home read. */
export const hostScript = (home: string): string => {
  // The program on the runtime's own binary — node or bun, outside any checkout — or, compiled, the binary's verb.
  const run = compiled ? self('browser', ['host']) : { file: process.execPath, args: [join(home, PROGRAM_FILE)] };
  return [
    '#!/bin/sh',
    "# Briefy's native messaging host — written by the daemon on every start; do not edit.",
    `export BRIEFY_HOME=${shellQuoted(home)}`,
    `touch ${shellQuoted(join(home, ASKED_FILE))} 2>/dev/null`,
    `exec ${[run.file, ...run.args].map(shellQuoted).join(' ')}`,
    '',
  ].join('\n');
};

/** The registration written: the script under the home, and the manifest in each folder given. The folders are
 *  the installed browsers' (`daemon.ts`) or the stand's throwaway one (`evals/browser-stand.ts`). */
export const registerHost = async (o: { readonly home: string; readonly dirs: readonly string[]; readonly ids: readonly string[]; readonly firefox?: readonly string[] }): Promise<Result<string, string>> => {
  const file = join(o.home, HOST_FILE);
  const manifest = { name: HOST_NAME, description: 'Briefy: hands its extension the daemon\'s port and token', path: file, type: 'stdio', allowed_origins: o.ids.map((id) => `chrome-extension://${id}/`) };
  // Firefox names the add-on that may call the host by its id, not by an origin (2026-09-24, "any browser").
  const forFirefox = { name: HOST_NAME, description: manifest.description, path: file, type: 'stdio', allowed_extensions: [FIREFOX_ADDON] };
  const wrote = await tryCatch(async () => {
    await writeFile(file, hostScript(o.home));
    await chmod(file, EXECUTABLE);
    await writeFile(join(o.home, PROGRAM_FILE), HOST_PROGRAM_SOURCE);
    for (const dir of o.dirs) {
      await mkdir(dir, { recursive: true });
      await writeFile(join(dir, `${HOST_NAME}.json`), `${JSON.stringify(manifest, null, INDENT)}\n`);
    }
    for (const dir of o.firefox ?? []) {
      await mkdir(dir, { recursive: true });
      await writeFile(join(dir, `${HOST_NAME}.json`), `${JSON.stringify(forFirefox, null, INDENT)}\n`);
    }
  });
  return wrote.ok ? ok(file) : err(`browser: cannot write the host registration — ${wrote.error.message}`);
};

/** Briefy's Firefox add-on, by the id its manifest gives it (`extension/manifest.firefox.json`). */
const FIREFOX_ADDON = 'briefy@briefy.dev';
/** Where Firefox reads user-level hosts — one folder for every profile — when Firefox is installed here. */
const FIREFOX_APPS = ['/Applications/Firefox.app', '/Applications/Firefox Developer Edition.app', '/Applications/Firefox Nightly.app', '/usr/bin/firefox'];
const firefoxHostDirs = (home: string = homedir(), platform: NodeJS.Platform = process.platform): readonly string[] => {
  if (!FIREFOX_APPS.some((a) => existsSync(a))) return [];
  return [platform === 'darwin' ? join(home, 'Library', 'Application Support', 'Mozilla', 'NativeMessagingHosts') : join(home, '.mozilla', 'native-messaging-hosts')];
};

/** The browsers a person has here: every brand of the Chrome family found, the evals' Chrome for Testing left out. */
const usersBrowsers = (): readonly string[] => personChromes().filter((b) => !BRANDS[0]?.word.test(b));

/** A browser's name as its user knows it: its app's on macOS, the one its program's name stands for on Linux. */
export const browserNamed = (binary: string, platform: NodeJS.Platform = process.platform): string => (platform === 'darwin' ? null : browserOf(basename(binary)))?.name ?? basename(binary);

/** Those browsers, each once. A browser for Briefy's own window is looked for only when the user asked: the look can load
 *  the browser installer, which a start does without. */
const registeredIn = async (names: readonly string[], o: { readonly asked?: boolean }): Promise<Registered> => ({ browsers: [...new Set(names)], opens: o.asked === true && (await findChrome()) !== null });

/** The home a person's Briefy lives in when nothing moved it: the one that speaks for their browsers. */
const personsHome = (): string => join(homedir(), '.briefy');

/** **Why a daemon's start leaves the host unregistered**, in its log's words, or null where it registers. A throwaway
 *  home never does (below). Nor does the person's own home before they have asked once (2026-11-27): the first start
 *  wrote a file into every browser's own folder, unasked and unsaid, for people who never pair a browser. A home that
 *  holds a host already — `/browser pair` wrote it — is registered again on every start, so an update or a new browser
 *  finds it current. */
export const unregisteredAtStart = (home: string, o: { readonly persons: string; readonly had: boolean }): string | null => {
  if (home !== o.persons) return `browser: the host is not registered from ${home} — only ${o.persons} speaks for your browsers; /browser pair registers this one`;
  return o.had ? null : 'browser: no host is registered yet, and none is written unasked — /browser pair registers it in your browsers';
};

/** The registration for this machine, on every daemon start: the browsers found, the extension's id read. Only
 *  the person's own home registers on its own — a browser has one host by this name, and a throwaway home (an
 *  eval, a test, the dev loop) that took it pointed the person's browser at a home deleted a minute later
 *  (measured 2026-09-24: E127's daemon had, and the loaded extension said "host not found" all night). `asked`
 *  is `/browser pair`: the person naming this daemon, whatever its home. The browsers it was registered in are said
 *  back, or why nothing was; both are in the log too. */
export const registerForThisMachine = async (home: string, log: (line: string) => void, o: { readonly asked?: boolean } = {}): Promise<Result<Registered, string>> => {
  const refused = (line: string): Result<Registered, string> => {
    log(line);
    return err(line);
  };
  // Asked of the disk without holding the daemon's loop (`daemon-loop.test.ts`): this runs at every start.
  const had = o.asked === true || (await access(join(home, HOST_FILE)).then(() => true, () => false));
  const why = o.asked === true ? null : unregisteredAtStart(home, { persons: personsHome(), had });
  if (why !== null) return refused(why);
  const id = await extensionId();
  if (id === null) return refused(`browser: no extension build at ${EXTENSION_DIR} — \`npm run build:extension\`; the host is not registered`);
  const found = usersBrowsers(), dirs = found.flatMap((b) => hostDirsFor(b));
  const firefox = firefoxHostDirs();
  const wrote = await registerHost({ home, dirs, ids: [id, STORE_ID], firefox });
  if (!wrote.ok) return refused(wrote.error);
  const all = dirs.length + firefox.length;
  const line = `browser: host registered in ${String(all)} folder${all === 1 ? '' : 's'} · extension ${id}, store copy ${STORE_ID}${firefox.length === 0 ? '' : ` · Firefox add-on ${FIREFOX_ADDON}`}`;
  log(line);
  return ok(await registeredIn([...found.map((b) => browserNamed(b)), ...firefox.map(() => 'Firefox')], o));
};

/** A page of the browser's own opened in the first browser of the user's — by the app on macOS, so a closed one
 *  opens as itself and not as the daemon's child — and its name; '' with none to open. */
const openInBrowser = (page: string): string => {
  // A drive of a throwaway home (`scripts/live-drive.mts`) must not throw pages open in the person's own browser.
  if (process.env['BRIEFY_OPEN_PAGES'] === 'never') return '';
  // The one the person uses when it takes the extension, else the first.
  const used = defaultBrowser();
  const [binary] = usersBrowsers();
  if (process.platform === 'darwin' && used?.kind === 'chromium') return launched('open', ['-b', used.id, page], used.name);
  if (binary === undefined) return '';
  const name = basename(binary);
  return process.platform === 'darwin' ? launched('open', ['-a', name, page], name) : launched(binary, [page], name);
};
/** The extensions page, where the extension is loaded. */
export const openExtensions = (): string => openInBrowser(EXTENSIONS_PAGE);

/** The Briefy app that carries Safari's extension (`npm run build:safari -- --install`), opened — its window has the
 *  one button to Safari's settings; its name, or '' where it is not installed. */
const SAFARI_APP = join(homedir(), 'Applications', 'Briefy.app');
/** Safari's app is installed: its extension handler reads the token from the key file. */
export const safariInstalled = (): Promise<boolean> => access(SAFARI_APP).then(() => true, () => false);
export const openSafariApp = (): string => {
  if (process.env['BRIEFY_OPEN_PAGES'] === 'never' || !existsSync(SAFARI_APP)) return '';
  return launched('open', [SAFARI_APP], 'Briefy');
};

/** A program started and let go, as a person would start it — never the daemon's child to wait on, nor marked as one
 *  for its sweep (`workers/owned.ts`): your browser is yours; `name` said back. */
const launched = (file: string, args: readonly string[], name: string): string => {
  const child = spawn(file, [...args], { detached: true, stdio: 'ignore', env: asOpened(process.env) });
  child.on('error', () => undefined);
  child.unref();
  return name;
};

/** Firefox's own build of the add-on (`npm run build:extension`), beside the Chrome family's. */
export const FIREFOX_DIR = join(dirname(EXTENSION_DIR), 'dist-firefox');
/** Where Firefox loads an add-on that is not signed yet: its debugging page, opened in Firefox; its name, or ''. */
const FIREFOX_DEBUGGING = 'about:debugging#/runtime/this-firefox';
export const openFirefoxDebugging = (): string => {
  if (process.env['BRIEFY_OPEN_PAGES'] === 'never') return '';
  return process.platform === 'darwin' ? launched('open', ['-a', 'Firefox', FIREFOX_DEBUGGING], 'Firefox') : launched('firefox', [FIREFOX_DEBUGGING], 'Firefox');
};
/** The inspect page, where the debug door's one checkbox is (T44). */
export const openInspect = (): string => openInBrowser(INSPECT_PAGE);

const frame = (m: FromHost): Buffer => {
  const body = Buffer.from(JSON.stringify(fromHost.parse(m)));
  const head = Buffer.alloc(LENGTH_BYTES);
  head.writeUInt32LE(body.length);
  return Buffer.concat([head, body]);
};

/** One framed message off a stream, or null when the stream ended first. */
export const readFrame = (input: NodeJS.ReadableStream): Promise<Buffer | null> =>
  new Promise((resolve) => {
    const chunks: Buffer[] = [];
    let got = 0;
    const done = (b: Buffer | null): void => {
      input.removeListener('data', onData);
      input.removeListener('end', onEnd);
      resolve(b);
    };
    const onData = (chunk: Buffer): void => {
      chunks.push(chunk);
      got += chunk.length;
      if (got < LENGTH_BYTES) return;
      const all = Buffer.concat(chunks);
      const length = all.readUInt32LE(0);
      if (all.length >= LENGTH_BYTES + length) done(all.subarray(LENGTH_BYTES, LENGTH_BYTES + length));
    };
    const onEnd = (): void => { done(null); };
    input.on('data', onData);
    input.on('end', onEnd);
  });

/** `briefy browser host`, as the browser runs it: the ask read, the daemon asked, the answer written. The daemon
 *  is reached on this home's socket and not started; its absence is the answer. */
export const hostVerb = async (o: { readonly input: NodeJS.ReadableStream; readonly output: NodeJS.WritableStream; readonly connect: () => Promise<Result<Client, string>> }): Promise<void> => {
  const asked = await readFrame(o.input);
  const ask = asked === null ? null : attempt((): unknown => JSON.parse(asked.toString()));
  const answer = async (): Promise<FromHost> => {
    if (ask === null || !ask.ok || !toHost.safeParse(ask.value).success) return { error: 'the host takes one ask: {"type":"key"}' };
    const client = await o.connect();
    if (!client.ok) return { error: `the daemon is not up on ${paths.socket} — run briefy` };
    const key = await client.value.call('browser.key');
    client.value.close();
    if (!key.ok) return { error: key.error };
    const read = fromHost.safeParse(key.value);
    return read.success ? read.data : { error: 'the daemon answered browser.key with something that is not a key' };
  };
  o.output.write(frame(await answer()));
};
