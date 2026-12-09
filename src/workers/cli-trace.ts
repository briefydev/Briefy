// A new CLI's login, learnt from a run on fakes (keyless rooms, task row 26, P6 — the design's "placeholder trace"). A
// developer's tool, never a room's: it runs the CLI once in a home of its own, in an empty folder, every login it might
// read holding a fake of its own, and its web traffic through the jail's proxy (`egress.ts`) — and nothing goes past
// the proxy. It runs twice:
//
// 1. **Names.** Every host the CLI asks for is written down and refused: no tunnel, no certificate.
// 2. **Calls.** The CLI is told to trust an authority made for the run (`room-authority.ts`), able to sign for the
//    sites the first run named and nothing else. Every call to them is met at a TLS door (`login-mask-tls.ts`) that
//    writes down its method, its path and where a fake rode in it — a header, a query, the body — and answers 401.
//
// What it drafts is a `Profile` for review: the hosts each fake rode to, the headers it rode in, the paths it was
// sent on. It is never more than a draft: a CLI stopped at its first 401 shows only its first calls, so a path list
// is what the CLI tried first, not all it will need. A host that carried no fake is bound to nothing; a site off the
// jail's list is flagged; a host named but never met over TLS is said — its CLI did not trust the authority, or never
// got that far. Every login in the run is a fake, so no secret can leave: safe by construction.
import { spawn } from 'node:child_process';
import { writeFileSync } from 'node:fs';
import { join } from 'node:path';
import type { IncomingMessage, ServerResponse } from 'node:http';
import { randomBytes } from 'node:crypto';
import { siteOf } from '../core/site.js';
import { createEgress, onList, type EgressPolicy, type DoorOf } from './egress.js';
import { privateHome, tempDir, tempRepo, until } from './fixture.js';
import { tlsDoor } from './login-mask-tls.js';
import { roomAuthority } from './room-authority.js';

/** One call met at the door: where it went, and where each fake rode in it (`header:<name>`, `query:<name>`, `body`). */
type Call = { readonly host: string; readonly method: string; readonly path: string; readonly rode: readonly (readonly [string, string])[] };

/** A run's findings: the hosts the CLI named, the calls met at the door, and the last of what it printed. */
export type Seen = { readonly named: readonly string[]; readonly calls: readonly Call[]; readonly said: string };

/** The CLI to trace: its file, its arguments, each login variable it may read (name → the fake's prefix, for a CLI
 *  that looks at a key's shape), how long a run may take, and — to learn which one it reads — the variables it is told
 *  the authority by (every one of `TRUST`, where none is named). */
export type Traced = { readonly file: string; readonly args: readonly string[]; readonly logins: Readonly<Record<string, string>>; readonly ms: number; readonly trust?: readonly string[] };

const WORKER = 'trace';
const UNAUTHORIZED = 401;
const FAKE_BYTES = 12;
const BODY_KEPT = 65_536;
const SAID_KEPT = 600;
/** How long the proxy may take to listen. */
const LISTEN_MS = 5000;
/** Where a CLI may be told to trust an authority: Node and Bun, OpenSSL and Rust's `rustls` builds, Python's
 *  `requests` and `httpx`, and Codex's own. */
const TRUST: readonly string[] = ['NODE_EXTRA_CA_CERTS', 'SSL_CERT_FILE', 'REQUESTS_CA_BUNDLE', 'CURL_CA_BUNDLE', 'CODEX_CA_CERTIFICATE'];
const BASIC = /^basic\s+(\S.*)$/iu;

/** A fake for each login variable: its prefix, then a mark of the run's own, so every one is told apart. */
const fakesFor = (logins: Readonly<Record<string, string>>): Readonly<Record<string, string>> =>
  Object.fromEntries(Object.entries(logins).map(([name, prefix]) => [name, `${prefix}briefytrace${randomBytes(FAKE_BYTES).toString('hex')}`]));

/** The variables whose fake `text` holds — as it is, or in a Basic login's base64. */
const fakesIn = (text: string, fakes: Readonly<Record<string, string>>): readonly string[] => {
  const basic = BASIC.exec(text)?.[1];
  const plain = basic === undefined ? text : `${text} ${Buffer.from(basic, 'base64').toString('utf8')}`;
  return Object.entries(fakes)
    .filter(([, fake]) => plain.includes(fake))
    .map(([name]) => name);
};

/** Where each fake rode in one call. */
export const rodeIn = (req: Pick<IncomingMessage, 'headers' | 'url'>, body: string, fakes: Readonly<Record<string, string>>): readonly (readonly [string, string])[] => {
  const url = new URL(req.url ?? '/', 'https://trace.invalid');
  const headers = Object.entries(req.headers).flatMap(([name, value]) => fakesIn(String(value), fakes).map((v) => [v, `header:${name}`] as const));
  const query = [...url.searchParams].flatMap(([name, value]) => fakesIn(value, fakes).map((v) => [v, `query:${name}`] as const));
  return [...headers, ...query, ...fakesIn(body, fakes).map((v) => [v, 'body'] as const)];
};

/** The CLI run once on this environment: killed with all it started — its whole process group, so a native child its
 *  wrapper leaves behind (Codex's, seen 2026-10-01) is not left calling — at `ms` or when it exits. */
const runOnce = async (t: Traced, env: Readonly<Record<string, string>>, cwd: string): Promise<string> => {
  const child = spawn(t.file, [...t.args], { cwd, env, detached: true, stdio: ['ignore', 'pipe', 'pipe'] });
  let said = '';
  const hear = (chunk: Buffer): void => {
    said = `${said}${chunk.toString('utf8')}`.slice(-SAID_KEPT);
  };
  child.stdout.on('data', hear);
  child.stderr.on('data', hear);
  const group = (): void => {
    try {
      if (child.pid !== undefined) process.kill(-child.pid, 'SIGKILL');
    } catch {
      // The group is gone already.
    }
  };
  const timer = setTimeout(group, t.ms);
  await new Promise<void>((resolve) => {
    child.once('close', () => {
      resolve();
    });
    child.once('error', (e) => {
      said = e.message;
      resolve();
    });
  });
  clearTimeout(timer);
  group();
  return said;
};

/** One pass: a proxy on this policy and door, the CLI run through it with its fakes and `extra` (an authority to trust). */
const pass = async (t: Traced, fakes: Readonly<Record<string, string>>, o: { readonly policy: EgressPolicy; readonly door: DoorOf; readonly extra: Readonly<Record<string, string>> }): Promise<string> => {
  const egress = createEgress(o.policy, o.door);
  await until(() => egress.port() > 0, LISTEN_MS);
  const cwd = await tempRepo(await tempDir());
  const env = { PATH: process.env['PATH'] ?? '', LANG: 'C.UTF-8', TERM: 'dumb', ...(await privateHome()), ...egress.env(WORKER), ...o.extra, ...fakes };
  return runOnce(t, env, cwd);
};

/** The two passes of a trace, and what they saw. */
export const trace = async (t: Traced, fakes: Readonly<Record<string, string>> = fakesFor(t.logins)): Promise<Seen> => {
  const named = new Set<string>();
  const first = await pass(t, fakes, {
    policy: ({ host }) => {
      named.add(host);
      return Promise.resolve(false);
    },
    door: () => null,
    extra: {},
  });
  const sites = [...new Set([...named].map(siteOf))];
  if (sites.length === 0) return { named: [], calls: [], said: first };
  const calls: Call[] = [];
  const answer = (req: IncomingMessage, res: ServerResponse, host: string): void => {
    let body = '';
    req.on('data', (chunk: Buffer) => {
      if (body.length < BODY_KEPT) body += chunk.toString('utf8');
    });
    req.on('end', () => {
      calls.push({ host, method: req.method ?? 'GET', path: new URL(req.url ?? '/', 'https://trace.invalid').pathname, rode: rodeIn(req, body, fakes) });
      res.writeHead(UNAUTHORIZED, { 'content-type': 'application/json' }).end('{"error":{"type":"authentication_error","message":"a trace: nothing is sent on"}}');
    });
  };
  const authority = roomAuthority(sites, WORKER);
  const door = tlsDoor({ hosts: [{ host: /^/u, paths: {} }], permitted: sites }, (req, res, to) => {
    answer(req, res, to.host);
  });
  const within = (host: string): boolean => sites.includes(siteOf(host));
  const ca = join(await tempDir(), 'trace-ca.pem');
  writeFileSync(ca, authority.pem);
  const said = await pass(t, fakes, {
    policy: ({ host }) => Promise.resolve(within(host)),
    door: (host) => (within(host) ? door(host, authority) : null),
    extra: Object.fromEntries((t.trust ?? TRUST).map((name) => [name, ca])),
  });
  return { named: [...named].sort(), calls, said };
};

/** A host as a pattern of exactly itself. */
const exactly = (host: string): string => `/^${host.replace(/[.]/gu, '\\.')}$/u`;

/** The draft `Profile` a trace's findings make, for a developer to review and commit — never applied by itself. */
export const draftOf = (seen: Seen): string => {
  const bound = seen.calls.filter((c) => c.rode.length > 0);
  const hosts = [...new Set(bound.map((c) => c.host))].sort();
  const pathsOf = (host: string): readonly string[] => [...new Set(bound.filter((c) => c.host === host).map((c) => c.path))].sort();
  const carriers = [...new Set(bound.flatMap((c) => c.rode.map(([, where]) => where)))].sort();
  const logins = [...new Set(bound.flatMap((c) => c.rode.map(([name]) => name)))].sort();
  const met = new Set(seen.calls.map((c) => c.host));
  const unbound = [...new Set(seen.calls.filter((c) => c.rode.length === 0).map((c) => `${c.host} ${c.method} ${c.path}`))].sort();
  const permitted = [...new Set(hosts.map(siteOf))].sort();
  const lines = [
    `// Traced on fakes: ${logins.length === 0 ? 'no login rode any call' : `${logins.join(', ')} rode ${carriers.join(', ')}`}.`,
    ...hosts.filter((h) => !onList(h)).map((h) => `// FLAGGED: ${h} is not on the jail's list (egress.ts LISTED) — check it is the vendor's own.`),
    ...seen.named.filter((h) => !met.has(h)).map((h) => `// never met over TLS: ${h} — its CLI did not trust the authority, or stopped before it.`),
    ...unbound.map((u) => `// no login, no binding: ${u}`),
    `carriers: ${JSON.stringify(carriers.filter((c) => c.startsWith('header:')).map((c) => c.slice('header:'.length)))},`,
    'door: {',
    '  hosts: [',
    ...hosts.map((h) => `    { host: ${exactly(h)}, paths: { allow: ${JSON.stringify(pathsOf(h))} } },`),
    '  ],',
    `  permitted: ${JSON.stringify(permitted)},`,
    '},',
  ];
  return `${lines.join('\n')}\n`;
};
