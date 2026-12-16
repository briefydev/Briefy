// The tokens that pair this machine — the relay's two and its seal key (`harness/relay-keys.ts`), and the paired
// browser's (`clients/browser.ts`) — kept sealed in the store beside the API keys (`memory/store-secrets.ts`), never in
// a file in clear. A build before this one kept them in `config.json`, and the browser's in `browser-key.json` too, for
// the native host to hand over: each is read once, moved in, and taken out of both files once the store gives it back,
// so a phone or a browser paired before keeps working with nothing to do. Nothing here says a token: an error names
// the door alone.
import { access, readFile, rm } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { readConfig, writeConfig, type Config } from './config.js';
import { attempt, err, ok, tryCatch, type Result } from './result.js';
import { isObject } from './schema.js';
import { newSealKey } from './seal.js';
import type { SecretStore } from '../memory/store-secrets.js';

export type Doors = Pick<SecretStore, 'doorOf' | 'keepDoor'>;
export type RelayKeys = { readonly daemonToken: string; readonly phoneToken: string; readonly sealKey: string };

const RELAY_DAEMON = 'relay.daemon';
const RELAY_PHONE = 'relay.phone';
const RELAY_SEAL = 'relay.seal';
export const BROWSER_DOOR = 'browser.token';
/** Where a build before this one kept the browser's port and token, beside the config. */
const OLD_KEY_FILE = 'browser-key.json';

/** The token kept under `name`; where none is, `make`'s, kept and read back. Where the store cannot keep it, an error
 *  that names the door alone. */
export const sealedToken = (doors: Doors, name: string, make: () => string): Result<string, string> => {
  const held = doors.doorOf(name);
  if (held !== null) return ok(held);
  const made = make();
  const kept = doors.keepDoor(name, made, Date.now());
  if (!kept.ok) return err(`${name} could not be kept sealed — ${kept.error.message}`);
  return doors.doorOf(name) === made ? ok(made) : err(`${name} was kept sealed but does not read back`);
};

/** `old` where an older build kept one in clear, else a new one. */
export const oldOr = (old: string | undefined, make: () => string) => (): string => (old === undefined || old === '' ? make() : old);

/** The relay's three, each moved in from `old` — the config's, kept in clear by an older build — or made, once, where
 *  the store holds none. */
export const relayTokens = (doors: Doors, old: { readonly [K in keyof RelayKeys]?: string | undefined } = {}): Result<RelayKeys, string> => {
  const daemonToken = sealedToken(doors, RELAY_DAEMON, oldOr(old.daemonToken, newSealKey));
  if (!daemonToken.ok) return daemonToken;
  const phoneToken = sealedToken(doors, RELAY_PHONE, oldOr(old.phoneToken, newSealKey));
  if (!phoneToken.ok) return phoneToken;
  const sealKey = sealedToken(doors, RELAY_SEAL, oldOr(old.sealKey, newSealKey));
  return sealKey.ok ? ok({ daemonToken: daemonToken.value, phoneToken: phoneToken.value, sealKey: sealKey.value }) : sealKey;
};

/** The browser's token as an older build's key file holds it, '' where there is none to read. */
const fileToken = async (file: string): Promise<string> => {
  const text = await tryCatch(() => readFile(file, 'utf8'));
  const json = text.ok ? attempt((): unknown => JSON.parse(text.value)) : null;
  const token = json?.ok === true && isObject(json.value) ? json.value['token'] : '';
  return typeof token === 'string' ? token : '';
};

/** What an older build kept in clear, by the door each goes behind; the key file's token where the config holds none. */
const inClear = (c: Config, fromFile: string): readonly (readonly [string, string | undefined])[] => [
  [RELAY_DAEMON, c.relay.daemonToken], [RELAY_PHONE, c.relay.phoneToken], [RELAY_SEAL, c.relay.sealKey],
  [BROWSER_DOOR, fromFile !== '' && (c.browser.token ?? '') === '' ? fromFile : c.browser.token],
];

/** The tokens an older build kept in clear moved into the store, then taken out of `config.json` and the key file
 *  beside it — only once the store gives every one back. What it cannot keep stays where it was, for the next start. */
export const sealOldTokens = async (path: string, doors: Doors): Promise<Result<void, string>> => {
  const keyFile = join(dirname(path), OLD_KEY_FILE);
  const fromFile = await fileToken(keyFile);
  const failed: string[] = [];
  const written = await writeConfig(path, (now) => {
    const old = inClear(now, fromFile);
    for (const [name, token] of old) {
      const moved = token === undefined || token === '' ? null : sealedToken(doors, name, () => token);
      if (moved?.ok === false) failed.push(moved.error);
    }
    if (failed.length > 0 || old.every(([, token]) => token === undefined)) return null;
    return { relay: { ...now.relay, daemonToken: undefined, phoneToken: undefined, sealKey: undefined }, browser: { ...now.browser, token: undefined } };
  });
  if (failed.length > 0) return err(failed.join(' · '));
  if (!written.ok) return err(written.error);
  await rm(keyFile, { force: true }).catch(() => undefined);
  return ok(undefined);
};

/** The config as the file holds it — with what an older build kept in clear moved into the store first, where the file
 *  or the key file beside it holds any. What could not be moved is said, and stays for the next start. */
export const sealedConfig = async (path: string, doors: Doors): Promise<Config> => {
  const read = await readConfig(path);
  const keyFile = await access(join(dirname(path), OLD_KEY_FILE)).then(() => true, () => false);
  if (!keyFile && inClear(read, '').every(([, token]) => token === undefined)) return read;
  const moved = await sealOldTokens(path, doors);
  if (!moved.ok) process.stderr.write(`tokens left in ${path} for the next start: ${moved.error}\n`);
  return readConfig(path);
};
