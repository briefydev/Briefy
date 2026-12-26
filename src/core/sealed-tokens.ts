// The relay's tokens — the daemon's and the phone's — and its seal key (`harness/relay-keys.ts`), and the paired
// browser's token (`clients/browser.ts`), kept sealed in the store beside the API keys (`memory/store-secrets.ts`),
// never in a file in clear. A build before this one kept them in `config.json`: each is read once, moved in, and taken
// out of the file once the store gives it back, so a phone or a browser paired before keeps working with nothing to
// do. Nothing here says a token: an error names the door alone.
import { readConfig, writeConfig, type Config } from './config.js';
import { err, ok, type Result } from './result.js';
import { removePhones } from './phones-kept.js';
import { newSealKey } from './seal.js';
import type { LaterStore } from '../memory/store-later.js';
import type { SecretStore } from '../memory/store-secrets.js';

export type Doors = Pick<SecretStore, 'doorOf' | 'hasDoor' | 'keepDoor'>;
/** …with the commands a phone sent and the daemon keeps until they end. */
export type PhoneDoors = Doors & Pick<SecretStore, 'forgetDoor'> & Pick<LaterStore, 'cutLater'>;
export type RelayKeys = { readonly daemonToken: string; readonly phoneToken: string; readonly sealKey: string };

const RELAY_DAEMON = 'relay.daemon';
const RELAY_PHONE = 'relay.phone';
const RELAY_SEAL = 'relay.seal';
export const BROWSER_TOKEN = 'browser.token';

/** The token kept under `name`; where none is, `make`'s, kept and read back. Where the store cannot keep it, an error
 *  that names the door alone. One kept that does not open is that error too, with nothing made over it: a new token
 *  written there would cut off the phone, or the browser, paired with the old one. */
export const sealedToken = (doors: Doors, name: string, make: () => string): Result<string, string> => {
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

/** The two keys a phone holds, as they are kept now: to tell whether they were replaced. */
export const phoneKeysIn = (doors: Pick<Doors, 'doorOf'>): string => [RELAY_PHONE, RELAY_SEAL].map((name) => doors.doorOf(name) ?? '').join(' ');

/** A new key for the phone and a new seal key, in place of the ones kept: an error where neither was replaced, else what
 *  could not be, '' for nothing. */
const renewPhoneTokens = (doors: Doors): Result<string, string> => {
  const names = [RELAY_PHONE, RELAY_SEAL];
  const refused = names.flatMap((name) => {
    const kept = doors.keepDoor(name, newSealKey(), Date.now());
    return kept.ok ? [] : [`${name} could not be replaced — ${kept.error.message}`];
  });
  return refused.length === names.length ? err(refused.join(' · ')) : ok(refused.join(''));
};

const NOT_DROPPED = 'its push tickets could not be dropped';
const notRemoved = (r: Result<unknown, Error>): string => (r.ok ? '' : `the phones that may answer cards could not be removed: ${r.error.message}`);
/** **Every phone paired before is cut off**: its keys are replaced, so one that holds the old ones reaches nothing here, the
 *  commands it sent that wait are ended, no phone is registered any more, and its push tickets go, in the config's own turn to be written. An error where it
 *  is not cut off; one new key cuts it off, and what then could not be done is the answer, '' for nothing. */
export const renewPhone = async (path: string, doors: PhoneDoors): Promise<Result<string, string>> => {
  const done: { keys: Result<string, string>; lines: Result<void, Error>; phones: Result<unknown, Error> } = { keys: err('the relay was not read'), lines: ok(undefined), phones: ok(undefined) };
  const written = await writeConfig(path, ({ relay }) => {
    done.keys = renewPhoneTokens(doors);
    if (!done.keys.ok) return null;
    done.lines = doors.cutLater();
    done.phones = removePhones(doors);
    return { relay: { ...relay, pushTickets: [], activityTickets: [] } };
  });
  if (!done.keys.ok) return written.ok ? done.keys : err(written.error);
  const left = [done.keys.value, done.lines.ok ? '' : `the merges it sent that wait could not be ended: ${done.lines.error.message}`, notRemoved(done.phones), written.ok ? '' : `${NOT_DROPPED}: ${written.error}`];
  return ok(left.filter((l) => l !== '').join(' · '));
};

/** The push tickets and the registered phones dropped once more, after the calls of the phone that was cut off have ended: one of
 *  them can keep its own behind the first drop. `left`: what of the cut could not be done, this too where it could not. */
export const dropTickets = async (path: string, doors: Pick<PhoneDoors, 'forgetDoor'>, left: string): Promise<Result<string, string>> => {
  const phones = notRemoved(removePhones(doors));
  const written = await writeConfig(path, ({ relay }) => ({ relay: { ...relay, pushTickets: [], activityTickets: [] } }));
  return ok([left, left.includes(phones) ? '' : phones, written.ok || left.includes(NOT_DROPPED) ? '' : `${NOT_DROPPED}: ${written.error}`].filter((l) => l !== '').join(' · '));
};

/** What an older build kept in clear, by the door each goes behind. */
const inClear = (c: Config): readonly (readonly [string, string | undefined])[] => [[RELAY_DAEMON, c.relay.daemonToken], [RELAY_PHONE, c.relay.phoneToken], [RELAY_SEAL, c.relay.sealKey], [BROWSER_TOKEN, c.browser.token]];
/** None of them is there: nothing to move. */
const noneInClear = (c: Config): boolean => inClear(c).every(([, token]) => token === undefined || token === '');

/** The tokens an older build kept in clear moved into the store, then taken out of `config.json` — only once the store
 *  gives every one back. What it cannot keep stays, for the next start. */
export const sealOldTokens = async (path: string, doors: Doors): Promise<Result<void, string>> => {
  const failed: string[] = [];
  const written = await writeConfig(path, (now) => {
    if (noneInClear(now)) return null;
    for (const [name, token] of inClear(now)) {
      const moved = token === undefined || token === '' ? null : sealedToken(doors, name, () => token);
      if (moved?.ok === false) failed.push(moved.error);
    }
    if (failed.length > 0) return null;
    return { relay: { ...now.relay, daemonToken: undefined, phoneToken: undefined, sealKey: undefined }, browser: { ...now.browser, token: '' } };
  });
  if (failed.length > 0) return err(failed.join(' · '));
  return written.ok ? ok(undefined) : err(written.error);
};

/** The config as the file holds it — with what an older build kept in clear moved into the store first, where it holds
 *  any. What could not be moved is said, and stays for the next start. */
export const sealedConfig = async (path: string, doors: Doors): Promise<Config> => {
  const read = await readConfig(path);
  if (noneInClear(read)) return read;
  const moved = await sealOldTokens(path, doors);
  if (!moved.ok) process.stderr.write(`tokens left in ${path} for the next start: ${moved.error}\n`);
  return readConfig(path);
};
