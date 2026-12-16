// `briefy pair` and `briefy relay` (hosted relay, 2026-10-01): a phone paired with this Mac, through the relay Briefy
// hosts or one on this machine. The keys are made once and sealed in the store (`harness/relay-keys.ts`); the link
// holds them, so it is a secret, shown in this terminal alone.
import { paths } from './core/paths.js';
import { phoneLink } from './core/relay.js';
import { err, type Result } from './core/result.js';
import { openStore } from './memory/store.js';
import { HOSTED_RELAY, relayKeys, type RelayConfig } from './harness/relay-keys.js';
import { scanText, startLanRelay } from './harness/relay-stub.js';

const RELAY_PORT = 4712;

const failed = (why: string): void => {
  process.stdout.write(`${why}\n`);
  process.exitCode = 1;
};

/** The relay's keys made, or read, in the store this home keeps them in — opened for that alone, and closed. */
const keysAt = async (url: string): Promise<Result<RelayConfig, string>> => {
  const store = openStore(paths.db);
  if (!store.ok) return err(`the store at ${paths.db} cannot be opened — ${store.error.message}`);
  const relay = await relayKeys(paths.config, store.value, url);
  store.value.close();
  return relay;
};

/** The pairing text: the QR of the link where a terminal shows it, then the link for a paste (owner 2026-10-01: "QR
 *  code first, paste as backup"). The link holds both of the phone's keys: it is a secret, and this terminal's. */
const pairingText = (links: readonly string[]): string => `${process.stdout.isTTY ? scanText(links[0]) : ''}${links.map((link) => `phone: ${link}`).join('\n')}\n`;

/** `briefy pair [url]`: this Mac on the relay Briefy hosts (or `url`), its keys made once, and the link a phone opens.
 *  A running daemon watches its config and dials within seconds; nothing is paused for it. */
export const pairCommand = async (): Promise<void> => {
  const [, , , url] = process.argv;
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
