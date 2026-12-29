// The link's small words (the daemon's half of the pairing, `clients/browser.ts`): who may open a socket, what the
// port says to plain HTTP, a token minted, a message read, a span said, and the grace a reload is given.
import { randomBytes } from 'node:crypto';
import type { IncomingMessage, ServerResponse } from 'node:http';
import { fromExtension, readWire, TOKEN_BYTES, type FromExtension } from '../browser/protocol.js';

const NOT_FOUND = 404;
const MS_PER_S = 1000;
const JSON_TYPE = 'application/json';
/** Where the extension's own pages come from — the Chrome family's, Firefox's, Safari's: the socket admits nothing a
 *  web page opened. */
const EXTENSION_ORIGINS = ['chrome-extension://', 'moz-extension://', 'safari-web-extension://'];

export const newToken = (): string => randomBytes(TOKEN_BYTES).toString('hex');

/** The extension's pages, or a caller with no origin at all — a tool on this machine, the eval's own client. */
export const fromExtensionPage = (origin: string | undefined): boolean => origin === undefined || origin === '' || EXTENSION_ORIGINS.some((o) => origin.startsWith(o));

/** The port carries one thing over plain HTTP: nothing. Every door is a socket (T33 closed the pairing POST). */
export const onRequest = (_req: IncomingMessage, res: ServerResponse): void => {
  res.writeHead(NOT_FOUND, { 'content-type': JSON_TYPE }).end(JSON.stringify({ error: 'not a door' }));
};

export const parsed = (text: string): FromExtension | null => readWire(fromExtension, text);

/** A span as the log says it: `0.7 s`. */
export const seconds = (ms: number): string => `${(ms / MS_PER_S).toFixed(1)} s`;
/** How old the worker behind a peer is, as its hello said: a worker just started is a reload. */
export const workerAge = ({ started, woke }: { readonly started?: number | undefined; readonly woke?: string | undefined } = {}): string =>
  started === undefined ? '' : ` · its worker ${seconds(Date.now() - started)} old${woke === undefined ? '' : `, ${woke}`}`;
/** How long the live daemon lets a session gone say hello again and be a reload, not a disconnect
 *  (`BrowserDeps.graceMs`, 2026-09-24): a reload of the extension closes its worker's socket and the new worker
 *  says hello within a second. */
export const RELOAD_GRACE_MS = 1500;
