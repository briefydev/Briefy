// `briefy pair` and `briefy relay` (hosted relay, 2026-10-01): a phone paired with this Mac, through the relay Briefy
// hosts or one on this machine. The keys are made once and sealed in the store (`harness/relay-keys.ts`); the link
// holds them, so it is a secret, shown in this terminal alone.
import { paths } from './core/paths.js';
import { phoneLink } from './core/relay.js';
import { err, ok, type Result } from './core/result.js';
import { openStore, type Store } from './memory/store.js';
import { HOSTED_RELAY, relayKeys, type RelayConfig } from './harness/relay-keys.js';
import { phoneKeysIn, renewPhone } from './core/sealed-tokens.js';
import { scanText, startLanRelay } from './harness/relay-stub.js';
import { askToRenew, NO_DAEMON, notCutSaid, renewedSaid, UNREAD, type Renewed } from './clients/phone-renew.js';

const RELAY_PORT = 4712;
const NEW = '--new';
/** Where the words after `briefy pair` begin. */
const PAIR_WORDS_AT = 3;

const failed = (why: string): void => {
  process.stdout.write(`${why}\n`);
  process.exitCode = 1;
};

/** The store this home keeps the relay's keys in, opened for `read` alone, and closed. */
const inStore = async <T>(read: (doors: Store) => Promise<Result<T, string>>): Promise<Result<T, string>> => {
  const store = openStore(paths.db);
  if (!store.ok) return err(`the store at ${paths.db} cannot be opened — ${store.error.message}`);
  const done = await read(store.value);
  store.value.close();
  return done;
};
/** The relay's keys made, or read. */
const keysAt = (url: string): Promise<Result<RelayConfig, string>> => inStore((doors) => relayKeys(paths.config, doors, url));

/** The phone paired before cut off: by the daemon, or here where none runs. */
const cutOff = async (): Promise<Result<Renewed, string>> => {
  const keys = (): Promise<Result<string, string>> => inStore((doors) => Promise.resolve(ok(phoneKeysIn(doors))));
  const before = await keys(), asked = await askToRenew(paths.socket);
  if (asked?.ok === true) return asked;
  if (asked !== null) {
    // A daemon whose answer was lost may have replaced the keys: the store says whether it did.
    const after = await keys();
    return before.ok && after.ok && before.value !== after.value ? ok({ work: UNREAD, left: asked.error }) : asked;
  }
  const renewed = await inStore((doors) => renewPhone(paths.config, doors));
  return renewed.ok ? ok({ work: NO_DAEMON, left: renewed.value }) : renewed;
};

/** The pairing text: the QR of the link where a terminal shows it, then the link for a paste (owner 2026-10-01: "QR
 *  code first, paste as backup"). The link holds both of the phone's keys: it is a secret, and this terminal's. */
const pairingText = (links: readonly string[]): string => `${process.stdout.isTTY ? scanText(links[0]) : ''}${links.map((link) => `phone: ${link}`).join('\n')}\n`;

/** `briefy pair [--new] [url]`: this Mac on the relay Briefy hosts (or `url`), its keys made once, and the link a phone
 *  opens. `--new`: every phone paired before is cut off first. A running daemon watches its config and dials within seconds. */
export const pairCommand = async (): Promise<void> => {
  const words = process.argv.slice(PAIR_WORDS_AT), url = words.find((word) => word !== NEW);
  if (words.includes(NEW)) {
    const cut = await cutOff();
    if (!cut.ok) {
      failed(notCutSaid(cut.error));
      return;
    }
    process.stdout.write(renewedSaid(cut.value));
    if (cut.value.left !== '') process.exitCode = 1;
  }
  const relay = await keysAt(url ?? HOSTED_RELAY);
  if (!relay.ok) {
    failed(relay.error);
    return;
  }
  process.stdout.write(`this Mac dials ${relay.value.url} — what crosses it is sealed end to end; the relay reads none of it\n${pairingText([phoneLink(relay.value.url, relay.value.id, relay.value.phoneToken, relay.value.sealKey)])}`);
};

/** `briefy relay [port]`: the relay on this machine — the same code the Worker runs — for a phone on the LAN. The
 *  daemon here dials it on loopback; the phone opens it at this machine's Wi-Fi address. */
export const relayCommand = async (): Promise<void> => {
  const [, , , port] = process.argv;
  const listen = port === undefined ? RELAY_PORT : Number(port);
  const relay = await keysAt(`http://127.0.0.1:${String(listen)}`);
  if (!relay.ok) {
    failed(relay.error);
    return;
  }
  const started = await startLanRelay({ host: '0.0.0.0', port: listen, id: relay.value.id, phoneToken: relay.value.phoneToken, sealKey: relay.value.sealKey });
  if (!started.ok) {
    failed(started.error);
    return;
  }
  process.stdout.write(`relay listening on ${started.value.url} — this Mac's daemon dials it; \`briefy pair\` goes back to the hosted one\n${pairingText(started.value.phones)}plain http on your network, sealed end to end: what crosses it stays unread\n`);
  await new Promise<void>((resolve) => {
    process.once('SIGINT', () => {
      void started.value.close().then(resolve);
    });
  });
};
