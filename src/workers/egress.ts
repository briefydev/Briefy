// The jail's one way out, by name (rooms task row 6; the reference's sandbox parity-plus; the owner's call, 2026-09-27:
// ask on a card). A jailed process could reach any host on port 443. Now its web traffic goes through a proxy of the
// daemon's own on loopback — the only address the jail lets it reach — told to it as HTTPS_PROXY, with its worker id as
// the proxy's user so the proxy knows who asks. A host gets through on the policy's word (`harness/egress-policy.ts`):
// on the list, allowed always for this repo, or allowed on a card you answered. A port of its own
// needs its own yes. A host the policy refuses is answered 403 and goes nowhere. On Linux the jail's network is a namespace of its own and
// the proxy is carried into it over a socket (`forward.ts egressOutside`), so there too the proxy is the only way out.
// A room whose login is met at a TLS door (Copilot's, `login-mask-tls.ts`) has its connections to that login's hosts
// handed to the door, not tunnelled: the door swaps its placeholder for the real token, call by call. A host a door
// answers as is reached over https alone: a plain http call to it is refused, never carried past the door. The door
// is the login masks' (`doorFor`), or a trace's that answers every call itself (`cli-trace.ts`).
//
// **Each worker's proxy address carries a password of its own** (scale step 2, design §4.7), as Claude Code's sandbox
// carries "a per-session proxy auth token; embedded in proxy env URLs": the user alone named the worker, so any
// process on this machine that named another worker's id was given its "allow once", and its TLS door. A request
// whose password is not the one its worker was told is no one's: it reaches the list, and nothing a card or a door
// gives — not refused, as refusing could break a tool, but recorded as a caller without its worker's password, once per
// site and port, as a worker's first reach is (`harness/egress-policy.ts`). And a worker holds at most so many tunnels
// open at once (design §4.3, "Egress tunnels: per-session limit; refuse new tunnels past it"): one past them is
// answered 429 and opens nothing. Both are the config's (`scale.egressTokens`, `scale.tunnels`), so either goes back to
// the old way by a word.
import { randomBytes, timingSafeEqual } from 'node:crypto';
import { createServer, type IncomingMessage, type ServerResponse } from 'node:http';
import { connect, createServer as listener, type Server, type Socket } from 'node:net';
import { log } from '../core/log.js';
import { attempt, toError } from '../core/result.js';
import { passEnded, passGiven } from '../core/secrets.js';
import { doorAgain, doorRefused, listenDoor } from './env.js';
import { egressOutside, loginsOf } from './forward.js';
import { javaProxy } from './java-trust.js';
import { doorFor } from './login-mask.js';
import type { Entry } from './login-mask-tls.js';
import { sendOn, tunnelOnward, type Address, type Onward } from './onward.js';

/** Who asks to reach which host. */
export type EgressAsk = { readonly host: string; /** '' for no one: a caller without its worker's password, told for the record alone. */ readonly workerId: string; /** Plain HTTP always names its port, and a CONNECT any but 443. */ readonly port?: number; /** A CONNECT to a port but 443: whatever protocol the program speaks there, so no yes to a site's web pages covers it. */ readonly tunnel?: true };
/** Whether that worker may reach that host — the policy's to answer, and it may ask you first. Null lets nothing through
 *  either: nobody answered the card, which the caller is told apart from a no. */
export type EgressPolicy = (ask: EgressAsk, /** Aborted when the caller hangs up first, for a proxy that follows its callers (`Follows`). */ left?: AbortSignal) => Promise<boolean | null>;
/** What takes a worker's connection to a host, where a door answers as it; else null, and it is tunnelled. */
export type DoorOf = (host: string, workerId: string) => Entry | null;
/** How the proxy holds each worker to its own: a password per worker in its address (`tokens`), and the tunnels it may
 *  hold open at once (`tunnels`; 0, no limit). */
export type EgressRules = { readonly tokens: boolean; readonly tunnels: number; /** Each worker held to its own port of the proxy and its own doors (`scale.pinLocal`). */ readonly pin?: boolean;
  /** **No password, no passage** (the review of #572): a caller the proxy does not know reaches nothing, not even the
   *  list, and is asked for its password (407) — the chat's sandbox's proxy (`tools/sandbox.ts`) lets its own lines
   *  through alone. */ readonly strict?: boolean };
/** What the proxy decides by: the policy, the door that answers as a host, and who a request comes from. */
type Ways = { readonly policy: EgressPolicy; readonly doorOf: DoorOf; readonly who: (req: IncomingMessage) => Who; readonly strict: boolean; readonly refused: Refused; readonly follows: boolean; readonly open: OpenWay | undefined };
/** Told each host the proxy turned a caller away from: how a check's own door knows what its run tried to reach
 *  (`check-door.ts`). Apart from the rules, which cross to the egress thread as values. */
type Refused = (host: string) => void;
/** A check's own door: told of each host refused, and its policy of each caller that hangs up while it is asked. */
type Follows = { readonly refused?: Refused };
/** An open session's own proxy: it carries every port, and on through the user's proxy where `way` names one. */
type OpenWay = { readonly way: Onward };
/** The rules, and what stays in the proxy's own process. */
export type ProxyRules = EgressRules & Follows & { readonly open?: OpenWay };
/** Who a request comes from: a worker the proxy knows by its password, or no one (`known` false), who reaches the list
 *  alone. Where passwords are off, every named worker is known, as before. */
type Who = { readonly workerId: string; readonly known: boolean };

export type Egress = {
  /** The same policy, reached by a resident room's proxy. */
  readonly allows?: EgressPolicy;
  /** A worker is about to start, `open` where it has no sandbox: its sites are then not asked about. */
  readonly starts?: (workerId: string, run: { readonly open?: true | undefined }) => void;
  readonly close?: () => void;
  /** The proxy's port, 0 until it listens (a process told 0 reaches nothing: the jail fails closed). */
  readonly port: () => number;
  /** The port once it listens. */
  readonly listening?: () => Promise<number>;
  /** The port a freed door gives it after a refusal (`env.ts doorAgain`), or 0 once closed. */
  readonly bound?: () => Promise<number>;
  /** A worker's password, made elsewhere — by the daemon, for a proxy on the egress thread (`egress-link.ts`). */
  readonly admit?: (workerId: string, password: string) => void;
  /** A port of the proxy's own for one worker (`owner`), or for none yet (null, a spare): a request on it is that
   *  worker's or no one's — whoever it names. `again`, the port it had before. */
  readonly own?: (owner: string | null, again?: number) => Promise<number>;
  /** A spare port given to a worker. */
  readonly bind?: (port: number, owner: string) => void;
  /** A worker gone: its own port closed, its password forgotten. */
  readonly release?: (owner: string) => void;
  /** The port a worker is told: its own where it has one, else the proxy's. */
  readonly portFor?: (workerId: string) => number;
  /** The ports of Briefy's doors (`env.ts DOORS`) a worker's jail leaves open to it, or on Linux, whose jail has a
   *  loopback of its own, has carried into it — null where the jail is not held to them (`scale.pinLocal` off). */
  readonly doors?: (workerId: string) => readonly number[] | null;
  /** Whether jails are held to Briefy's doors at all. */
  readonly pins?: () => boolean;
  /** What a jailed process of this worker is told: the proxy, with the worker as its user, for every client that
   *  reads one — curl, git, npm, bun, the vendors' CLIs, and node when it is told to. */
  readonly env: (workerId: string) => Readonly<Record<string, string>>;
};

/** Every subdomain of each goes through too. Dated 2026-09-27: what a turn of either vendor's CLI, an install and a
 *  fetch reach. */
const LISTED: readonly string[] = [
  'anthropic.com', 'claude.ai', 'claude.com',
  'openai.com', 'chatgpt.com',
  'npmjs.org', 'npmjs.com', 'yarnpkg.com', 'pypi.org', 'pythonhosted.org', 'crates.io', 'golang.org', 'rubygems.org',
  'github.com', 'githubusercontent.com', 'gitlab.com', 'bitbucket.org',
  // The model APIs and logins of the CLIs a room opens (rooms P3, dated 2026-09-30): each would be a card for its own
  // model, every turn, where the list left it out.
  'githubcopilot.com', 'oaiusercontent.com', 'cursor.sh', 'cursor.com', 'generativelanguage.googleapis.com', 'cloudcode-pa.googleapis.com', 'oauth2.googleapis.com', 'ampcode.com', 'opencode.ai', 'models.dev',
  // The model API each later room's login was traced to on fakes (dated 2026-10-03, `scripts/cli-trace.mts`), by the
  // exact host where its vendor's domain serves more than the API.
  'api.kilo.ai', 'factory.ai', 'dashscope.aliyuncs.com', 'dashscope-intl.aliyuncs.com', 'dashscope-us.aliyuncs.com', 'api.moonshot.ai', 'api.moonshot.cn', 'api.x.ai',
  // The video pack's film tool (hyperframes) fetches Google's fonts while it renders, whatever the page names, so every
  // video stopped on a card for them; the owner, 2026-11-29: allow them, no card. By their exact hosts: fonts only.
  'fonts.googleapis.com', 'fonts.gstatic.com',
  // Where Gradle, Maven, Android, CocoaPods, rustup and native Node and Electron modules download from, by exact host where
  // the domain serves more; CocoaPods' own host sends its downloads on to jsDelivr's. A registry that also takes uploads is
  // here only where the code hosts' door meets it.
  'services.gradle.org', 'downloads.gradle.org', 'plugins.gradle.org', 'plugins-artifacts.gradle.org', 'repo.maven.apache.org', 'repo1.maven.org', 'dl.google.com', 'maven.google.com', 'jitpack.io',
  'cdn.cocoapods.org', 'cdn.jsdelivr.net', 'static.rust-lang.org', 'nodejs.org', 'electronjs.org',
];

const HTTPS = 443;
const HTTP = 80;
/** The list covers CONNECT to 443 (no port) and plain HTTP to 80; other ports need their own permission. */
export const onList = (host: string, port?: number, tunnel?: true): boolean => tunnel !== true && (port === undefined || port === HTTP) && LISTED.some((d) => host === d || host.endsWith(`.${d}`));

const FORBIDDEN = 403;
const REFUSED = 'HTTP/1.1 403 Forbidden\r\nContent-Length: 0\r\n\r\n';
/** The reason of a refusal nobody chose, which a client prints beside the code. */
const UNANSWERED = 'Nobody answered the prompt for this site';
const NOT_ANSWERED = `HTTP/1.1 403 ${UNANSWERED}\r\nContent-Length: 0\r\n\r\n`;
const refusalOf = (may: false | null): string => (may === null ? NOT_ANSWERED : REFUSED);
const UNREADABLE = 'Request refused: no readable host and port.\n';
const BAD_TARGET = `HTTP/1.1 403 Forbidden\r\nContent-Type: text/plain\r\nContent-Length: ${String(Buffer.byteLength(UNREADABLE))}\r\n\r\n${UNREADABLE}`;
const OPENED = 'HTTP/1.1 200 Connection Established\r\n\r\n';
const TOO_MANY = 'HTTP/1.1 429 Too Many Requests\r\nContent-Length: 0\r\n\r\n';
/** **A caller the proxy does not know is asked for its password** (RFC 9110, 407): a client that sends its proxy login
 *  only once challenged — git, whose default `http.proxyAuthMethod` is `anyauth`, and Java — sends it then. */
const PROXY_AUTH = 407, NO_LOGIN = 'Proxy Authentication Required (this program sent no password this proxy of Briefy knows)';
const CHALLENGE = 'Basic realm="briefy"';
const ASK_LOGIN = `HTTP/1.1 ${String(PROXY_AUTH)} ${NO_LOGIN}\r\nProxy-Authenticate: ${CHALLENGE}\r\nConnection: close\r\nContent-Length: 0\r\n\r\n`;
/** Whether the proxy asks this caller for its password rather than deciding: it gave none it knows, and the proxy is
 *  strict or the site is off the list, which is asked for in a worker's name alone. */
const asksLogin = (ways: Ways, who: Who, to: Omit<EgressAsk, 'workerId'>): boolean => !who.known && (ways.strict || !onList(to.host, to.port, to.tunnel));
const LOOPBACK = '127.0.0.1';
/** A worker's password: 144 random bits, in the characters a URL's userinfo takes as they are. */
const PASSWORD_BYTES = 18;
/** The tunnels a worker may hold open at once, unless the config says: what a package manager's busiest install opens
 *  (npm keeps 15 sockets a host, pnpm 16 requests at once) many times over. */
export const TUNNELS_PER_WORKER = 128;
export const EGRESS_RULES: EgressRules = { tokens: true, tunnels: TUNNELS_PER_WORKER };

/** The user and password of a proxy login, as its client sent it. */
const credentialsOf = (login: string): { readonly user: string; readonly password: string } => {
  const [scheme, token] = login.split(' ');
  if (scheme?.toLowerCase() !== 'basic' || token === undefined) return { user: '', password: '' };
  const said = Buffer.from(token, 'base64').toString('utf8');
  const at = said.indexOf(':');
  return at < 0 ? { user: said, password: '' } : { user: said.slice(0, at), password: said.slice(at + 1) };
};

/** Whether `said` is `kept`, compared in constant time (the holder's claim token too, `keeper-host.ts`). */
export const sameSecret = (said: string, kept: string): boolean => {
  const a = Buffer.from(said);
  const b = Buffer.from(kept);
  return a.length === b.length && timingSafeEqual(a, b);
};

const NO_ONE: Who = { workerId: '', known: false };

/** Who a request comes from, by the passwords the proxy gave out (`tokens`), or by the user alone where it gives none —
 *  and on a worker's own port (`owners`, by the connection it came on), that worker or no one. */
const whoIn =
  (rules: EgressRules, { passwords, owners, logins }: { readonly passwords: ReadonlyMap<string, string>; readonly owners: WeakMap<object, string | null>; readonly logins: ReturnType<typeof loginsOf> }) =>
  (req: IncomingMessage): Who => {
    const { user, password } = credentialsOf(logins.of(req));
    const owner = owners.get(req.socket);
    if (owner !== undefined && owner !== user) return NO_ONE;
    if (!rules.tokens) return { workerId: user, known: user !== '' };
    const kept = passwords.get(user);
    return kept !== undefined && sameSecret(password, kept) ? { workerId: user, known: true } : NO_ONE;
  };

/** The policy for one request: the whole policy for a worker the proxy knows; for no one, the list — told to the policy
 *  too, as no one (''), to be recorded as a worker's first reach is, and never waited on: it decides nothing for no one. */
const allowed = (ways: Ways, host: string, who: Who, { port, tunnel: raw, left }: { readonly port?: number; readonly tunnel?: true; readonly left?: AbortSignal | undefined }): Promise<boolean | null> => {
  const ask = { host, workerId: who.known ? who.workerId : '', ...(port === undefined ? {} : { port }), ...(raw === undefined ? {} : { tunnel: raw }) };
  if (who.known) return ways.policy(ask, left);
  const listed = onList(host, port, raw);
  if (listed) void ways.policy(ask).catch(() => false);
  return Promise.resolve(listed);
};

/** The door for one request. No one is told to it as no one (''): a room's door answers for that room alone, and the code
 *  hosts' door reads every caller, so a request that leaves its password out still cannot push. */
const doorOfWho = (ways: Ways, host: string, who: Who): Entry | null => ways.doorOf(host, who.known ? who.workerId : '');

/** An absolute HTTP URL or a CONNECT authority, validated before a host can reach the permission policy. */
const target = (raw: string, protocol: 'http:' | 'https:'): URL | null => {
  const tunnel = protocol === 'https:';
  if (/[\s\\#]/u.test(raw) || (tunnel ? /[/?@]/u.test(raw) : !/^http:\/\/[^/?@]+(?:[/?]|$)/iu.test(raw))) return null;
  const address = tunnel ? `https://${raw}` : raw;
  const url = URL.canParse(address) ? new URL(address) : null;
  return url?.protocol === protocol && url.hostname !== '' && url.port !== '0' ? url : null;
};

/** The host as the list, the doors and the card name it: brackets off, and the root's trailing dot, the same host. */
const hostOf = (url: URL): string => url.hostname.replace(/^\[|\]$/gu, '').replace(/\.$/u, '');

/** Aborted once this caller hangs up. Its socket is neither read nor paused meanwhile: whoever takes it next must find it
 *  as it came, or a TLS door waits for a hello that never reaches it. */
const leftBy = (caller: Socket | ServerResponse): AbortSignal => {
  const gone = new AbortController(), leave = (): void => { gone.abort(); };
  caller.once('end', leave).once('close', leave);
  return gone.signal;
};

/** A tunnel's port as the list and the policy are told it: none for 443. */
const tunnelled = (port: number): Pick<EgressAsk, 'port' | 'tunnel'> => (port === HTTPS ? {} : { port, tunnel: true });

/** Whether a caller may open a tunnel. A door answers on 443 alone, so its host is reached on no other port, but for an
 *  open session, whose own proxy carries every port. */
const mayTunnel = async (ways: Ways, to: Address, who: Who, client: Socket): Promise<boolean | null> => {
  if (to.port !== HTTPS && ways.open === undefined && ways.doorOf(to.host, who.workerId) !== null) return false;
  return allowed(ways, to.host, who, { ...tunnelled(to.port), left: ways.follows ? leftBy(client) : undefined });
};

/** An https tunnel, opened only where the policy lets the host through. */
const tunnel = async (ways: Ways, req: IncomingMessage, client: Socket, head: Buffer): Promise<void> => {
  client.on('error', () => client.destroy());
  const url = target(req.url ?? '', 'https:');
  if (url === null) {
    client.end(BAD_TARGET);
    return;
  }
  const host = hostOf(url);
  const port = Number(url.port || HTTPS), who = ways.who(req);
  if (asksLogin(ways, who, { host, ...tunnelled(port) })) {
    client.end(ASK_LOGIN);
    return;
  }
  const may = await mayTunnel(ways, { host, port }, who, client);
  if (may !== true) {
    ways.refused(host);
    client.end(refusalOf(may));
    return;
  }
  const door = port === HTTPS ? doorOfWho(ways, host, who) : null;
  if (door !== null) {
    client.write(OPENED);
    if (head.length > 0) client.unshift(head);
    door(client);
    return;
  }
  if (ways.open !== undefined) {
    await tunnelOnward(ways.open.way, { host, port }, client, head);
    return;
  }
  const upstream = connect(port, host, () => {
    client.write(OPENED);
    upstream.write(head);
    upstream.pipe(client);
    client.pipe(upstream);
  });
  upstream.on('error', () => client.destroy());
  client.on('close', () => upstream.destroy());
};

/** A plain http request — its absolute URL — carried only where the policy lets the host through, and no door
 *  answers as it. */
const carry = async (ways: Ways, req: IncomingMessage, res: ServerResponse): Promise<void> => {
  const url = target(req.url ?? '', 'http:');
  if (url === null) {
    res.writeHead(FORBIDDEN, { 'content-type': 'text/plain' }).end(UNREADABLE);
    return;
  }
  const host = hostOf(url);
  const port = Number(url.port || HTTP);
  const who = ways.who(req);
  if (asksLogin(ways, who, { host, port })) {
    res.writeHead(PROXY_AUTH, NO_LOGIN, { 'proxy-authenticate': CHALLENGE }).end();
    return;
  }
  // A host any door answers as is reached over https alone, whoever asks.
  const may = ways.doorOf(host, who.workerId) === null && (await allowed(ways, host, who, { port, left: ways.follows ? leftBy(res) : undefined }));
  if (may !== true) {
    ways.refused(host);
    if (may === null) res.writeHead(FORBIDDEN, UNANSWERED, { 'content-type': 'text/plain' }).end(`${UNANSWERED}.\n`);
    else res.writeHead(FORBIDDEN).end();
    return;
  }
  // The proxy's own user goes no further than the proxy.
  await sendOn(ways.open?.way, url, req, res);
};

/** A call that failed where nobody waits on it: said, and its caller cut off with nothing let through. Unheard, it would
 *  end the daemon (`core/crash.ts`). */
const cutOff = (caller: { readonly destroy: () => unknown }) => (e: unknown): void => {
  attempt(() => { log(`egress: a call to the proxy failed and was cut off: ${toError(e).message}`); });
  caller.destroy();
};

/** The tunnels open now, by the worker that holds them (no one's under ''): one past `limit` is refused. */
const tunnelCount = (limit: number) => {
  const open = new Map<string, number>();
  return {
    take: (key: string): boolean => {
      const n = open.get(key) ?? 0;
      if (limit > 0 && n >= limit) return false;
      open.set(key, n + 1);
      return true;
    },
    give: (key: string): void => {
      const n = (open.get(key) ?? 1) - 1;
      if (n > 0) open.set(key, n);
      else open.delete(key);
    },
  };
};

/** A new worker's password: a URL's userinfo takes it as it is. */
export const newPassword = (): string => randomBytes(PASSWORD_BYTES).toString('base64url');

/** What a jailed process of a worker is told: the proxy at `port`, with the worker as its user and `password` as its
 *  password, for every client that reads one — curl, git, npm, bun, the vendors' CLIs, and node when it is told to. */
export const proxyEnv = (workerId: string, password: string, port: number): Readonly<Record<string, string>> => {
  const via = `http://${workerId}:${password}@${LOOPBACK}:${String(port)}`;
  return { HTTPS_PROXY: via, https_proxy: via, HTTP_PROXY: via, http_proxy: via, NO_PROXY: 'localhost,127.0.0.1,::1', no_proxy: 'localhost,127.0.0.1,::1', NODE_USE_ENV_PROXY: '1', ELECTRON_GET_USE_PROXY: '1',
    JAVA_TOOL_OPTIONS: javaProxy({ host: LOOPBACK, port, user: workerId, password }) };
};

/** The password a worker is told where passwords are off: the one every worker was told before them. */
export const NO_PASSWORD = 'x';

/** `at`, the port to listen on where it is free: the same port again for a proxy made again (`egress-link.ts`). */
export const createEgress = (policy: EgressPolicy, doorOf: DoorOf = doorFor, rules: ProxyRules = EGRESS_RULES, at = 0): Egress => {
  const passwords = new Map<string, string>();
  const owners = new WeakMap<object, string | null>(), logins = loginsOf();
  const ways: Ways = { policy, doorOf, who: whoIn(rules, { passwords, owners, logins }), strict: rules.strict === true, refused: rules.refused ?? (() => undefined), follows: rules.refused !== undefined, open: rules.open };
  const tunnels = new Set<Socket>();
  const held = tunnelCount(rules.tunnels);
  const server = createServer((req, res) => {
    void carry(ways, req, res).catch(cutOff(res));
  });
  server.on('connect', (req: IncomingMessage, client: Socket, head: Buffer) => {
    const key = ways.who(req).workerId;
    if (!held.take(key)) {
      client.on('error', () => client.destroy());
      client.end(TOO_MANY);
      return;
    }
    tunnels.add(client);
    client.once('close', () => {
      tunnels.delete(client);
      held.give(key);
    });
    void tunnel(ways, req, client, head).catch(cutOff(client));
  });
  let port = 0;
  let closeBridge: (() => void) | null = null;
  let closed = false;
  // A close stops a door still waiting on a full block: no walk goes on for a proxy that is gone.
  const stopped = new AbortController();
  const own = ownPorts(server, owners, stopped.signal);
  // Refused, it is said and shut on port 0, and walked again: a freed door is its port then (`env.ts doorAgain`).
  const door = doorAgain(server, LOOPBACK, at, stopped.signal);
  const bound = door.bound.catch(() => 0).then((given) => {
    port = given;
    if (closed) { server.close(); return port; }
    if (port > 0 && process.platform === 'linux') closeBridge = egressOutside(port, logins);
    return port;
  });
  const listening = door.first.then(() => bound, doorRefused(stopped.signal));
  // The daemon's own: it goes when the daemon does, and never holds a test or an eval open.
  server.unref();
  return {
    allows: policy,
    close: () => { closed = true; stopped.abort(); closeBridge?.(); own.closeAll(); for (const password of passwords.values()) passEnded(password); for (const socket of tunnels) socket.destroy(); server.closeAllConnections(); server.close(); },
    port: () => port,
    listening: () => listening,
    bound: () => bound,
    admit: (workerId, password) => { passwords.set(workerId, password); },
    own: own.open,
    bind: own.bind,
    release: (owner) => {
      own.release(owner);
      passEnded(passwords.get(owner));
      passwords.delete(owner);
    },
    portFor: (workerId) => own.portOf(workerId) ?? port,
    env: (workerId) => {
      const password = rules.tokens ? (passwords.get(workerId) ?? newPassword()) : NO_PASSWORD;
      if (rules.tokens) { passwords.set(workerId, password); passGiven(password); }
      return proxyEnv(workerId, password, own.portOf(workerId) ?? port);
    },
  };
};

/** The proxy's ports of each worker's own: every connection on one is handed to the proxy as its owner's, or as no
 *  one's while it is a spare. */
const ownPorts = (server: ReturnType<typeof createServer>, owners: WeakMap<object, string | null>, stop: AbortSignal) => {
  const ports = new Map<number, { readonly listener: Server; owner: string | null }>();
  return {
    open: async (owner: string | null, again = 0): Promise<number> => {
      const kept: { readonly listener: Server; owner: string | null } = {
        listener: listener((socket) => {
          owners.set(socket, kept.owner);
          server.emit('connection', socket);
        }),
        owner,
      };
      kept.listener.unref();
      const port = await listenDoor(kept.listener, LOOPBACK, again, stop).catch(doorRefused(stop));
      if (port > 0) ports.set(port, kept);
      return port;
    },
    bind: (port: number, owner: string): void => {
      const kept = ports.get(port);
      if (kept !== undefined) kept.owner = owner;
    },
    portOf: (owner: string): number | undefined => [...ports].find(([, kept]) => kept.owner === owner)?.[0],
    release: (owner: string): void => {
      for (const [port, kept] of ports)
        if (kept.owner === owner) {
          kept.listener.close();
          ports.delete(port);
        }
    },
    closeAll: (): void => {
      for (const kept of ports.values()) kept.listener.close();
      ports.clear();
    },
  };
};
