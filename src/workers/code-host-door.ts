// **Code hosts, read-only to a worker** (plan S1, the Rule of Two). GitHub, GitLab, Bitbucket and the package registries
// are on the egress list, so every worker reaches them without a card — a clone, a fetch, an install. Inside TLS the
// proxy could not tell a fetch from a push, so a token a worker found in its checkout had a way out: `git push`, a gist,
// a package published or taken down. A worker never needs to write there: Briefy delivers its work itself, from the
// daemon, behind its own gate. So these hosts are met at a TLS door (as a room's login is, `login-mask-tls.ts`) on a
// certificate an authority of the daemon's signs — for these domains alone (name constraints) — and every call inside
// is read before it goes on: reads pass,
// `git fetch`'s upload-pack POST passes, and a push or any other write is refused 403 with the reason. No login header
// rides through: a token the worker found authenticates nothing here, a read included. The worker
// trusts that authority through the bundle its environment names (`codeHostTrust`): the Mozilla roots Node carries,
// and this one. `BRIEFY_CODE_HOST_DOOR=0` turns the door off: the hosts are tunnelled as before.
import { readdir, rename, rm } from 'node:fs/promises';
import { request as plain } from 'node:http';
import { request as secure } from 'node:https';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { rootCertificates } from 'node:tls';
import { answerInto } from './forward.js';
import { tlsDoor, type Carry, type Entry } from './login-mask-tls.js';
import { javaTold, javaTrust, javaTrusts } from './java-trust.js';
import type { Upstream } from './login-mask.js';
import { roomAuthority, type Authority, type Sealed } from './room-authority.js';
import { ownTemp } from './own-temp.js';
import { trustBundles } from './scratch.js';
import { writeWhole } from '../core/paths.js';
import { tryCatch } from '../core/result.js';
import { pidThere } from '../pid.js';

/** The hosts a worker may read and never write, with every subdomain: where a planted token could publish. PyPI by
 *  the hosts it takes uploads on, so its reads stay tunnelled. */
const CODE_HOSTS: readonly string[] = ['github.com', 'gitlab.com', 'bitbucket.org', 'npmjs.org', 'npmjs.com', 'yarnpkg.com', 'upload.pypi.org', 'test.pypi.org', 'crates.io', 'rubygems.org', 'plugins.gradle.org', 'plugins-artifacts.gradle.org'];
const READS: ReadonlySet<string> = new Set(['GET', 'HEAD', 'OPTIONS']);
const FORBIDDEN = 403;
/** The headers a login rides in, dropped from every call the door carries. */
const LOGIN_HEADERS: ReadonlySet<string> = new Set(['authorization', 'cookie', 'proxy-authorization', 'private-token', 'x-api-key']);

/** The query keys a login rides in on these hosts' APIs, dropped as the login headers are. */
const LOGIN_KEYS: readonly string[] = ['private_token', 'access_token', 'job_token'];
/** git's own type for the pack a fetch asks for (gitprotocol-http(5)). */
const UPLOAD_PACK = 'application/x-git-upload-pack-request';

/** A POST that only reads: `git fetch` and `git clone` ask for their pack by POST in git's own type, and `npm audit`
 *  posts the lockfile's names to read advisories back. */
const readingPost = (host: string, path: string, type: string): boolean =>
  (path.endsWith('/git-upload-pack') && type === UPLOAD_PACK) || (['npmjs.org', 'npmjs.com', 'yarnpkg.com'].some((npm) => host === npm || host.endsWith(`.${npm}`)) && path.startsWith('/-/npm/v1/security/'));
const pushes = (path: string, query: string): boolean => path.endsWith('/git-receive-pack') || /(?:^|&)service=git-receive-pack(?:&|$)/u.test(query);

/** Null for a call a reader makes; else what it would write, in the words the refusal says. `type`: its content type. */
export const writeOf = (host: string, method: string, url: string, type = ''): string | null => {
  const [path = '', query = ''] = url.split('?');
  if (pushes(path, query)) return 'a git push';
  if (READS.has(method) || (method === 'POST' && readingPost(host, path, type.split(';')[0]?.trim().toLowerCase() ?? ''))) return null;
  return `a ${method} to ${path}`;
};

const off = (): boolean => process.env['BRIEFY_CODE_HOST_DOOR'] === '0';

let made: Authority | null = null;
/** The daemon's one authority for these hosts, made at first use and never written down; null with the door off. */
const codeHostAuthority = (): Authority | null => {
  if (off()) return null;
  made ??= roomAuthority(CODE_HOSTS, 'code hosts');
  return made;
};
/** The same, as plain values for the egress thread. */
export const codeHostSealed = (): Sealed | null => codeHostAuthority()?.sealed ?? null;

const BUNDLE = /^briefy-code-hosts-(\d+)\.(?:pem|jks)$/u;
/** **What a daemon that is gone left in temp** (the fourth 17-job matrix, 2026-12-01: a 182 KB bundle stayed after the
 *  daemon stopped): every bundle whose daemon no longer runs, removed. How many were. */
export const sweepBundles = async (dir: string = tmpdir(), running: (pid: number) => boolean = pidThere): Promise<number> => {
  const names = await tryCatch(() => readdir(dir));
  const gone = (names.ok ? names.value : []).filter((name) => { const pid = Number(BUNDLE.exec(name)?.[1] ?? Number.NaN); return Number.isInteger(pid) && pid !== process.pid && !running(pid); });
  await Promise.all(gone.map((name) => rm(join(dir, name), { force: true })));
  return gone.length;
};
/** `data` at `file`, made in Briefy's own folder and moved to the name: what stands there, a link or a folder too, is replaced
 *  and never written through. */
const placed = async (file: string, data: string | Uint8Array): Promise<void> => {
  const dir = await ownTemp('trust'), made = join(dir, 'made');
  try {
    await writeWhole(made, data);
    if (!(await tryCatch(() => rename(made, file))).ok) { await rm(file, { recursive: true, force: true }); await rename(made, file); }
  } finally { await rm(dir, { recursive: true, force: true }); }
};
let written: Promise<void> | null = null;
/** The bundle written, once, off the daemon's loop: what a proxy waits on before it says it listens. Those a stopped
 *  daemon left go first; this one goes as the daemon stops (`dropCodeHostBundle`). */
export const codeHostReady = (): Promise<void> => {
  const authority = codeHostAuthority();
  if (authority === null) return Promise.resolve();
  written ??= (async () => {
    await sweepBundles();
    const trusted = [...rootCertificates, authority.pem], { pem, java } = trustBundles();
    await Promise.all([placed(pem, trusted.join('\n')), placed(java, javaTrust(trusted))]);
  })();
  return written;
};
/** **The daemon stops** (`daemon.ts shutdown`): its bundle goes with it. */
export const dropCodeHostBundle = async (): Promise<void> => { await Promise.all(Object.values(trustBundles()).map((file) => rm(file, { force: true }))); };
/** What a jailed process is told, `told` (its proxy) and what to trust: the roots Node carries and the door's authority,
 *  in one file. `told` alone with the door off. */
export const codeHostTrust = (told: Readonly<Record<string, string>>): Readonly<Record<string, string>> => {
  if (codeHostAuthority() === null) return told;
  void codeHostReady();
  const { pem, java } = trustBundles();
  return { ...told, ...javaTold(told, javaTrusts(java)), SSL_CERT_FILE: pem, GIT_SSL_CAINFO: pem, CURL_CA_BUNDLE: pem, REQUESTS_CA_BUNDLE: pem, NODE_EXTRA_CA_CERTS: pem, npm_config_cafile: pem, CARGO_HTTP_CAINFO: pem };
};

/** `url` with no login in its query; as it came where it holds none. */
const loginsOff = (url: string): string => {
  const at = url.indexOf('?'), query = new URLSearchParams(at < 0 ? '' : url.slice(at + 1));
  if (!LOGIN_KEYS.some((key) => query.has(key))) return url;
  for (const key of LOGIN_KEYS) query.delete(key);
  return `${url.slice(0, at)}${query.size === 0 ? '' : `?${query.toString()}`}`;
};

/** One call through the door: refused with its reason, or carried on to the host as it came, its logins off. */
const carry: Carry = (req, res, to) => {
  const host = (req.headers.host ?? to.host).replace(/:\d+$/u, '');
  const write = writeOf(host, req.method ?? 'GET', req.url ?? '/', req.headers['content-type']);
  if (write !== null) {
    res.writeHead(FORBIDDEN, { 'content-type': 'text/plain' }).end(`Briefy refused ${write} on ${host}: nothing in Briefy's sandbox writes to a code host or package registry, and no login rides through.\n`);
    return;
  }
  // No login rides through: nothing in the sandbox holds one to these hosts (the jail hides gh's and git's), so a header
  // that carries one is a token it found — it would read a private repo, or write by a POST the rules let through.
  const headers = Object.fromEntries(Object.entries(req.headers).filter(([name]) => !LOGIN_HEADERS.has(name)));
  const up = (to.secure ? secure : plain)({ host: to.host, port: to.port, method: req.method, path: loginsOff(req.url ?? '/'), headers, servername: host }, answerInto(res));
  up.on('error', () => res.destroy());
  req.pipe(up);
};

/** Every code host, and every subdomain of one. */
const HOSTS = new RegExp(`(?:^|\\.)(?:${CODE_HOSTS.map((d) => d.replaceAll('.', '\\.')).join('|')})$`, 'u');
/** Whether `host` is one of them. */
export const isCodeHost = (host: string): boolean => HOSTS.test(host);
/** Whether `host` is a code host no door meets: with the door off, a call there is tunnelled unread. */
export const unguardedCodeHost = (host: string): boolean => codeHostAuthority() === null && isCodeHost(host);

/** The door for a proxy: what takes a connection to a code host, or null for any other host. `reach` is where a
 *  host's calls go — the host itself; a stand-in in a test. */
export const codeHostDoor = (authority: Authority, reach?: (host: string) => Upstream): ((host: string) => Entry | null) => {
  const enter = tlsDoor({ hosts: [{ host: HOSTS, paths: {} }], permitted: CODE_HOSTS, ...(reach === undefined ? {} : { reach }) }, carry);
  return (host) => enter(host, authority);
};
