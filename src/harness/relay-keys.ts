// A relay's keys, made once (hosted relay, 2026-10-01): the daemon's id, its bearer, the phone's key and the seal
// key, each random; the id kept in the config, the rest sealed in the store (`core/sealed-tokens.ts`). A random id: on a relay
// many Macs share, the first daemon to dial an id claims it, and a hostname is an id anyone could guess first.
import { featureOn, PHONE_OFF, readConfig, relayOf, writeConfig, type Config } from '../core/config.js';
import { attempt, err, ok, type Result } from '../core/result.js';
import { newSealKey } from '../core/seal.js';
import { dropTickets, relayTokens, renewPhone, type Doors, type PhoneDoors, type RelayKeys } from '../core/sealed-tokens.js';
import type { Dial } from './relay-dial.js';

export type RelayConfig = Config['relay'] & RelayKeys;

/** The relay Briefy hosts (`relay/README.md`): what `briefy pair` points a daemon at. */
export const HOSTED_RELAY = 'https://relay.briefy.sh';

const ID_BYTES = 16;
const randomWord = (): string => newSealKey().slice(0, ID_BYTES);

/** What an address holds that no relay's does: a login, a query, a fragment, or a port nothing listens on. */
const foreign = (url: URL): boolean => url.username !== '' || url.password !== '' || url.search !== '' || url.hash !== '' || url.port === '0';
/** **A relay's address as it is kept** (2026-11-24): `https://`, or `http://` on this machine or network, and a host, with no
 *  slash at its end — no relay path opens with one. Written down as it was typed, one with no scheme ended the daemon at its
 *  dial, at every start, until a good one was written. */
const bare = (at: string): string => (at.endsWith('/') ? bare(at.slice(0, -1)) : at);
const relayAddress = (typed: string): Result<string, string> => {
  const read = attempt(() => new URL(typed.trim()));
  const url = read.ok && (read.value.protocol === 'https:' || read.value.protocol === 'http:') && !foreign(read.value) ? read.value : null;
  return url === null ? err(`“${typed.trim()}” is not a relay address: it starts with https:// and names the relay, as ${HOSTED_RELAY} does`) : ok(bare(`${url.origin}${url.pathname}`));
};

/** The address to keep: the one given, refused where it is none; else the kept one, without a slash at its end. */
const addressOf = (kept: string, given: string | undefined): Result<string, string> => {
  if (given !== undefined) return relayAddress(given);
  const read = relayAddress(kept);
  return ok(read.ok ? read.value : kept);
};

/** `relay` with its id made where it has none, at the address to keep — and no key in clear written back. */
const filledAt = (relay: Config['relay'], url: string): Config['relay'] => ({
  url, id: relay.id === '' ? randomWord() : relay.id,
  pushTickets: relay.pushTickets, activityTickets: relay.activityTickets, activityEndedAt: relay.activityEndedAt, summaryAt: relay.summaryAt, summarySent: relay.summarySent,
});

/** The relay with every missing key made — the three sealed, before the address is written — and the config written
 *  back when it changed; with nothing written where the address given is refused. **Made from what the file holds when its turn to write comes** (2026-11-27): the relay was
 *  read first and written whole after, so a ticket a phone registered in between was written back out. */
export const relayKeys = async (path: string, doors: Doors, given?: string): Promise<Result<RelayConfig, string>> => {
  const made: { relay: Result<RelayConfig, string> } = { relay: err('the relay was not read') };
  const written = await writeConfig(path, ({ relay, off }) => {
    const url = featureOn({ off }, 'phone') ? addressOf(relay.url, given) : err(PHONE_OFF);
    const keys = url.ok ? relayTokens(doors, relay) : url;
    const filled = url.ok ? filledAt(relay, url.value) : relay;
    made.relay = keys.ok ? ok({ ...filled, ...keys.value }) : keys;
    return keys.ok && JSON.stringify(filled) !== JSON.stringify(relay) ? { relay: filled } : null;
  });
  return written.ok ? made.relay : err(written.error);
};

/** The daemon's dial, kept in step with the config: `briefy pair` writes a relay in, and within `everyMs` the
 *  daemon dials it — no restart, no work paused. A relay taken out, or changed, is hung up on (and dialed anew).
 *  `relay`: what the file held at the last look, null before the first — a phone paired, or its ticket spent, since the
 *  daemon's own copy of the config was made is in it. */
export const watchRelay = (o: { readonly path: string; readonly doors: PhoneDoors; readonly start: (relay: RelayConfig) => Dial; readonly everyMs: number; readonly log: (line: string) => void }): Pick<Dial, 'stop' | 'phone'> & { /** `renewPhone`, with the phone's dial cut and the new one begun at once. */ readonly renew: () => ReturnType<typeof renewPhone>; readonly relay: () => Config['relay'] | null } => {
  let dial: Dial | null = null;
  let held: Config['relay'] | null = null;
  let seen = '', phoneKeys = '';
  /** Keys replaced while it runs cut off the phone that holds the old ones; a relay moved or turned off only hangs up. */
  let cutting: Promise<unknown> | undefined, looks = Promise.resolve();
  const cut = (): void => { cutting = Promise.all([cutting, dial?.cut()]); };
  const hangUp = (keys: RelayConfig | null): void => {
    const [was, now] = [phoneKeys, keys === null ? phoneKeys : keys.phoneToken + keys.sealKey];
    phoneKeys = now;
    if (was !== '' && was !== now) cut();
    else dial?.stop();
  };
  const looked = async (): Promise<void> => {
    const read = relayOf(await readConfig(o.path));
    // A relay named by hand, or by an older Briefy, gets the keys it lacks before it is dialed.
    const made = read.url === '' ? null : await relayKeys(o.path, o.doors);
    const keys = made?.ok === true ? made.value : null;
    held = keys ?? read;
    // What the dial is made of: a phone's push ticket kept beside it (`relay-push.ts`) is no reason to hang up.
    // What a phone keeps here — its tickets, when its activity ended, its summary's time and day — is no change of relay.
    const now = JSON.stringify({ ...held, pushTickets: [], activityTickets: [], activityEndedAt: 0, summaryAt: '', summarySent: 0 });
    if (now === seen) return;
    seen = now;
    hangUp(keys);
    dial = keys === null ? null : o.start(keys);
    if (made?.ok === false) o.log(`relay: not dialed — ${made.error}`);
  };
  /** One after another: a look that read the keys before they were replaced never dials after the one that follows it. */
  const look = (): Promise<void> => { looks = looks.then(looked, looked); return looks; };
  void look();
  const timer = setInterval(() => void look(), o.everyMs);
  return {
    stop: () => {
      clearInterval(timer);
      dial?.stop();
    },
    phone: () => dial?.phone() ?? false,
    renew: async () => { const renewed = await renewPhone(o.path, o.doors); if (renewed.ok) { cut(); dial = null; seen = phoneKeys = ''; } await look(); await cutting; return renewed.ok ? dropTickets(o.path, o.doors, renewed.value) : renewed; },
    relay: () => held,
  };
};
