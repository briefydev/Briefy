// The daemon's own door for the extension (T3): a loopback WebSocket server written to RFC 6455 by hand — the
// handshake, text frames up to sixteen megabytes, fragments, ping and pong, close — and the plain HTTP request
// on the same port that pairs. Our own rather than the `ws` package: R3 keeps the dependency list to the five
// that are named, and this runs the same under Bun as under node (1.35). Nothing here knows what a message
// means; `clients/browser.ts` does. Client frames are masked and the server's never are (§5.1); a binary frame,
// an unmasked one or a message past the ceiling closes the socket with the code the RFC gives for it, so the
// extension sees why rather than a silent drop.
import { createHash } from 'node:crypto';
import { createServer, type IncomingMessage, type ServerResponse } from 'node:http';
import type { Duplex } from 'node:stream';
import { err, ok, type Result } from '../core/result.js';
import { listenLocal } from '../workers/env.js';

/** RFC 6455 §1.3: what the accept key is hashed with. */
const GUID = '258EAFA5-E914-47DA-95CA-C5AB0DC85B11';
/** The largest text message taken (T3): a page's snapshot is well under it, and anything past it is not a message. */
const MB = 1_048_576;
const MAX_MB = 16;
const MAX_TEXT = MAX_MB * MB;
/** One line's pictures from a window of Briefy's on this machine, in base64 characters: one message of this socket,
 *  less a megabyte for the line's words and the JSON around them. A relayed line keeps the relay's own cap. */
export const LOCAL_PICTURE_CHARS = MAX_TEXT - MB;
/** §5.2: the opcodes; control frames have the high bit of the nibble set. */
const OP = { continuation: 0x0, text: 0x1, binary: 0x2, close: 0x8, ping: 0x9, pong: 0xa } as const;
const CONTROL = 0x8;
/** §7.4.1: the close codes a session ends with. */
export const CLOSE = { normal: 1000, protocol: 1002, unsupported: 1003, tooBig: 1009 } as const;
const FIN = 0x80;
const MASKED = 0x80;
const OP_BITS = 0x0f;
const LEN_BITS = 0x7f;
/** §5.2: a seven-bit length, or one of two words that say a wider one follows. */
const SHORT_MAX = 125;
const TWO_BYTE_LEN = 126;
const EIGHT_BYTE_LEN = 127;
const TWO = 2;
const EIGHT = 8;
const HEAD = 2;
const MASK_BYTES = 4;
const BYTE = 0xff;
const SHIFT = 8;
const WIDE_MAX = 0x10000;
const BAD_REQUEST = 400;
const FORBIDDEN = 403;

/** One session with the extension: what the link sends and hears on it, and where it came from. */
export type Peer = {
  /** The `Origin` the browser sent — `chrome-extension://<id>` for the extension, which is what the log says. */
  readonly origin: string;
  /** The door the upgrade came in by — the URL's path (T10): the extension's worker and its side panel are two
   *  sessions on the one port, and which is which is decided by where each knocked. */
  readonly path: string;
  readonly send: (text: string) => void;
  readonly close: (code?: number) => void;
  readonly onText: (l: (text: string) => void) => void;
  readonly onClose: (l: (end: PeerEnd) => void) => void;
};

/** How a session ended: which side closed it first and its close code (§7.4.1), null where the socket dropped with
 *  none. A frame this server refuses (`CLOSE`) reads `by: 'server'`, so a reader can tell it from the peer hanging up. */
export type PeerEnd = { readonly by: 'server' | 'peer'; readonly code: number | null };

export type ChannelOptions = {
  /** 0 asks the OS for a free one; the port actually bound comes back on the `Channel`. */
  readonly port: number;
  /** Whether an upgrade at this URL is let in: the door and the token are the caller's to check — in the URL, or in
   *  a header (the relay's daemon sends its bearer as one). */
  readonly admit: (url: URL, origin: string, header: (name: string) => string | null) => boolean;
  /** Where it listens: loopback, unless the caller says otherwise (`briefy relay` listens on the LAN). */
  readonly host?: string;
  readonly onPeer: (peer: Peer) => void;
  /** Every plain request on the port: the pairing POST, and whatever the caller answers to the rest. */
  readonly onRequest: (req: IncomingMessage, res: ServerResponse) => void;
};

export type Channel = { readonly port: number; readonly close: () => Promise<void> };

type Frame = { readonly fin: boolean; readonly op: number; readonly payload: Buffer; readonly used: number };

/** How long the payload is and where it starts, or null while the length itself is not all there. */
const lengthOf = (buf: Buffer): Result<{ readonly len: number; readonly at: number } | null, number> => {
  const short = (buf[1] ?? 0) & LEN_BITS;
  if (short < TWO_BYTE_LEN) return ok({ len: short, at: HEAD });
  const wide = short === TWO_BYTE_LEN ? TWO : EIGHT;
  if (buf.length < HEAD + wide) return ok(null);
  const len = wide === TWO ? buf.readUInt16BE(HEAD) : Number(buf.readBigUInt64BE(HEAD));
  return len > MAX_TEXT ? err(CLOSE.tooBig) : ok({ len, at: HEAD + wide });
};

const unmask = (buf: Buffer, at: number, len: number): Buffer => {
  const mask = buf.subarray(at, at + MASK_BYTES);
  const out = Buffer.allocUnsafe(len);
  for (let i = 0; i < len; i += 1) out[i] = (buf[at + MASK_BYTES + i] ?? 0) ^ (mask[i % MASK_BYTES] ?? 0);
  return out;
};

/** One frame off the front of `buf`, or null while it is not all there; a close code where the frame is one the
 *  server may not take — unmasked (§5.1), or past the ceiling (§7.4.1). */
const readFrame = (buf: Buffer): Result<Frame | null, number> => {
  if (buf.length < HEAD) return ok(null);
  const first = buf[0] ?? 0;
  if (((buf[1] ?? 0) & MASKED) === 0) return err(CLOSE.protocol);
  const size = lengthOf(buf);
  if (!size.ok) return size;
  if (size.value === null || buf.length < size.value.at + MASK_BYTES + size.value.len) return ok(null);
  const { len, at } = size.value;
  return ok({ fin: (first & FIN) !== 0, op: first & OP_BITS, payload: unmask(buf, at, len), used: at + MASK_BYTES + len });
};

const wideHead = (op: number, len: number): Buffer => {
  const head = Buffer.alloc(HEAD + EIGHT);
  head[0] = FIN | op;
  head[1] = EIGHT_BYTE_LEN;
  head.writeBigUInt64BE(BigInt(len), HEAD);
  return head;
};

/** A whole frame the server sends: never masked, always final (§5.2, §6.1). */
const frame = (op: number, payload: Buffer): Buffer => {
  const len = payload.length;
  const head = len <= SHORT_MAX ? Buffer.from([FIN | op, len]) : len < WIDE_MAX ? Buffer.from([FIN | op, TWO_BYTE_LEN, len >>> SHIFT, len & BYTE]) : wideHead(op, len);
  return Buffer.concat([head, payload]);
};

const closeFrame = (code: number): Buffer => {
  const payload = Buffer.alloc(TWO);
  payload.writeUInt16BE(code);
  return frame(OP.close, payload);
};

/** The socket after the handshake, read frame by frame. `head` is whatever arrived with the upgrade itself. */
const peerOf = (socket: Duplex, origin: string, path: string, head: Buffer): Peer => {
  let buf = head;
  let fragments: Buffer[] = [];
  let held = 0;
  let closed = false;
  let ended: PeerEnd | null = null;
  let onText: (text: string) => void = () => undefined;
  let onClose: (end: PeerEnd) => void = () => undefined;
  const shut = (code: number): void => {
    if (closed) return;
    closed = true;
    ended ??= { by: 'server', code };
    socket.write(closeFrame(code));
    socket.end();
  };
  /** A text frame, or a fragment of one (§5.4): the message is said once its last fragment is in. */
  const text = (f: Frame): void => {
    fragments.push(f.payload);
    held += f.payload.length;
    if (held > MAX_TEXT) {
      shut(CLOSE.tooBig);
      return;
    }
    if (!f.fin) return;
    const whole = Buffer.concat(fragments).toString('utf8');
    fragments = [];
    held = 0;
    onText(whole);
  };
  const control = (f: Frame): void => {
    if (f.op === OP.ping) socket.write(frame(OP.pong, f.payload));
    else if (f.op === OP.close) {
      const code = f.payload.length >= TWO ? f.payload.readUInt16BE(0) : null;
      ended ??= { by: 'peer', code };
      shut(code ?? CLOSE.normal);
    }
  };
  const take = (f: Frame): void => {
    if (f.op === OP.binary) shut(CLOSE.unsupported);
    else if ((f.op & CONTROL) !== 0) control(f);
    else text(f);
  };
  const drain = (): void => {
    for (;;) {
      if (closed) return;
      const f = readFrame(buf);
      if (!f.ok) {
        shut(f.error);
        return;
      }
      if (f.value === null) return;
      buf = buf.subarray(f.value.used);
      take(f.value);
    }
  };
  socket.on('data', (chunk: Buffer) => {
    buf = buf.length === 0 ? chunk : Buffer.concat([buf, chunk]);
    drain();
  });
  // The http server opens its sockets half-open, so a peer that hung up would leave this side open for ever:
  // the extension's `close()` and Chrome quitting both end here, and neither would have been heard.
  socket.on('end', () => {
    socket.end();
  });
  socket.on('close', () => {
    closed = true;
    onClose(ended ?? { by: 'peer', code: null });
  });
  socket.on('error', () => {
    socket.destroy();
  });
  drain();
  return {
    origin,
    path,
    send: (line) => {
      if (!closed) socket.write(frame(OP.text, Buffer.from(line, 'utf8')));
    },
    close: (code = CLOSE.normal) => {
      shut(code);
    },
    onText: (l) => {
      onText = l;
    },
    onClose: (l) => {
      onClose = l;
    },
  };
};

const acceptOf = (key: string): string => createHash('sha1').update(`${key}${GUID}`).digest('base64');

const refuse = (socket: Duplex, status: number, text: string): void => {
  socket.end(`HTTP/1.1 ${String(status)} ${text}\r\nConnection: close\r\nContent-Length: 0\r\n\r\n`);
};

/** A request's header by name, its first value where it came more than once. */
export const headerOf =
  (req: IncomingMessage) =>
  (name: string): string | null => {
    const v = req.headers[name.toLowerCase()];
    return typeof v === 'string' ? v : (v?.[0] ?? null);
  };

/** §4.2.2: the opening handshake, answered on the raw socket — node's http server hands an upgrade over whole. */
const upgrade = (o: ChannelOptions, req: IncomingMessage, socket: Duplex, head: Buffer): void => {
  const key = req.headers['sec-websocket-key'];
  const origin = req.headers.origin ?? '';
  if (req.headers.upgrade?.toLowerCase() !== 'websocket' || key === undefined) {
    refuse(socket, BAD_REQUEST, 'Bad Request');
    return;
  }
  const url = new URL(req.url ?? '/', 'http://127.0.0.1');
  if (!o.admit(url, origin, headerOf(req))) {
    refuse(socket, FORBIDDEN, 'Forbidden');
    return;
  }
  socket.write(['HTTP/1.1 101 Switching Protocols', 'Upgrade: websocket', 'Connection: Upgrade', `Sec-WebSocket-Accept: ${acceptOf(key)}`, '', ''].join('\r\n'));
  o.onPeer(peerOf(socket, origin, url.pathname, head));
};

/** The whole body of a plain request, or '' where it ran past `max` or the request broke: a pairing POST is a
 *  few bytes, and anything longer is not one. */
export const bodyOf = (req: IncomingMessage, max: number): Promise<string> =>
  new Promise((resolve) => {
    const chunks: Buffer[] = [];
    let size = 0;
    req.on('data', (chunk: Buffer) => {
      size += chunk.length;
      if (size <= max) chunks.push(chunk);
    });
    req.on('end', () => {
      resolve(size > max ? '' : Buffer.concat(chunks).toString('utf8'));
    });
    req.on('error', () => {
      resolve('');
    });
  });

/** The door, bound to loopback unless `host` says otherwise: what listens is what the extension in this machine's
 *  Chrome can reach, and no other machine can. `briefy relay` alone asks for the LAN. */
export const listenChannel = (o: ChannelOptions): Promise<Result<Channel, string>> =>
  new Promise((resolve) => {
    const server = createServer(o.onRequest);
    // An upgraded socket is the server's to count and nobody's to close: `closeAllConnections` reaches only the
    // ones its parser still holds, and `close` waits on every one — so a session still open (the side panel's,
    // T10) held the daemon's stop for ever. Every peer is kept here and ended with the door.
    const upgraded = new Set<Duplex>();
    server.on('upgrade', (req, socket, head) => {
      upgraded.add(socket);
      socket.once('close', () => {
        upgraded.delete(socket);
      });
      upgrade(o, req, socket, head);
    });
    const host = o.host ?? '127.0.0.1';
    const opened = (port: number): void => {
      resolve(
        ok({
          port,
          close: () =>
            new Promise<void>((done) => {
              server.closeAllConnections();
              for (const socket of upgraded) socket.destroy();
              server.close(() => {
                done();
              });
            }),
        }),
      );
    };
    const refused = (e: Error): void => {
      resolve(err(e.message));
    };
    // Asked for no port, the door takes one of Briefy's own (task row 103); a kept port is bound as it was kept.
    if (o.port === 0) {
      listenLocal(server, host).then(opened, refused);
      return;
    }
    server.once('error', refused);
    server.listen(o.port, host, () => {
      opened(o.port);
    });
  });

/** The door, for as long as its owner is there: one bound after the owner went is closed again. */
export const listenWhile = async (there: () => boolean, o: ChannelOptions): Promise<Result<Channel, string>> => {
  const bound = await listenChannel(o);
  if (there()) return bound;
  if (bound.ok) await bound.value.close();
  return err('the browser link is stopped');
};
