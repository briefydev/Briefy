// The tunnel asked of the user's own proxy: an HTTP CONNECT, or SOCKS5 with its user name and password (RFC 1928, 1929).
import { lookup } from 'node:dns/promises';
import { isIP, isIPv6, type Socket } from 'node:net';
import { attempt, tryCatch } from '../core/result.js';

export type Address = { readonly host: string; readonly port: number };

const ANSWER_MS = 30_000;
const LONGEST_ANSWER = 65_536;
const HEAD_END = '\r\n\r\n';

/** A host as it is dialled: an IPv6 address without its brackets. */
export const bare = (host: string): string => host.replace(/^\[|\]$/gu, '').toLowerCase();
const decoded = (part: string): string => { const read = attempt(() => decodeURIComponent(part)); return read.ok ? read.value : part; };
const loginIn = (proxy: URL): { readonly user: string; readonly password: string } | null =>
  proxy.username === '' && proxy.password === '' ? null : { user: decoded(proxy.username), password: decoded(proxy.password) };
/** The proxy's login, from its address: sent to the proxy and never said. */
export const loginOf = (proxy: URL): Readonly<Record<string, string>> => {
  const login = loginIn(proxy);
  return login === null ? {} : { 'proxy-authorization': `Basic ${Buffer.from(`${login.user}:${login.password}`).toString('base64')}` };
};

type Talk = {
  readonly say: (bytes: Buffer | string) => void;
  /** The proxy's next answer. `length` reads what has come so far: its whole length, or 0 while that is not known. */
  readonly heard: (length: (got: Buffer) => number) => Promise<Buffer>;
};
/** `ask` holds the socket until it ends. One that fails closes it. */
const talking = async (socket: Socket, ask: (talk: Talk) => Promise<void>): Promise<void> => {
  let got = Buffer.alloc(0);
  let look = (): void => undefined;
  const failure = Promise.withResolvers<never>();
  // Nothing may be waiting for an answer when it fails.
  failure.promise.catch(() => undefined);
  const cut = (): void => { failure.reject(new Error('your proxy closed the connection')); };
  const read = (bytes: Buffer): void => { got = Buffer.concat([got, bytes]); look(); };
  const late = setTimeout(() => { failure.reject(new Error('your proxy did not answer in time')); }, ANSWER_MS);
  const heard: Talk['heard'] = (length) => Promise.race([failure.promise, new Promise<Buffer>((done, failed) => {
    look = () => {
      const whole = length(got);
      if (whole > 0 && got.length >= whole) {
        look = () => undefined;
        const answer = got.subarray(0, whole);
        got = got.subarray(whole);
        done(answer);
      } else if (got.length > LONGEST_ANSWER) failed(new Error('your proxy sent an answer that could not be read'));
    };
    look();
  })]);
  socket.on('data', read).once('error', failure.reject).once('close', cut);
  try { await ask({ say: (bytes) => { socket.write(bytes); }, heard }); } catch (cause) {
    socket.destroy();
    throw cause;
  } finally {
    clearTimeout(late);
    socket.off('data', read).off('error', failure.reject).off('close', cut);
  }
  if (got.length === 0) return;
  // What the other end already said waits for whoever reads the tunnel. Paused only then: Bun's HTTP client does not
  // resume a socket it is given.
  socket.pause();
  socket.unshift(got);
};

const overHttp = (to: Address, proxy: URL) => async ({ say, heard }: Talk): Promise<void> => {
  const authority = `${isIPv6(to.host) ? `[${to.host}]` : to.host}:${String(to.port)}`;
  const login = Object.entries(loginOf(proxy)).map(([name, value]) => `${name}: ${value}\r\n`).join('');
  say(`CONNECT ${authority} HTTP/1.1\r\nHost: ${authority}\r\n${login}\r\n`);
  const head = await heard((got) => { const end = got.indexOf(HEAD_END); return end < 0 ? 0 : end + HEAD_END.length; });
  const status = /^HTTP\/1\.[01] (\d{3})/u.exec(head.toString('latin1'))?.[1] ?? 'something else than HTTP';
  if (!status.startsWith('2')) throw new Error(`your proxy answered ${status}`);
};

const SOCKS5 = 5;
const LOGIN_VERSION = 1;
const NO_LOGIN = 0;
const WITH_LOGIN = 2;
const CONNECT = 1;
const IPV4 = 1;
const NAME = 3;
const IPV6 = 4;
const REPLY_BYTES = 2;
/** Version, answer, a zero and the kind of the address that follows. */
const ANSWER_HEAD = 4;
const PORT_BYTES = 2;
const LONGEST_FIELD = 255;
const GROUPS = 8;
const HEX = 16;
/** Each kind of address by its length: a name says its own in its first byte. */
const ADDRESS_BYTES: Readonly<Record<number, number>> = { [IPV4]: 4, [IPV6]: 16 };

const field = (text: string, what: string): Buffer => {
  const bytes = Buffer.from(text);
  if (bytes.length > LONGEST_FIELD) throw new Error(`${what} is too long for a SOCKS proxy`);
  return Buffer.concat([Buffer.from([bytes.length]), bytes]);
};
const twoBytes = (value: number): Buffer => { const bytes = Buffer.alloc(PORT_BYTES); bytes.writeUInt16BE(value); return bytes; };
const ipv6Bytes = (host: string): Buffer => {
  // The URL parser writes every form of the address as groups of hex digits.
  const [left = '', right = ''] = bare(new URL(`http://[${host}]`).hostname).split('::');
  const groups = (part: string): readonly string[] => part.split(':').filter((group) => group !== '');
  const [before, after] = [groups(left), groups(right)];
  const zeros = Array.from({ length: GROUPS - before.length - after.length }, () => '0');
  return Buffer.concat([...before, ...zeros, ...after].map((group) => twoBytes(Number.parseInt(group, HEX))));
};
const addressBytes = (host: string): Buffer => {
  if (isIPv6(host)) return Buffer.concat([Buffer.from([IPV6]), ipv6Bytes(host)]);
  if (isIP(host) !== 0) return Buffer.from([IPV4, ...host.split('.').map(Number)]);
  return Buffer.concat([Buffer.from([NAME]), field(host, 'the host name')]);
};
const answerLength = (got: Buffer): number => {
  const kind = got[ANSWER_HEAD - 1], named = got[ANSWER_HEAD];
  if (kind === undefined || named === undefined) return 0;
  return ANSWER_HEAD + (ADDRESS_BYTES[kind] ?? named + 1) + PORT_BYTES;
};
const logIn = async ({ say, heard }: Talk, login: { readonly user: string; readonly password: string }): Promise<void> => {
  say(Buffer.concat([Buffer.from([LOGIN_VERSION]), field(login.user, 'the proxy’s user name'), field(login.password, 'the proxy’s password')]));
  if ((await heard(() => REPLY_BYTES))[1] !== 0) throw new Error('your proxy refused its login');
};
const found = async (host: string): Promise<string> => {
  const at = await tryCatch(() => lookup(host));
  if (!at.ok) throw new Error(`no address was found for ${host}`);
  return at.value.address;
};
const overSocks = (to: Address, proxy: URL) => async (talk: Talk): Promise<void> => {
  const login = loginIn(proxy), methods = login === null ? [NO_LOGIN] : [NO_LOGIN, WITH_LOGIN];
  // `socks5` finds the address here, `socks5h` leaves the name to the proxy, as curl does.
  const host = proxy.protocol === 'socks5h:' ? to.host : await found(to.host);
  talk.say(Buffer.from([SOCKS5, methods.length, ...methods]));
  const [version, method] = await talk.heard(() => REPLY_BYTES);
  if (version !== SOCKS5) throw new Error('your proxy answered something else than SOCKS5');
  if (method === WITH_LOGIN && login !== null) await logIn(talk, login);
  else if (method !== NO_LOGIN) throw new Error('your proxy wants a login its address does not give');
  talk.say(Buffer.concat([Buffer.from([SOCKS5, CONNECT, 0]), addressBytes(host), twoBytes(to.port)]));
  // A refusal may come without an address after it.
  const [, answer] = await talk.heard((got) => ((got[1] ?? 0) === 0 ? answerLength(got) : REPLY_BYTES));
  if (answer !== 0) throw new Error(`your proxy answered SOCKS error ${String(answer)}`);
};

export const isSocks5 = (proxy: URL): boolean => proxy.protocol === 'socks5:' || proxy.protocol === 'socks5h:';
/** Asks `proxy`, on the other end of `socket`, for a tunnel to `to`: `socket` is that tunnel once this resolves. */
export const tunnelled = (socket: Socket, to: Address, proxy: URL): Promise<void> => talking(socket, (isSocks5(proxy) ? overSocks : overHttp)(to, proxy));
