// The task browser's proxy, driven as a browser drives one: a plain request by its whole address, a tunnel by CONNECT,
// and a redirect followed the browser's way — each hop asked of the proxy again. No browser runs here.
import { describe, expect } from 'vitest';
import { createServer, request, type Server } from 'node:http';
import { connect, createServer as listener } from 'node:net';
import { reachOf } from './browser.js';
import { browserProxy, type BrowserProxy } from './browser-proxy.js';
import { DOORS, listenLocal } from './env.js';
import { onHost } from './jail-fixture.js';
import { endingsThrough, HONEST_ENDINGS } from './mask-fixture.js';

type Stand = { readonly proxy: BrowserProxy; readonly site: number; readonly network: { readonly at: number; readonly text: string }[]; readonly asked: string[]; readonly close: () => void };

/** A site on loopback whose `/to?<address>` redirects there and whose every other path answers `here`, behind a proxy
 *  that judges as a session granted `granted` does. */
const stand = async (granted: readonly string[] = []): Promise<Stand> => {
  const asked: string[] = [];
  const site: Server = createServer((req, res) => {
    asked.push(req.url ?? '');
    const to = (req.url ?? '').startsWith('/to?') ? decodeURIComponent((req.url ?? '').slice('/to?'.length)) : null;
    if (to === null) res.end('here');
    else res.writeHead(302, { location: to }).end();
  });
  const port = await listenLocal(site);
  const network: Stand['network'] = [];
  const proxy = await browserProxy(reachOf({ allow: (host) => granted.includes(host), lift: (host) => `allow ${host}` }, network));
  return { proxy, site: port, network, asked, close: () => { proxy.close(); site.close(); } };
};

/** One plain request through the proxy: its status, where it redirects, and its body. */
const asked = (proxy: BrowserProxy, url: string): Promise<{ readonly status: number; readonly location: string | undefined; readonly body: string }> =>
  new Promise((resolve, reject) => {
    request({ host: '127.0.0.1', port: proxy.port, path: url, headers: { host: new URL(url).host, 'proxy-connection': 'keep-alive' } }, (res) => {
      let body = '';
      res.on('data', (chunk: Buffer) => { body += chunk.toString('utf8'); });
      res.on('end', () => { resolve({ status: res.statusCode ?? 0, location: res.headers.location, body }); });
    }).on('error', reject).end();
  });

/** A request followed as a browser follows it: every hop asked of the proxy. The statuses, hop by hop. */
const followed = async (proxy: BrowserProxy, url: string): Promise<readonly number[]> => {
  const got = await asked(proxy, url);
  return got.location === undefined ? [got.status] : [got.status, ...(await followed(proxy, got.location))];
};

/** A tunnel asked for: the proxy's first line, and what the far end said to `hello` where it opened. */
const tunnelled = (proxy: BrowserProxy, authority: string): Promise<string> =>
  new Promise((resolve, reject) => {
    const socket = connect(proxy.port, '127.0.0.1');
    let said = '';
    socket.on('connect', () => { socket.write(`CONNECT ${authority} HTTP/1.1\r\nHost: ${authority}\r\n\r\n`); });
    socket.on('data', (chunk: Buffer) => {
      const first = said === '';
      said += chunk.toString('utf8');
      if (first && said.startsWith('HTTP/1.1 200')) socket.write('hello');
      if (said.includes('echo:hello')) socket.end();
    });
    socket.on('close', () => { resolve(said.split(/\s+/u).filter((word) => word !== '').join(' ')); });
    socket.on('error', reject);
  });

describe('the task browser’s proxy', () => {
  onHost('ends its answer as the site ended it: cut where it was cut, whole where it was whole', async () => {
    const s = await stand();
    try {
      expect(await endingsThrough((port) => ({ port: s.proxy.port, path: `http://127.0.0.1:${String(port)}/x`, headers: { host: `127.0.0.1:${String(port)}` } }))).toEqual(HONEST_ENDINGS);
    } finally {
      s.close();
    }
  });

  onHost('carries a redirect hop by hop, and refuses the hop that leaves the task’s hosts or names a door, wherever in the chain it comes', async () => {
    const s = await stand();
    try {
      const here = `http://127.0.0.1:${String(s.site)}`;
      const through = (last: string): string => `${here}/to?${encodeURIComponent(`${here}/to?${encodeURIComponent(last)}`)}`;
      expect(await followed(s.proxy, through(`${here}/done`))).toEqual([302, 302, 200]);
      const [elsewhere, door] = ['http://elsewhere.example/x', `http://127.0.0.1:${String(DOORS.first)}/`];
      expect([await followed(s.proxy, through(elsewhere)), await followed(s.proxy, through(door))]).toEqual([[302, 302, 403], [302, 302, 403]]);
      expect(s.network.map((line) => line.text)).toEqual([`refused GET ${elsewhere} — allow elsewhere.example`, expect.stringContaining(`refused GET ${door} — port ${String(DOORS.first)} is one of Briefy's own doors`)]);
      // A granted host is carried to, whatever answers there; what the site was asked never held the proxy's own headers.
      expect((await asked(s.proxy, 'https://elsewhere.example/')).status).toBe(403);
      expect(s.asked.every((path) => path.startsWith('/'))).toBe(true);
    } finally {
      s.close();
    }
  });

  onHost('opens a tunnel to a loopback port or a granted host alone, never to a door or another host', async () => {
    const echo = listener((socket) => { socket.on('data', (chunk: Buffer) => { socket.write(`echo:${chunk.toString('utf8')}`); }); socket.on('error', () => { socket.destroy(); }); });
    const port = await listenLocal(echo);
    const s = await stand();
    try {
      expect(await tunnelled(s.proxy, `127.0.0.1:${String(port)}`)).toBe('HTTP/1.1 200 Connection Established echo:hello');
      // An authority that is none never reaches the judge: the server answers it itself, and opens nothing.
      expect([await tunnelled(s.proxy, 'elsewhere.example:443'), await tunnelled(s.proxy, `127.0.0.1:${String(DOORS.last)}`), await tunnelled(s.proxy, 'not an address')].map((said) => said.split(' ')[1])).toEqual(['403', '403', '400']);
      expect(s.network.map((line) => line.text.split(' — ')[0])).toEqual(['refused CONNECT https://elsewhere.example:443', `refused CONNECT https://127.0.0.1:${String(DOORS.last)}`]);
    } finally {
      s.close();
      echo.close();
    }
  });

  onHost('does not carry a socket asked for as a plain request’s upgrade', async () => {
    const s = await stand();
    try {
      const got = await new Promise<number>((resolve, reject) => {
        const req = request({ host: '127.0.0.1', port: s.proxy.port, path: `http://127.0.0.1:${String(s.site)}/ws`, headers: { connection: 'Upgrade', upgrade: 'websocket' } });
        req.on('response', (res) => { resolve(res.statusCode ?? 0); res.resume(); });
        req.on('upgrade', (res) => { resolve(res.statusCode ?? 0); });
        req.on('error', reject).end();
      });
      expect([got, s.asked]).toEqual([403, []]);
    } finally {
      s.close();
    }
  });
});
