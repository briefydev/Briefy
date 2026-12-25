// The way out of an open session's traffic that Briefy carries: through the user's own HTTP proxy, and trusting the
// user's own certificate authorities, where the session's environment names them. Kept by worker id, since one proxy and
// one login forwarder serve many sessions.
import { realpath } from 'node:fs/promises';
import { Agent, request, type ClientRequest, type IncomingMessage, type OutgoingHttpHeaders, type ServerResponse } from 'node:http';
import { Agent as SecureAgent } from 'node:https';
import { BlockList, connect, isIP, isIPv4, isIPv6, type Socket } from 'node:net';
import { resolve } from 'node:path';
import { connect as tlsConnect, rootCertificates, type ConnectionOptions, type TLSSocket } from 'node:tls';
import { attempt, tryCatch } from '../core/result.js';
import { answerInto } from './forward.js';
import { wholeWritten } from './jail-written.js';

export type Address = { readonly host: string; readonly port: number };
type Variables = Readonly<Record<string, string>>;
export type Onward = {
  /** The user's proxy for this address, or null where it is reached directly. */
  readonly proxyFor: (to: Address, plain?: 'http') => URL | null;
  /** The certificates of the user's own authorities, beside the public roots. */
  readonly authorities: readonly string[];
  /** Whether the environment names a proxy that is not used here: of another kind, or by an address that cannot be read. */
  readonly unused: boolean;
  /** Aborted at the session's end, which closes what it still has open. */
  readonly ended: AbortSignal;
};

/** Lowercase first, as curl and Node's proxy agents read them. */
const SECURE = ['https_proxy', 'HTTPS_PROXY', 'all_proxy', 'ALL_PROXY'] as const;
const PLAIN = ['http_proxy', 'HTTP_PROXY', 'all_proxy', 'ALL_PROXY'] as const;
const BYPASS = ['no_proxy', 'NO_PROXY'] as const;
/** The files the CLIs and their tools read authorities from. */
const AUTHORITIES = ['NODE_EXTRA_CA_CERTS', 'SSL_CERT_FILE', 'CURL_CA_BUNDLE', 'REQUESTS_CA_BUNDLE', 'CODEX_CA_CERTIFICATE'] as const;
const LOOPBACK = 'localhost,127.0.0.1,::1';
const HTTP_PORT = 80;
const HTTPS_PORT = 443;
const ANSWER_MS = 30_000;
const LONGEST_ANSWER = 65_536;
const HEAD_END = '\r\n\r\n';

const first = (env: Variables, names: readonly string[]): string => names.map((name) => env[name]?.trim() ?? '').find((value) => value !== '') ?? '';

/** A proxy's address as the variables hold it: a bare `host:port` is an HTTP proxy. */
const addressOf = (said: string): URL | null => {
  const full = said.includes('://') ? said : `http://${said}`;
  return said !== '' && URL.canParse(full) ? new URL(full) : null;
};
const overHttp = (proxy: URL | null): URL | null => (proxy?.protocol === 'http:' || proxy?.protocol === 'https:' ? proxy : null);
const bare = (host: string): string => host.replace(/^\[|\]$/gu, '').toLowerCase();

const inRange = (range: string): ((to: Address) => boolean) => {
  const [net = '', bits = ''] = range.split('/'), list = new BlockList();
  const made = attempt(() => { list.addSubnet(net, Number(bits), isIPv6(net) ? 'ipv6' : 'ipv4'); });
  return ({ host }) => made.ok && isIP(host) !== 0 && list.check(host, isIPv6(host) ? 'ipv6' : 'ipv4');
};
/** One entry of `NO_PROXY`: everything, a range of addresses, or a name with those under it, on one port where it names one. */
const bypassOf = (entry: string): ((to: Address) => boolean) => {
  if (entry === '*') return () => true;
  if (entry.includes('/')) return inRange(entry);
  const [, named = entry, port] = isIPv6(entry) ? [] : /^(.*):(\d+)$/u.exec(entry) ?? [];
  const name = bare(named).replace(/^\*?\./u, '');
  return (to) => (port === undefined || Number(port) === to.port) && (to.host === name || to.host.endsWith(`.${name}`));
};
const isLoopback = (host: string): boolean => host === 'localhost' || host.endsWith('.localhost') || host === '::1' || (isIPv4(host) && host.startsWith('127.'));

const PEM = /-----BEGIN CERTIFICATE-----[\s\S]+?-----END CERTIFICATE-----/gu;
/** A file that cannot be read adds nothing, as it adds nothing for the CLI. Read by its real path: a system's bundle is
 *  often a link to it. */
const certificatesIn = async (file: string): Promise<readonly string[]> => {
  const read = await tryCatch(async () => (await wholeWritten(await realpath(file))).toString('utf8'));
  return read.ok ? read.value.match(PEM) ?? [] : [];
};
/** The user's own authorities, beside the public roots: those in the files `env` names, for a session in `cwd`. */
export const authoritiesOf = async (env: Variables, cwd: string): Promise<readonly string[]> => {
  const files = new Set(AUTHORITIES.map((name) => env[name] ?? '').filter((file) => file !== '').map((file) => resolve(cwd, file)));
  const known = new Set(rootCertificates.map((pem) => pem.trim()));
  return [...new Set((await Promise.all([...files].map(certificatesIn))).flat())].filter((pem) => !known.has(pem));
};

/** The way out that `env` names, trusting `authorities` too. */
export const onwardOf = (env: Variables, authorities: readonly string[] = [], ended: AbortSignal = new AbortController().signal): Onward => {
  const named = [first(env, SECURE), first(env, PLAIN)] as const, [secure, plain] = [overHttp(addressOf(named[0])), overHttp(addressOf(named[1]))];
  const past = first(env, BYPASS).split(/[\s,]+/u).filter((entry) => entry !== '').map(bypassOf);
  return {
    proxyFor: (to, over) => {
      const at = { host: bare(to.host), port: to.port };
      return isLoopback(at.host) || past.some((goes) => goes(at)) ? null : over === 'http' ? plain : secure;
    },
    authorities,
    unused: (named[0] !== '' && secure === null) || (named[1] !== '' && plain === null),
    ended,
  };
};

const ways = new Map<string, Onward>();
/** The way out of one session from here on, until what this answers is called. */
export const sendOnward = (who: string, way: Onward): (() => void) => {
  ways.set(who, way);
  return () => { if (ways.get(who) === way) ways.delete(who); };
};
/** The way out a session was given: null for every other worker, whose connections are made as they always were. */
export const onwardFor = (who: string): Onward | null => ways.get(who) ?? null;

/** What an open session's own processes are told beside its environment where that names a proxy: Briefy's login
 *  forwarders listen on loopback, which the user's proxy cannot reach. */
export const besideProxy = (env: Variables): Variables => {
  if (first(env, SECURE) === '' && first(env, PLAIN) === '') return {};
  const list = [first(env, BYPASS), LOOPBACK].filter((part) => part !== '').join(',');
  return { NO_PROXY: list, no_proxy: list };
};

const trusted = (way: Onward): Pick<ConnectionOptions, 'ca'> => (way.authorities.length === 0 ? {} : { ca: [...rootCertificates, ...way.authorities] });

const opened = <S extends Socket>(socket: S, event: 'connect' | 'secureConnect'): Promise<S> => new Promise((done, failed) => {
  const cut = (): void => { failed(new Error('the connection was closed')); };
  socket.once('error', failed).once('close', cut).once(event, () => {
    socket.off('error', failed).off('close', cut);
    done(socket);
  });
});

/** The proxy's login, from its address: sent to the proxy and never said. */
const loginOf = (proxy: URL): Readonly<Record<string, string>> => {
  if (proxy.username === '' && proxy.password === '') return {};
  const plain = (part: string): string => { const read = attempt(() => decodeURIComponent(part)); return read.ok ? read.value : part; };
  return { 'proxy-authorization': `Basic ${Buffer.from(`${plain(proxy.username)}:${plain(proxy.password)}`).toString('base64')}` };
};
const portOf = (proxy: URL): number => Number(proxy.port || (proxy.protocol === 'https:' ? HTTPS_PORT : HTTP_PORT));
const serverName = (host: string): Pick<ConnectionOptions, 'servername'> => (isIP(host) === 0 ? { servername: host } : {});

const toProxy = (way: Onward, proxy: URL): Promise<Socket> => {
  const host = bare(proxy.hostname), port = portOf(proxy);
  return proxy.protocol === 'https:' ? opened(tlsConnect({ host, port, ...serverName(host), ...trusted(way) }), 'secureConnect') : opened(connect({ host, port }), 'connect');
};

/** A tunnel to `to` asked of the proxy: `socket` is that tunnel once this resolves. */
const tunnelled = (socket: Socket, to: Address, proxy: URL): Promise<void> => new Promise((done, failed) => {
  let got = Buffer.alloc(0);
  const over = (why?: Error): void => {
    clearTimeout(late);
    socket.off('data', read).off('error', over).off('close', cut);
    if (why === undefined) { done(); return; }
    socket.destroy();
    failed(why);
  };
  const cut = (): void => { over(new Error('your proxy closed the connection')); };
  const late = setTimeout(() => { over(new Error('your proxy did not answer in time')); }, ANSWER_MS);
  const read = (bytes: Buffer): void => {
    got = Buffer.concat([got, bytes]);
    const end = got.indexOf(HEAD_END);
    if (end < 0) {
      if (got.length > LONGEST_ANSWER) over(new Error('your proxy sent an answer that could not be read'));
      return;
    }
    const status = /^HTTP\/1\.[01] (\d{3})/u.exec(got.toString('latin1', 0, end))?.[1] ?? 'something else than HTTP';
    if (!status.startsWith('2')) { over(new Error(`your proxy answered ${status}`)); return; }
    over();
    const rest = got.subarray(end + HEAD_END.length);
    if (rest.length === 0) return;
    // What the other end already said waits for whoever reads the tunnel. Paused only then: Bun's HTTP client does not
    // resume a socket it is given.
    socket.pause();
    socket.unshift(rest);
  };
  socket.on('data', read).once('error', over).once('close', cut);
  const authority = `${isIPv6(to.host) ? `[${to.host}]` : to.host}:${String(to.port)}`;
  const login = Object.entries(loginOf(proxy)).map(([name, value]) => `${name}: ${value}\r\n`).join('');
  socket.write(`CONNECT ${authority} HTTP/1.1\r\nHost: ${authority}\r\n${login}\r\n`);
});

const closedWith = <S extends Socket>(socket: S, signal: AbortSignal): S => {
  const end = (): void => { socket.destroy(); };
  // One that fails before its reader listens, or under the TLS made on it, ends that call alone.
  socket.on('error', end);
  if (signal.aborted) end();
  signal.addEventListener('abort', end, { once: true });
  socket.once('close', () => { signal.removeEventListener('abort', end); });
  return socket;
};

/** A connection to `to`, through the user's proxy where it applies. */
export const dial = async (way: Onward, to: Address): Promise<Socket> => {
  const proxy = way.proxyFor(to);
  if (proxy === null) return closedWith(await opened(connect({ host: to.host, port: to.port }), 'connect'), way.ended);
  const socket = closedWith(await toProxy(way, proxy), way.ended);
  await tunnelled(socket, to, proxy);
  return socket;
};

/** The same, with TLS to `to` itself inside it. */
export const dialSecure = async (way: Onward, to: Address, protocol: 'h2' | 'http/1.1'): Promise<TLSSocket> => {
  const socket = await dial(way, to);
  const secured = await tryCatch(() => opened(tlsConnect({ socket, ...serverName(to.host), ...trusted(way), ALPNProtocols: [protocol] }), 'secureConnect'));
  if (secured.ok) return closedWith(secured.value, way.ended);
  socket.destroy();
  throw secured.error;
};

/** The agent of one request that goes over `socket`, which ends with it. The request's own `createConnection` would leave
 *  the socket open, and Bun ignores it beside an agent. */
export const onSocket = (socket: Socket): Agent => Object.assign(new Agent({ keepAlive: false }), { createConnection: () => socket });
export const onSecure = (socket: TLSSocket): SecureAgent => Object.assign(new SecureAgent({ keepAlive: false }), { createConnection: () => socket });

type Sent = { readonly method: string; readonly headers: OutgoingHttpHeaders };
const BAD_GATEWAY = 502;
/** A plain HTTP request for `url`, answered into `res`: to the user's proxy by its whole address where that applies. */
const plainOnward = async (way: Onward, url: URL, as: Sent, res: ServerResponse): Promise<ClientRequest> => {
  const to = { host: bare(url.hostname), port: Number(url.port || HTTP_PORT) }, proxy = way.proxyFor(to, 'http');
  if (proxy === null) return request(url, as, answerInto(res));
  const socket = closedWith(await toProxy(way, proxy), way.ended);
  return request({ host: bare(proxy.hostname), port: portOf(proxy), path: url.href, method: as.method, headers: { ...as.headers, ...loginOf(proxy) }, agent: onSocket(socket) }, answerInto(res));
};
/** The same, or null where the user's proxy could not be reached, which `res` then says. */
const requestOnward = async (way: Onward, url: URL, as: Sent, res: ServerResponse): Promise<ClientRequest | null> => {
  const made = await tryCatch(() => plainOnward(way, url, as, res));
  if (made.ok) return made.value;
  res.writeHead(BAD_GATEWAY, { 'content-type': 'text/plain' }).end(made.error.message);
  return null;
};

/** A caller's plain request sent on, by the user's proxy where `way` is given and straight out where not, without the caller's login for this proxy. */
export const sendOn = async (way: Onward | undefined, url: URL, req: IncomingMessage, res: ServerResponse): Promise<void> => {
  const headers = Object.fromEntries(Object.entries(req.headers).filter(([name]) => name !== 'proxy-authorization')), as = { method: req.method ?? 'GET', headers };
  const out = way === undefined ? request(url, as, answerInto(res)) : await requestOnward(way, url, as, res);
  if (out === null) req.resume(); else req.pipe(out.on('error', () => res.destroy()));
};

const OPENED = 'HTTP/1.1 200 Connection Established\r\n\r\n';
/** A tunnel asked for by `client`. One that could not be made says why. */
export const tunnelOnward = async (way: Onward, to: Address, client: Socket, head: Buffer): Promise<void> => {
  const made = await tryCatch(() => dial(way, to));
  if (!made.ok) {
    client.end(`HTTP/1.1 502 Bad Gateway\r\nContent-Type: text/plain\r\nContent-Length: ${String(Buffer.byteLength(made.error.message))}\r\n\r\n${made.error.message}`);
    return;
  }
  const upstream = made.value;
  upstream.on('error', () => { client.destroy(); });
  if (client.destroyed) { upstream.destroy(); return; }
  client.once('close', () => { upstream.destroy(); });
  client.write(OPENED);
  upstream.write(head);
  upstream.pipe(client);
  client.pipe(upstream);
};
