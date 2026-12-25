// A room's login, masked (rooms P3, task row 6; the reference's D7; keyless rooms, task row 26): the CLI in a room holds
// a placeholder, never your token. It is pointed at a loopback forwarder of the daemon's (`ANTHROPIC_BASE_URL`, and each
// other CLI's own base-URL switch), which swaps the placeholder for the real token and carries the call to the vendor's
// API over TLS. The token lives in the daemon alone — read at the call, so your CLI's renewals reach the room at once —
// and nothing in the jail, not the agent's shell nor a file it can read, ever holds it. Proven live on 2026-09-30: a
// turn answered through the forwarder, the CLI holding only the placeholder. A call that carries no placeholder of a
// room's is refused: the forwarder serves masked rooms and no one else on this machine.
//
// One forwarder per vendor (`Profile`): its API, the headers its CLI carries a login in (Gemini's key rides in
// `x-goog-api-key`), a placeholder shaped like its token where the CLI looks at the shape, and the paths the login may
// reach — never one that would mint a key or a token for the room to keep. One port takes both HTTP/1.1 and HTTP/2
// with prior knowledge (`login-mask-h2.ts`), told apart by the connection's first bytes. A CLI that will reach its
// vendor only over https through a proxy (Copilot) is met at a TLS door instead (`login-mask-tls.ts`): the jail's proxy
// hands the door a room's connection to one of the vendor's hosts, and each call inside is vetted the same way — a
// WebSocket's handshake too, where the host names paths for one (Codex's, `login-mask-ws.ts`).
//
// Each placeholder is a lease (`/room keys`): who holds it, where the login behind it comes from, and what its calls
// did — names, paths and counts, never a value. `/room revoke` cuts one: its next call is refused.
import { randomBytes } from 'node:crypto';
import { createServer, request as httpRequest, type IncomingHttpHeaders, type IncomingMessage, type ServerResponse } from 'node:http';
import { request as httpsRequest } from 'node:https';
import { createServer as tcpServer } from 'node:net';
import { PTY } from '../core/budgets.js';
import { log } from '../core/log.js';
import { doorAgain } from './env.js';
import { answerInto, egressOutside } from './forward.js';
import { closedOn, h2Lane, refusalBody, refusesLogin, turnedAway, vetted, type Found, type Lookup, type Said, type Witness } from './login-mask-h2.js';
import { tlsDoor, type Door, type Entry } from './login-mask-tls.js';
import { wsLane } from './login-mask-ws.js';
import { dial, dialSecure, onSecure, onSocket, onwardFor } from './onward.js';
import { quotaReaderOf } from './quota-readers.js';
import { roomAuthority, type Authority } from './room-authority.js';

/** What a room is told: where to send its calls, the placeholder it holds for its login, and — behind a TLS door — its
 *  own authority's certificate, to trust (never its key). `heard`, where the forwarder reads its vendor's answers for a
 *  quota refusal: the room listens there, and stops when it closes. */
export type Masked = { readonly url: string; readonly placeholder: string; readonly ca?: string; readonly forget: () => void; readonly heard?: Heard };

/** A room listening for the quota refusal its vendor answers its calls with: told the vendor's words; undone by what it
 *  returns. */
type Heard = (refused: (words: string) => void) => () => void;

/** A vendor's answer, read as it passes for its CLI's quota refusal (task row 53): each chunk handed in, then its end,
 *  which says the vendor's words — or null. The answer itself goes on to the room untouched. */
export type Hearing = { readonly chunk: (bytes: Buffer) => void; readonly end: () => string | null };

/** What reads a vendor's answers for its CLI's quota refusal, where that CLI says it nowhere a room can see: a hearing
 *  for an answer worth reading, else null (Cursor's, `cursor-refusal.ts`). */
export type QuotaReader = (answer: Pick<IncomingMessage, 'statusCode' | 'headers'>) => Hearing | null;

/** The quota readers a profile names (`quota-readers.ts`): Cursor's refusals, and the ChatGPT plan's usage. */
export type QuotaKind = 'cursor' | 'openai';

/** What a reader heard of a plan's usage: spent, or answered again after that. */
export type Usage = (status: 'rejected' | 'allowed') => void;

/** Where the calls go: the vendor's API, or a stand-in for a test. */
export type Upstream = { readonly host: string; readonly port: number; readonly secure: boolean };

/** The paths a login may reach, as prefixes of the path it goes on with: on `allow` where there is one, never on `deny`
 *  — and the paths it may only read (`reads`: each whole, by GET alone). */
export type Paths = { readonly allow?: readonly string[]; readonly deny?: readonly string[]; readonly reads?: readonly string[]; /** Whole paths, any method: no deeper path under one. */ readonly calls?: readonly string[] };

/** What one forwarder serves: the vendor's API, the headers its CLI carries a login in, a placeholder's look, the
 *  paths the login may reach, for a CLI met at a TLS door the door's hosts, and what reads its answers for a quota
 *  refusal. */
export type Profile = { readonly upstream: Upstream; readonly carriers?: readonly string[]; /** Headers a call is refused for carrying: a login of another kind than the one this forwarder masks (task row 126 — Claude Code on your key never sends a Claude.ai sign-in, and none passes here). */ readonly refuses?: readonly string[]; readonly placeholder?: () => string; readonly paths?: Paths; readonly witness?: Witness; readonly door?: Door; /** The reader its vendor's answers are heard with for a quota refusal, by name, and what is told of a plan's usage it hears. */ readonly quota?: QuotaKind; readonly usage?: Usage; /** What a room is told where the login it stands for could not be had: how to give it one (task row 113), as things stand now (row 125). */ readonly unsigned?: string | (() => string) };

/** Who a placeholder is for — the worker or room it was made for — and where the login behind it comes from. */
export type Holder = { readonly who: string; readonly source: string };

/** A placeholder's use so far: its calls, the last one's time, each path's count, how many were refused for their path
 *  — the last few of those named — and how many found no real login to carry them. */
export type Lease = Holder & { readonly host: string; readonly calls: number; readonly last: number; readonly paths: readonly (readonly [string, number])[]; readonly blocked: number; readonly refused: readonly string[]; readonly unsigned: number };

/** Anthropic's API, for a key you made (Aider, Pi, Crush, Goose). Never a Claude.ai login: Claude Code reads its own, and
 *  no door of Briefy's carries one (task row 106 — Anthropic: "developers may not … intermediate Claude.ai credentials"). */
const API: Upstream = { host: 'api.anthropic.com', port: 443, secure: true };
/** Anthropic's model calls alone, matched whole: no batch or other API beneath them. */
const MESSAGES: Paths = { allow: [], calls: ['/v1/messages', '/v1/messages/count_tokens'] };
const PREFIX = 'briefy-masked-';
const PLACEHOLDER_BYTES = 18;
const LOOPBACK = '127.0.0.1';
const HTTPS_PORT = 443;
const FORBIDDEN = 403;
const BAD_GATEWAY = 502;
/** A call whose placeholder holds, with no login behind it now: no key given, none Briefy holds, one its vendor would not
 *  trade. */
const UNSIGNED = 'the real login could not be had';
/** What a room is told then, where its forwarder names no way of its own (`Profile.unsigned`). */
const NO_LOGIN = 'Briefy holds no login for this agent now — give it one in Briefy (/drive login, /key), then send again';
/** The headers a login rides in, where a profile names none. */
const CARRIERS: readonly string[] = ['authorization', 'x-api-key'];
/** HTTP/2's connection preface opens with these bytes; no HTTP/1.1 request does. */
const H2_PREFACE = 'PRI ';
/** The distinct paths a lease counts, and the refused calls it keeps: enough to read, bounded whatever a room sends. */
const PATHS_KEPT = 40;
const BLOCKED_KEPT = 5;

/** The real token behind a placeholder, read at each call. Handed the token its vendor just turned away, a reader that
 *  keeps a token reads it again rather than handing that one back. */
export type RealToken = (turnedAway?: string) => Promise<string | null>;

/** A placeholder as the forwarder holds it: the real token read at each call, who it is for, its use so far, and the
 *  room listening for its vendor's quota refusal. */
type Held = { readonly real: RealToken; readonly holder: Holder; calls: number; last: number; blocked: number; unsigned: number; readonly paths: Map<string, number>; readonly refused: string[]; readonly open: Set<() => void>; readonly heard: Set<(words: string) => void> };

/** The placeholder among `held` that a carrier header carries, if one does. */
const carried = (headers: IncomingHttpHeaders, carriers: readonly string[], held: Iterable<string>): string | undefined => {
  const values = carriers.map((name) => headers[name]).filter((v) => typeof v === 'string');
  return [...held].find((p) => values.some((v) => v.includes(p)));
};

/** Whether a login may make this call: a read of a path it may read, or a path on its allow list where it has one and
 *  on no deny list of its. */
const admits = (paths: Paths | undefined, said: Said): boolean => reads(paths, said) || (paths?.calls?.includes(said.path) ?? false) || listed(paths, said.path);

/** A read of a path the login may only read. */
const reads = (paths: Paths | undefined, { method, path }: Said): boolean => method === 'GET' && (paths?.reads?.includes(path) ?? false);

/** A path on the login's allow list where it has one, and on no deny list of its. */
const listed = (paths: Paths | undefined, path: string): boolean => (paths?.allow?.some((p) => path.startsWith(p)) ?? true) && !(paths?.deny?.some((p) => path.startsWith(p)) ?? false);

/** A call let through, counted on its lease: one more call, its time, and its path. */
const passedOn = (held: Held, key: string): void => {
  held.calls += 1;
  held.last = Date.now();
  if (held.paths.has(key) || held.paths.size < PATHS_KEPT) held.paths.set(key, (held.paths.get(key) ?? 0) + 1);
};

/** A call refused for its path, counted on its lease and kept among the last few refused. */
const refusedOn = (held: Held, key: string): void => {
  held.calls += 1;
  held.last = Date.now();
  held.blocked += 1;
  held.refused.push(key);
  if (held.refused.length > BLOCKED_KEPT) held.refused.shift();
};

/** A call's placeholder found, its path checked, its use counted — and the real token it stands for now, or why the
 *  call is refused: it carries none, or one revoked, its path is not one this login is for, or the real login could not
 *  be had (a key its vendor would not trade, say). */
const vetIn =
  (o: { readonly tokens: ReadonlyMap<string, Held>; readonly revoked: ReadonlySet<string>; readonly carriers: readonly string[]; readonly paths?: Paths | undefined; readonly refuses?: readonly string[] | undefined; readonly used: (placeholder: string, held: Held) => void }) =>
  async (said: Said, headers: IncomingHttpHeaders, paths: Paths | undefined = o.paths): Promise<Lookup> => {
    if (o.refuses?.some((name) => headers[name] !== undefined) === true) return { refused: 'a login this forwarder is not for' };
    const placeholder = carried(headers, o.carriers, o.tokens.keys());
    const held = placeholder === undefined ? undefined : o.tokens.get(placeholder);
    if (placeholder === undefined || held === undefined) return { refused: carried(headers, o.carriers, o.revoked) === undefined ? 'no placeholder of an agent’s' : 'its login was revoked (/drive revoke)' };
    const key = `${said.method} ${said.path}`;
    if (!admits(paths, said)) {
      refusedOn(held, key);
      o.used(placeholder, held);
      return { refused: 'not a call this login is for' };
    }
    passedOn(held, key);
    o.used(placeholder, held);
    const token = await held.real();
    if (token !== null)
      return {
        who: held.holder.who,
        placeholder,
        token,
        again: () => {
          void held.real(token).catch(() => null);
        },
        outOfQuota: (words) => {
          for (const listener of held.heard) listener(words);
        },
      };
    held.unsigned += 1;
    o.used(placeholder, held);
    return { refused: UNSIGNED };
  };

/** Where a room's key comes from, as `/drive keys` says it: the one you gave its agents (task row 106: never a sign-in of
 *  yours, which each CLI reads itself). */
export const sourceOf = (given: string | null): string => (given === null ? 'no key given' : 'the key you gave it here');

/** A lease as `/room keys` shows it. */
const leaseOf = (host: string, held: Held): Lease => ({ ...held.holder, host, calls: held.calls, last: held.last, paths: [...held.paths], blocked: held.blocked, refused: [...held.refused], unsigned: held.unsigned });

/** The daemon's log, told of a call the forwarder refused or its vendor turned away. */
export const toLog =
  (host: string): Witness =>
  (call) => {
    log(`masked login (${host}): ${call.method} ${call.path} — ${call.outcome}`);
  };

/** The vendor's answer, read as it passes where the profile reads its CLI's quota refusal, and told to the room whose
 *  login carried the call at its end — the answer goes on untouched. On this lane and the TLS door's alone: the HTTP/2
 *  lane carries no turn of Cursor's, whose agent its room tells HTTP/1.1 (`cursor-room.ts`). */
const hear = (quota: QuotaReader | undefined, answer: IncomingMessage, found: Found): void => {
  const hearing = quota?.(answer) ?? null;
  if (hearing === null) return;
  answer.on('data', (bytes: Buffer) => {
    hearing.chunk(bytes);
  });
  answer.once('end', () => {
    const words = hearing.end();
    if (words !== null) found.outOfQuota(words);
  });
};

/** The call's headers with the real token where the placeholder was, and the vendor's host. */
const swapped = (req: IncomingMessage, carriers: readonly string[], found: Found, host: string): Record<string, string | string[]> => {
  const headers: Record<string, string | string[]> = {};
  for (const [name, value] of Object.entries(req.headers)) if (value !== undefined) headers[name] = typeof value === 'string' && carriers.includes(name) ? value.replace(found.placeholder, found.token) : value;
  headers['host'] = host;
  return headers;
};

/** A forwarder as the rooms and the daemon hold it, wherever it runs (`egress-link.ts`). */
export type Forwarder = {
  /** The forwarder listening: awaited where a room's CLI is checked, before any room opens. */
  readonly ready: () => Promise<void>;
  /** A placeholder for one room's login, its real token read at each call from `token` — or null where the forwarder
   *  is not listening. */
  readonly mask: (token: RealToken, holder: Holder) => Masked | null;
  /** Each placeholder in use, and what its calls did. */
  readonly leases: () => readonly Lease[];
  /** The placeholders these holders hold, refused from their next call on: how many there were. */
  readonly revoke: (who: readonly string[]) => number;
};

/** A placeholder and authority made elsewhere — by the daemon, for a forwarder on the egress thread — to hold as given. */
type Given = { readonly placeholder: string; readonly authority: Authority | null };

/** Told of each placeholder's use as it changes: what `/room keys` shows, wherever the forwarder runs. */
export type Used = (placeholder: string, lease: Lease) => void;

/** The forwarder itself, as it runs in a thread: a `Forwarder` that listens at a port it is given where that is free
 *  (the same port again, `egress-link.ts`), holds a placeholder and authority made elsewhere (`given`), and answers as
 *  a vendor's host at a TLS door. */
export type LoginMask = Omit<Forwarder, 'ready' | 'mask'> & {
  readonly ready: (at?: number) => Promise<void>;
  /** Its port: 0 until it listens. */
  readonly port: () => number;
  /** The port a freed door gives it after `ready` was refused (`env.ts doorAgain`); 0 before it is asked to listen. */
  readonly bound: () => Promise<number>;
  readonly mask: (token: RealToken, holder: Holder, given?: Given) => Masked | null;
  /** Where a TLS door answers as `host` for this room — a room its authority was made for — what takes the
   *  connection; else null, and the proxy tunnels it as any other. */
  readonly enter: (host: string, who: string) => Entry | null;
};

/** Every forwarder made in this thread: the doors the jail's proxy here hands a room's connection to. */
const forwarders = new Set<LoginMask>();

/** What takes a room's connection to `host`, where a TLS door answers as it for that room: what the jail's proxy asks
 *  before it opens a tunnel (`egress.ts`). */
export const doorFor = (host: string, who: string): Entry | null => [...forwarders].reduce<Entry | null>((found, f) => found ?? f.enter(host, who), null);

/** Whether a forwarder here sends a login on for this worker or session. */
export const forwardsFor = (who: string): boolean => [...forwarders].some((f) => f.leases().some((lease) => lease.who === who));

/** A CLI met at a TLS door on one host of its vendor's, its login in `carriers` (`authorization` unless named),
 *  reached on `paths` alone — as a trace on fakes drafts one (`cli-trace.ts`). Its plain port carries nothing: no room
 *  is told it. */
export const oneHostDoor = (host: string, paths: Paths, carriers?: readonly string[]): Profile => doorOnly(host, { hosts: [{ host: new RegExp(`^${host.replaceAll('.', '\\.')}$`, 'u'), paths }], permitted: [host] }, carriers);

/** A CLI whose rooms run on an Anthropic API key, met at a TLS door on Anthropic's API: the key rides `x-api-key`, to
 *  the model calls alone (Pi, Crush — each traced on fakes). */
export const anthropicKeyDoor = (): Profile => oneHostDoor('api.anthropic.com', MESSAGES, ['x-api-key']);

/** The same key for a CLI pointed at the plain forwarder by a base-URL switch of its own (Goose): Anthropic's model
 *  calls alone, the key in `x-api-key`. */
export const anthropicKeyForwarder = (): Profile => ({ upstream: API, carriers: ['x-api-key'], paths: MESSAGES });

/** A CLI met at a TLS door alone, its login in `carriers` (`authorization` unless named), its vendor's API at `host`:
 *  its plain port carries nothing — no room is told it. */
export const doorOnly = (host: string, door: Door, carriers: readonly string[] = ['authorization']): Profile => ({ upstream: { host, port: HTTPS_PORT, secure: true }, carriers, paths: { allow: [] }, door });

/** The forwarder itself, listening in this thread — the daemon's rooms reach one through `egress-link.ts createLoginMask`,
 *  which makes it here or on the egress thread. `used`, told of each placeholder's use as it changes. */
export const localLoginMask = (profile: Profile, used?: Used): LoginMask => {
  const { upstream } = profile;
  const carriers = profile.carriers ?? CARRIERS;
  const tokens = new Map<string, Held>();
  const revoked = new Set<string>();
  const witness = profile.witness ?? toLog(upstream.host);
  const quota = profile.quota === undefined ? undefined : quotaReaderOf(profile.quota, profile.usage);
  const vetOne = vetIn({ tokens, revoked, carriers, paths: profile.paths, refuses: profile.refuses, used: (placeholder, held) => { used?.(placeholder, leaseOf(upstream.host, held)); } });
  /** A refusal's reason as the room is told it: how to give it a login, where it has none behind it now. */
  const words = (why: string): string => (why !== UNSIGNED ? why : unsignedWords(profile));
  const vet = async (said: Said, headers: IncomingHttpHeaders, paths: Paths | undefined = profile.paths): Promise<Lookup> => {
    const found = await vetOne(said, headers, paths);
    if ('refused' in found) witness({ ...said, outcome: found.refused });
    return found;
  };
  const carry = async (req: IncomingMessage, res: ServerResponse, to: Upstream = upstream, paths = profile.paths): Promise<void> => {
    const passed = await vetted({ vet: async (said, headers) => vet(said, headers, paths), witness }, { method: req.method ?? 'GET', url: req.url ?? '/', headers: req.headers });
    if ('refused' in passed) {
      const body = refusalBody(words(passed.refused));
      res.writeHead(FORBIDDEN, { 'content-type': 'application/json', 'content-length': Buffer.byteLength(body) }).end(body);
      return;
    }
    const { said, path, found } = passed;
    const send = to.secure ? httpsRequest : httpRequest, way = onwardFor(found.who);
    const agent = way === null ? null : await (to.secure ? dialSecure(way, to, 'http/1.1').then(onSecure) : dial(way, to).then(onSocket));
    const out = send({ host: to.host, port: to.port, method: said.method, path, headers: swapped(req, carriers, found, to.host), ...(agent === null ? {} : { agent }) });
    // The answer as the vendor sent it — its encoding and its stream untouched.
    out.once('response', (answer) => {
      const status = answer.statusCode ?? BAD_GATEWAY;
      if (turnedAway(status)) witness({ ...said, outcome: `${String(status)} from ${to.host}` });
      if (refusesLogin(status)) found.again();
      answerInto(res)(answer);
      hear(quota, answer, found);
    });
    out.once('error', () => res.destroy());
    req.pipe(out);
  };
  /** What ends one call the forwarder itself failed on (`closedOn`). */
  const failedOn = (req: IncomingMessage, close: () => void): ((cause: unknown) => void) => closedOn(witness, { method: req.method ?? 'GET', url: req.url ?? '/' }, close);
  const h1 = createServer((req, res) => {
    carry(req, res).catch(failedOn(req, () => { res.destroy(); }));
  });
  const h2 = h2Lane({ upstream, carriers, vet, witness, words });
  // A WebSocket is vetted once, at its handshake, and a CLI keeps one open across turns (Codex does): a lease cut
  // closes its open ones, so its next turn is refused too.
  const hold = (placeholder: string, close: () => void): (() => void) => {
    const open = tokens.get(placeholder)?.open;
    open?.add(close);
    return () => open?.delete(close);
  };
  const lift = wsLane({ carriers, vet, witness, hold, words });
  const drop = (placeholder: string): void => {
    for (const close of tokens.get(placeholder)?.open ?? []) close();
    tokens.delete(placeholder);
  };
  // Each room's authority, by who holds it: kept while its lease is revoked, so a revoked room's calls are met and
  // refused at the door rather than tunnelled to the vendor.
  const authorities = new Map<string, Authority>();
  const door =
    profile.door === undefined
      ? null
      : tlsDoor(
          profile.door,
          (req, res, to, paths) => {
            carry(req, res, to, paths).catch(failedOn(req, () => { res.destroy(); }));
          },
          (req, socket, head, to) => {
            lift(req, socket, head, to).catch(failedOn(req, () => { socket.destroy(); }));
          },
        );
  // One port for both: a connection that opens with HTTP/2's preface is the lane's, any other the HTTP/1.1 forwarder's.
  const server = tcpServer((socket) => {
    socket.once('data', (first) => {
      socket.pause();
      socket.unshift(first);
      const head = typeof first === 'string' ? first : first.subarray(0, H2_PREFACE.length).toString('latin1');
      (head.startsWith(H2_PREFACE) ? h2 : h1).emit('connection', socket);
      socket.resume();
    });
  });
  // The daemon's own: it goes when the daemon does, and never holds a test open.
  server.unref();
  let port = 0;
  let listening: Promise<void> | null = null;
  let bound: Promise<number> = Promise.resolve(0);
  const made: LoginMask = {
    // A refusal is its caller's to see until a freed door is its port: never kept for good (`env.ts doorAgain`).
    ready: (at) => {
      if (listening !== null) return listening;
      const door = doorAgain(server, LOOPBACK, at);
      bound = door.bound.then((given) => {
        port = given;
        // A jail on Linux has a loopback of its own: the port is carried into it, as the proxy's is.
        if (port > 0 && process.platform === 'linux') egressOutside(port);
        listening = Promise.resolve();
        return given;
      });
      listening = door.first.then(async () => { await bound; });
      return listening;
    },
    port: () => port,
    bound: () => bound,
    mask: (token, holder, given) => {
      // A placeholder made elsewhere is held as soon as it is told, listening or not: the daemon tells an engine made
      // again its placeholders before its forwarders listen again (`egress-link.ts`).
      if (port === 0 && given === undefined) return null;
      const placeholder = given?.placeholder ?? placeholderOf(profile);
      const heard = new Set<(words: string) => void>();
      tokens.set(placeholder, { real: token, holder, calls: 0, last: 0, blocked: 0, unsigned: 0, paths: new Map(), refused: [], open: new Set(), heard });
      const authority = given === undefined ? authorityOf(profile, holder.who) : given.authority;
      if (authority !== null) authorities.set(holder.who, authority);
      const listen: Heard = (refused) => {
        heard.add(refused);
        return () => heard.delete(refused);
      };
      return {
        url: forwarderUrl(port),
        placeholder,
        ...(authority === null ? {} : { ca: authority.pem }),
        ...(quota === undefined ? {} : { heard: listen }),
        forget: () => {
          drop(placeholder);
          revoked.delete(placeholder);
          if (authorities.get(holder.who) === authority) authorities.delete(holder.who);
        },
      };
    },
    leases: () => [...tokens.values()].map((held) => leaseOf(upstream.host, held)),
    revoke: (who) => {
      const cut = [...tokens].filter(([, held]) => who.includes(held.holder.who)).map(([placeholder]) => placeholder);
      for (const placeholder of cut) {
        drop(placeholder);
        revoked.add(placeholder);
      }
      return cut.length;
    },
    enter: (host, who) => {
      const authority = authorities.get(who);
      return door === null || authority === undefined ? null : door(host, authority);
    },
  };
  forwarders.add(made);
  return made;
};

/** What a room is told where the login its forwarder stands for could not be had, as things stand now. */
export const unsignedWords = (profile: Pick<Profile, 'unsigned'>): string => (typeof profile.unsigned === 'function' ? profile.unsigned() : (profile.unsigned ?? NO_LOGIN));

/** A new placeholder, shaped as `profile` says where its CLI looks at the shape. */
export const placeholderOf = (profile: Pick<Profile, 'placeholder'>): string => profile.placeholder?.() ?? `${PREFIX}${randomBytes(PLACEHOLDER_BYTES).toString('hex')}`;

/** A room's own authority, where its forwarder meets it at a TLS door; else null. */
export const authorityOf = (profile: Pick<Profile, 'door'>, who: string): Authority | null => (profile.door === undefined ? null : roomAuthority(profile.door.permitted, who));

/** The address a forwarder at `port` is reached at. */
export const forwarderUrl = (port: number): string => `http://${LOOPBACK}:${String(port)}`;

/** Your own sign-in's token, read where your CLI keeps it at most once in `PTY.maskTokenMs` and never renewed here:
 *  your CLI's renewals reach every room within that, and your store is not read at every call. A token its vendor
 *  turned away is read again at once (task row 49): your CLI's renewal revokes the token before it, and the minute's
 *  kept one was handed to the first CLI's one retry too — a bench run died on "token has been revoked". One read at a
 *  time: the calls that ask while it runs are given its answer. */
export const readSparingly = (read: () => Promise<string | null>): RealToken => {
  let last: { readonly at: number; readonly token: string | null } = { at: 0, token: null };
  let reading: Promise<string | null> | null = null;
  return (turnedAway) => {
    if (reading !== null) return reading;
    if (turnedAway !== last.token && Date.now() - last.at < PTY.maskTokenMs) return Promise.resolve(last.token);
    reading = read()
      .then((token) => {
        last = { at: Date.now(), token };
        return token;
      })
      .finally(() => {
        reading = null;
      });
    return reading;
  };
};
