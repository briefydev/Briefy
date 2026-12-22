// The task browser's one way out (`browser.ts`). A page's routes are asked about the first request alone: a redirect's
// next hop is sent on without them. So the browser is started with this proxy as its only road, loopback included,
// and every plain request and every tunnel it asks for — each hop of a redirect is one — is judged here by the same
// word the routes go by: the task's hosts, and never a port of Briefy's doors. It listens on a door itself, which no
// jail reaches, so it needs no password; it knows nothing of workers, logins or the egress list.
import { createServer, request, type IncomingMessage, type ServerResponse } from 'node:http';
import { connect, type Socket } from 'node:net';
import type { Duplex } from 'node:stream';
import { attempt } from '../core/result.js';
import { listenDoor } from './env.js';

/** Whether an address may be reached, as the session judges it; a refusal is noted by the judge itself. */
export type Reach = (what: string, url: string) => boolean;
export type BrowserProxy = { readonly port: number; readonly close: () => void };

const FORBIDDEN = 403;
const BAD_GATEWAY = 502;
const HTTP = 80;
const HTTPS = 443;
const REFUSED = 'HTTP/1.1 403 Forbidden\r\nContent-Length: 0\r\nConnection: close\r\n\r\n';
const UNREACHED = 'HTTP/1.1 502 Bad Gateway\r\nContent-Length: 0\r\nConnection: close\r\n\r\n';
const OPENED = 'HTTP/1.1 200 Connection Established\r\n\r\n';
/** What a browser says to its proxy and not to the site. */
const TO_PROXY: ReadonlySet<string> = new Set(['proxy-connection', 'proxy-authorization']);

/** Where an address leads: its host as a socket takes it, and its port. */
const targetOf = (url: string, fallback: number): { readonly host: string; readonly port: number } | null => {
  const parsed = attempt(() => new URL(url));
  if (!parsed.ok || parsed.value.hostname === '') return null;
  return { host: parsed.value.hostname.replace(/^\[|\]$/gu, ''), port: parsed.value.port === '' ? fallback : Number(parsed.value.port) };
};

/** One plain request, carried to the site it names once the session lets it: never past a redirect, which comes back
 *  to the browser and is asked again here as its own request. */
const carry = (reach: Reach, req: IncomingMessage, res: ServerResponse): void => {
  const url = req.url ?? '';
  const to = url.startsWith('http://') && reach(req.method ?? 'GET', url) ? targetOf(url, HTTP) : null;
  if (to === null) {
    res.writeHead(FORBIDDEN, { 'content-length': 0 }).end();
    req.resume();
    return;
  }
  const { pathname, search, host } = new URL(url);
  const headers = Object.fromEntries(Object.entries(req.headers).filter(([name]) => !TO_PROXY.has(name)));
  const onward = request({ host: to.host, port: to.port, method: req.method, path: `${pathname}${search}`, headers: { ...headers, host } }, (answer) => {
    res.writeHead(answer.statusCode ?? BAD_GATEWAY, answer.rawHeaders);
    answer.pipe(res);
    answer.on('error', () => { res.destroy(); });
  });
  onward.on('error', () => {
    if (res.headersSent) res.destroy();
    else res.writeHead(BAD_GATEWAY, { 'content-length': 0 }).end();
  });
  res.on('close', () => { onward.destroy(); });
  req.pipe(onward);
};

/** One tunnel, opened to the host and port it names once the session lets it; what flows in it reaches nowhere else. */
const tunnel = (reach: Reach, req: IncomingMessage, client: Duplex, head: Buffer): void => {
  client.on('error', () => { client.destroy(); });
  const url = `https://${req.url ?? ''}`;
  const to = reach('CONNECT', url) ? targetOf(url, HTTPS) : null;
  if (to === null) {
    client.end(REFUSED);
    return;
  }
  const site: Socket = connect(to.port, to.host);
  let opened = false;
  site.on('connect', () => {
    opened = true;
    client.write(OPENED);
    if (head.length > 0) site.write(head);
    site.pipe(client);
    client.pipe(site);
  });
  site.on('error', () => {
    if (opened) client.destroy();
    else client.end(UNREACHED);
  });
  client.on('close', () => { site.destroy(); });
};

/** The proxy, listening on a door of Briefy's own on loopback. */
export const browserProxy = async (reach: Reach): Promise<BrowserProxy> => {
  const server = createServer((req, res) => { carry(reach, req, res); });
  server.on('connect', (req, client, head) => { tunnel(reach, req, client, head); });
  // A socket a browser opens goes by a tunnel; one asked for as a plain request's upgrade is not carried.
  server.on('upgrade', (_req, client) => { client.end(REFUSED); });
  const port = await listenDoor(server);
  return {
    port,
    close: () => {
      server.close();
      server.closeAllConnections();
    },
  };
};
