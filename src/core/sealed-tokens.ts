// The relay's tokens — the daemon's and the phone's — and its seal key (`harness/relay-keys.ts`), kept sealed in the
// store beside the API keys (`memory/store-secrets.ts`), never in a file in clear. A build before this one kept them in
// `config.json`: each is read once, moved in, and taken out of the file once the store gives it back, so a phone paired
// before keeps working with nothing to do. Nothing here says a token: an error names the door alone.
import { readConfig, writeConfig, type Config } from './config.js';
import { err, ok, type Result } from './result.js';
import { newSealKey } from './seal.js';
import type { SecretStore } from '../memory/store-secrets.js';

export type Doors = Pick<SecretStore, 'doorOf' | 'hasDoor' | 'keepDoor'>;
export type RelayKeys = { readonly daemonToken: string; readonly phoneToken: string; readonly sealKey: string };

const RELAY_DAEMON = 'relay.daemon';
const RELAY_PHONE = 'relay.phone';
const RELAY_SEAL = 'relay.seal';

/** The token kept under `name`; where none is, `make`'s, kept and read back. Where the store cannot keep it, an error
 *  that names the door alone. One kept that does not open is that error too, with nothing made over it: a new token
 *  written there would cut off the phone paired with the old one. */
const sealedToken = (doors: Doors, name: string, make: () => string): Result<string, string> => {
  const held = doors.doorOf(name);
  if (held !== null) return ok(held);
  const unread = err(`${name} was kept sealed but does not read back`);
  if (doors.hasDoor(name)) return unread;
  const made = make();
  const kept = doors.keepDoor(name, made, Date.now());
  if (!kept.ok) return err(`${name} could not be kept sealed — ${kept.error.message}`);
  return doors.doorOf(name) === made ? ok(made) : unread;
};

/** `old` where an older build kept one in clear, else a new one. */
const oldOr = (old: string | undefined) => (): string => (old === undefined || old === '' ? newSealKey() : old);

/** The relay's three, each moved in from `old` — the config's, kept in clear by an older build — or made, once, where
 *  the store holds none. */
export const relayTokens = (doors: Doors, old: { readonly [K in keyof RelayKeys]?: string | undefined } = {}): Result<RelayKeys, string> => {
  const daemonToken = sealedToken(doors, RELAY_DAEMON, oldOr(old.daemonToken));
  if (!daemonToken.ok) return daemonToken;
  const phoneToken = sealedToken(doors, RELAY_PHONE, oldOr(old.phoneToken));
  if (!phoneToken.ok) return phoneToken;
  const sealKey = sealedToken(doors, RELAY_SEAL, oldOr(old.sealKey));
  return sealKey.ok ? ok({ daemonToken: daemonToken.value, phoneToken: phoneToken.value, sealKey: sealKey.value }) : sealKey;
};

/** What an older build kept in clear, by the door each goes behind. */
const inClear = (c: Config): readonly (readonly [string, string | undefined])[] => [[RELAY_DAEMON, c.relay.daemonToken], [RELAY_PHONE, c.relay.phoneToken], [RELAY_SEAL, c.relay.sealKey]];

/** The tokens an older build kept in clear moved into the store, then taken out of `config.json` — only once the store
 *  gives every one back. An empty one is taken out with nothing moved. What it cannot keep stays, for the next start. */
export const sealOldTokens = async (path: string, doors: Doors): Promise<Result<void, string>> => {
  const failed: string[] = [];
  const written = await writeConfig(path, (now) => {
    const old = inClear(now);
    for (const [name, token] of old) {
      const moved = token === undefined || token === '' ? null : sealedToken(doors, name, () => token);
      if (moved?.ok === false) failed.push(moved.error);
    }
    if (failed.length > 0 || old.every(([, token]) => token === undefined)) return null;
    return { relay: { ...now.relay, daemonToken: undefined, phoneToken: undefined, sealKey: undefined } };
  });
  if (failed.length > 0) return err(failed.join(' · '));
  return written.ok ? ok(undefined) : err(written.error);
};

/** The config as the file holds it — with what an older build kept in clear moved into the store first, where it holds
 *  any. What could not be moved is said, and stays for the next start. */
export const sealedConfig = async (path: string, doors: Doors): Promise<Config> => {
  const read = await readConfig(path);
  if (inClear(read).every(([, token]) => token === undefined)) return read;
  const moved = await sealOldTokens(path, doors);
  if (!moved.ok) process.stderr.write(`tokens left in ${path} for the next start: ${moved.error}\n`);
  return readConfig(path);
};
