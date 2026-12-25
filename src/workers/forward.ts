// The forward (T12): on Linux a `run` task's worker lives in a network namespace of its own — `jail.ts` unshares
// it for `loopback`, so the worker's server is the only thing on its 127.0.0.1 and the host's network is out of
// its reach — and that leaves the server it started on `$PORT` answering nobody outside: not the paired Chrome,
// not the daemon's own probe (`harness/browse-run.ts`). Bubblewrap cannot open one port of a namespace: its
// `--share-net` is the whole host network, which is `https`'s unfiltered egress and no jail at all (measured, not
// guessed — its only network flag). So the port is carried across by hand, over the one thing that crosses a
// network namespace the way a file does: a unix socket. Inside, a forwarder the worker's own runtime runs as the
// background job of its shell listens on the socket and connects each caller to 127.0.0.1:<port> in the namespace
// (`insideScript`); outside, the daemon listens on the host's 127.0.0.1:<port> and connects each caller to the
// socket (`forwardsOn`). The socket lives in a directory of Briefy's home made for the port and bound into the jail
// (`bwrapArgs`). The forwarder dies with the worker — the namespace goes with the process that holds it — and the
// host's end goes when the pool lets the worker go. Seatbelt needs none of this: macOS has one loopback and the
// worker binds the host's port itself. Measured 2026-09-19 in a Linux container (E105 says the numbers): the
// first answer well inside the two seconds the gate allows, eight callers at once, the namespace still without the
// host's network, the port silent once the worker was gone.
import { mkdirSync, rmSync } from 'node:fs';
import type { IncomingMessage, ServerResponse } from 'node:http';
import { connect, createServer, type Server, type Socket } from 'node:net';
import { join } from 'node:path';
import { log } from '../core/log.js';
import { paths, socketTooLong } from '../core/paths.js';
import { attempt } from '../core/result.js';

/** One port carried into a jail: the directory bound into it and the socket the forwarder makes there. */
export type Bridge = { readonly port: number; readonly dir: string; readonly socket: string };

const LOOPBACK = '127.0.0.1';
const SOCKET = 's';

/** The bridge for a port, its directory made: bubblewrap refuses a bind whose source is missing. */
export const bridgeFor = (port: number): Bridge => {
  const dir = join(paths.bridges, String(port));
  mkdirSync(dir, { recursive: true });
  return { port, dir, socket: join(dir, SOCKET) };
};

/** Where a forwarder inside a jail says it listens: the jail's own /tmp, so the shell that started it waits for it
 *  before the program runs — a program's first call must find the way already open. */
export const READY = '/tmp/.briefy-forward';

/** One way of a forwarder: what it listens on, and what each caller is joined to, as script. */
type Way = { readonly on: string; readonly to: string };
/** How a caller's bytes go on, as script: as they come. */
const CARRIED = 'const go=(c,t)=>{c.pipe(t);};';
/** A forwarder for `<runtime> -e`: plain script, no import, so the worker's own runtime runs it as it is — each way
 *  written in, since a `-e` script's arguments differ by runtime. `first` runs before it listens; it says it is ready
 *  once every way listens. */
const forwarder = (ways: readonly Way[], first = '', go = CARRIED): string => [
  `const n=require('node:net'),f=require('node:fs');${first}${go}let left=${String(ways.length)};const up=()=>{if(--left===0)f.writeFileSync(${JSON.stringify(READY)},'');};`,
  ...ways.map(({ on, to }) => `n.createServer((c)=>{const t=n.connect(${to});const end=()=>{c.destroy();t.destroy();};c.on('error',end);t.on('error',end);go(c,t);t.pipe(c);}).listen(${on},up);`),
].join('');

/** The forwarder inside the namespace: the socket, each caller joined to the worker's port. A socket the last worker
 *  on this port left is unlinked first: its namespace is gone, the name is not. */
export const insideScript = (b: Bridge): string => forwarder([{ on: JSON.stringify(b.socket), to: `${String(b.port)},'127.0.0.1'` }], `f.rmSync(${JSON.stringify(b.socket)},{force:true});`);

/** **The way out of a proxied jail on Linux** (rooms task row 6, the Linux proof). Its network is a namespace of its
 *  own, nothing in it but its loopback, so the daemon's egress proxy is carried in the way a `run` port is carried
 *  out — over a socket. Inside, a forwarder listens on 127.0.0.1 at the proxy's own port, the address HTTPS_PROXY
 *  already names, and joins each caller to the socket (`egressScript`); outside, the daemon joins each to the proxy
 *  (`egressOutside`). A process that reads no HTTPS_PROXY reaches nothing: the jail forces the way, as seatbelt's
 *  does on macOS. The login forwarders a worker is told of are on the host's loopback too, and come in the same way. */
export const egressBridgeFor = (port: number): Bridge => {
  const dir = join(paths.bridges, `egress-${String(port)}`);
  return { port, dir, socket: join(dir, SOCKET) };
};

/** The longest request head a forwarder waits for: past it the bytes go on as they came, and the proxy refuses them. */
const HEAD_BYTES = 65_536;
/** **The sandbox's own login on a call that carries none**, as script: many programs send a proxy's password only once
 *  asked, or never. The forwarder is one sandbox's alone, so every caller is that sandbox's. The login is read inside,
 *  from the proxy's address, and is in no argument; it goes to the way at that address's port alone, never to a login
 *  forwarder's. A connection's first request is given it after its first line, where it names no login of its own.
 *  Everything else goes on as it came, at once: what is no HTTP/1 head, and every byte after one. The requests that
 *  follow on a kept connection are the proxy's to know (`loginsOf`). */
const LOGGED_IN = [
  // An address that cannot be read names no login: the forwarder is every program's way out, so it does not end here.
  `let login=null,at='';try{const my=new URL(process.env.HTTPS_PROXY);if(my.hostname==='127.0.0.1'&&my.password!==''){at=my.port;`,
  `login=Buffer.from('Proxy-Authorization: Basic '+Buffer.from(decodeURIComponent(my.username)+':'+decodeURIComponent(my.password)).toString('base64')+'\\r\\n');}}catch{login=null;}`,
  // What goes on for the bytes so far; null while a head has begun and not ended.
  String.raw`const said=(h)=>{const s=h.toString('latin1'),line=/^[A-Z]+ \S+ HTTP\/1\.[01]\r?\n/.exec(s),head=/^[^]*?\n\r?\n/.exec(s);`,
  String.raw`if(line===null?s.includes('\n')||!/^[A-Z]+(?: |$)/.test(s):head!==null&&/\nproxy-authorization[ \t]*:/i.test(head[0]))return h;`,
  `if(line===null||head===null)return h.length<${String(HEAD_BYTES)}?null:h;return Buffer.concat([h.subarray(0,line[0].length),login,h.subarray(line[0].length)]);};`,
  `const go=(c,t)=>{if(login===null||at!==String(c.localPort)){c.pipe(t);return;}let h=Buffer.alloc(0);const last=()=>{t.end(h);};`,
  `const take=(d)=>{h=Buffer.concat([h,d]);const on=said(h);if(on===null)return;c.off('data',take);c.off('end',last);t.write(on);c.pipe(t);};c.on('data',take);c.on('end',last);};`,
].join('');
/** The forwarder inside a proxied jail: each port on the jail's own loopback, each caller joined to its socket, the
 *  proxy's with the sandbox's login (`LOGGED_IN`). */
export const egressScript = (bridges: readonly Bridge[]): string => forwarder(bridges.map((b) => ({ on: `${String(b.port)},'127.0.0.1'`, to: JSON.stringify(b.socket) })), '', LOGGED_IN);

/** Told the local port of each connection that came out of a jail, while it is open. */
type Came = { readonly opened: (port: number) => void; readonly closed: (port: number) => void };
/** **The login of each request**: the one it carries. On a connection out of a Linux jail, whose forwarder gives the first
 *  request the jail's own (`egressScript`), a later request that carries none goes by the first's. */
export const loginsOf = (): Came & { readonly of: (req: IncomingMessage) => string } => {
  const first = new Map<number, string>();
  return {
    opened: (port) => { first.set(port, ''); }, closed: (port) => { first.delete(port); },
    of: (req) => {
      const { remoteAddress, remotePort: from } = req.socket, said = req.headers['proxy-authorization'];
      // A port says which connection it is only with its address, and `egressOutside` calls from loopback.
      const kept = from === undefined || remoteAddress !== LOOPBACK ? undefined : first.get(from);
      if (from !== undefined && kept === '' && said !== undefined) first.set(from, said);
      return said ?? kept ?? '';
    },
  };
};

/** The daemon's end of the way out: the socket, each caller joined to `port` on the host's loopback — the proxy's, or a
 *  login forwarder's. Made once that listens; it goes when the daemon does. `came` hears of each before its first byte. */
export const egressOutside = (port: number, came?: Came): (() => void) => {
  const b = egressBridgeFor(port);
  const made = attempt(() => { mkdirSync(b.dir, { recursive: true }); rmSync(b.socket, { force: true }); });
  if (!made.ok) log(`egress: a jail on Linux has no way out — ${made.error.message}`);
  const long = socketTooLong(b.socket);
  if (long !== '') log(`egress: a jail on Linux has no way out — ${long}`);
  const server = createServer((caller) => {
    const to = connect(port, LOOPBACK);
    to.once('connect', () => {
      const from = to.localPort;
      if (from === undefined || came === undefined) return;
      came.opened(from);
      to.once('close', () => { came.closed(from); });
    });
    joined(caller, to);
  });
  server.on('error', (e) => {
    log(`egress: a jail on Linux has no way out — ${e.message}`);
  });
  server.listen(b.socket);
  server.unref();
  // Gone at once, never once its last caller is: the port may be another door's by then, with this same folder.
  return () => {
    server.close();
    const gone = attempt(() => { rmSync(b.dir, { recursive: true, force: true }); });
    if (!gone.ok) log(`egress: could not remove ${b.dir}: ${gone.error.message}`);
  };
};

/** A caller and the other end, joined both ways; either side's error ends both. */
const joined = (a: Socket, b: Socket): void => {
  const end = (): void => {
    a.destroy();
    b.destroy();
  };
  a.on('error', end);
  b.on('error', end);
  a.pipe(b).pipe(a);
};

const BAD_GATEWAY = 502;

/** A host's answer handed on as it came: its status, its headers, its body streamed — and cut where the host cut it.
 *  A pipe passes on an end, never a cut: without this the caller waits for the rest of a body that is not coming. */
export const answerInto = (res: ServerResponse) => (answer: IncomingMessage): void => {
  answer.on('error', () => { res.destroy(); });
  answer.pipe(res.writeHead(answer.statusCode ?? BAD_GATEWAY, answer.headers));
};

type Open = { readonly server: Server; readonly dir: string; readonly holders: Set<string>; /** The callers on the port right now, ended with it. */ readonly callers: Set<Socket> };

/** The host's end of every bridge a pool holds, by worker: opened at spawn, dropped when the worker is forgotten.
 *  A port is one listener however many workers hold it — a rotation spawns the next worker on the port before the
 *  last one's close has ended, and a resume takes the parked worker's port up again. */
type Forwards = {
  readonly open: (workerId: string, b: Bridge | null) => void;
  readonly drop: (workerId: string) => void;
};

export const forwardsOn = (): Forwards => {
  const byPort = new Map<number, Open>();
  const ports = new Map<string, number>();
  const listen = (b: Bridge): Open => {
    // Made again here: the last drop on this port took the directory with it, and the jail is bound to it.
    mkdirSync(b.dir, { recursive: true });
    const long = socketTooLong(b.socket);
    if (long !== '') log(`forward: :${String(b.port)} cannot be forwarded into the jail — ${long}`);
    const callers = new Set<Socket>();
    const server = createServer((caller) => {
      callers.add(caller);
      caller.on('close', () => callers.delete(caller));
      joined(caller, connect(b.socket));
    });
    server.on('error', (e) => { log(`forward: :${String(b.port)} is not forwarded into the jail — ${e.message}`); });
    server.listen(b.port, LOOPBACK);
    return { server, dir: b.dir, holders: new Set(), callers };
  };
  const drop = (workerId: string): void => {
    const port = ports.get(workerId);
    ports.delete(workerId);
    const open = port === undefined ? undefined : byPort.get(port);
    if (port === undefined || open === undefined) return;
    open.holders.delete(workerId);
    if (open.holders.size > 0) return;
    byPort.delete(port);
    for (const caller of open.callers) caller.destroy();
    // The directory goes with the last holder — unless the port was opened again before the close ended (a
    // rotation's next worker), whose directory it is by then.
    open.server.close(() => { if (!byPort.has(port)) rmSync(open.dir, { recursive: true, force: true }); });
  };
  return {
    open: (workerId, b) => {
      if (b === null) return;
      const open = byPort.get(b.port) ?? listen(b);
      byPort.set(b.port, open);
      open.holders.add(workerId);
      ports.set(workerId, b.port);
    },
    drop,
  };
};
