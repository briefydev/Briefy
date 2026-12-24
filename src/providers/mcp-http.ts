// The front's tools over MCP's streamable HTTP (2026-09-24), for a session that runs as a program of its own and
// cannot hold an in-process server: the Codex CLI. `claude-session.ts` hosts the same tools in its own process
// (`createSdkMcpServer`); a codex front had none at all — it answered "no browser tool is available", could not read
// the board or act on a task, and its one door was a spoken `delegate:` line (the owner's drive, 2026-09-24). Here
// the daemon listens on loopback at a path nobody can guess, answers `initialize`, `tools/list` and `tools/call`
// with plain JSON (the transport's JSON reply; no event stream is offered), and every call goes back into the
// front's own dispatcher — the same permission cards and the same bus rows as every other path.
//
// **The path is not the secret** (security pass, 2026-09-25): the URL rides on the codex process's command line,
// which any process of the user's reads through the kernel's process table — a jailed worker included, measured
// on macOS, where the jail cannot refuse it — and on Linux any account on the machine. Loopback is open to a
// worker, so the address alone called the front's tools. Every call now carries a token that never touches a
// command line or an environment: it waits in a file under Briefy's home, which no jail lets a worker read, and
// codex reads it through its headers helper on each connection.
import { textResult } from '../core/tool-text.js';
import { randomBytes, timingSafeEqual } from 'node:crypto';
import { rmSync } from 'node:fs';
import { createServer, type IncomingMessage, type ServerResponse } from 'node:http';
import { join } from 'node:path';
import { bodyOf } from '../browser/channel.js';
import { paths, TOKEN_FILES, writeOwnerOnly } from '../core/paths.js';
import { quoted } from '../core/shell.js';
import { listenLocal } from '../workers/env.js';
import { failed, mcpSession, RPC, type McpSession } from './mcp-rpc.js';
import type { Dispatch, ManagedTool } from './types.js';

const LOOPBACK = '127.0.0.1';
const PATH_BYTES = 16;
const TOKEN_BYTES = 32;
/** Not `authorization`: codex refuses that one from a helper as "a reserved header" (0.149.1, measured). */
const TOKEN_HEADER = 'x-briefy-token';
/** Where the tokens wait: under Briefy's home, and each file the owner's alone. */
const TOKENS_DIR = join(paths.home, TOKEN_FILES.tools);
const HTTP = { ok: 200, accepted: 202, notFound: 404, notAllowed: 405, bad: 400 } as const;
const JSON_TYPE = 'application/json';
const MAX_BODY = 8_000_000;

/** `headersHelper`: the command the client runs for the headers of every call — it prints the token's file. `port` and
 *  `file`: what a client run in Briefy's sandbox must reach there, the server's port and the token's file. */
export type McpHttp = { readonly url: string; readonly headersHelper: string; readonly port: number; readonly file: string; readonly close: () => Promise<void> };

const send = (res: ServerResponse, status: number, body?: unknown): void => {
  if (res.destroyed || res.writableEnded) return;
  res.writeHead(status, body === undefined ? {} : { 'content-type': JSON_TYPE });
  res.end(body === undefined ? undefined : JSON.stringify(body));
};

/** One POST: a request, a notification, or a batch of them (`mcp-rpc.ts`). */
const posted = async (session: McpSession, req: IncomingMessage, res: ServerResponse): Promise<void> => {
  const stop = new AbortController();
  const disconnected = (): void => { if (!res.writableFinished) stop.abort(); };
  res.once('close', disconnected);
  try {
    let parsed: unknown;
    try {
      parsed = JSON.parse(await bodyOf(req, MAX_BODY));
    } catch {
      send(res, HTTP.bad, failed(null, RPC.parse, 'not JSON'));
      return;
    }
    const reply = await session.reply(parsed, stop.signal);
    if (reply === null) send(res, HTTP.accepted);
    else send(res, HTTP.ok, reply);
  } finally {
    res.off('close', disconnected);
  }
};

/** Whether a request carries the token, compared in constant time. */
const carries = (req: IncomingMessage, token: Buffer): boolean => {
  const got = req.headers[TOKEN_HEADER];
  return typeof got === 'string' && got.length === token.length && timingSafeEqual(Buffer.from(got), token);
};

/** The server up on a free loopback port, at a path of its own; `url` and `headersHelper` are what the session is told. */
export const serveTools = async (tools: readonly ManagedTool[], dispatch: Dispatch): Promise<McpHttp> => {
  const id = randomBytes(PATH_BYTES).toString('hex');
  const path = `/mcp/${id}`;
  const token = randomBytes(TOKEN_BYTES).toString('hex');
  const file = join(TOKENS_DIR, `${id}.json`);
  await writeOwnerOnly(file, JSON.stringify({ [TOKEN_HEADER]: token }));
  const key = Buffer.from(token);
  const session = mcpSession({ tools, dispatch, name: 'briefy', eras: 'legacy', result: textResult });
  const server = createServer((req, res) => {
    if (req.url !== path || !carries(req, key)) {
      send(res, HTTP.notFound);
      return;
    }
    // No event stream is offered (GET), and there is no session to end (DELETE): the transport allows both answers.
    if (req.method !== 'POST') {
      send(res, HTTP.notAllowed);
      return;
    }
    posted(session, req, res).catch(() => { send(res, HTTP.bad, failed(null, RPC.params, 'bad request')); });
  });
  const port = await listenLocal(server, LOOPBACK).catch((e: unknown) => {
    rmSync(file, { force: true });
    throw e;
  });
  const close = (): Promise<void> => new Promise((done) => {
    session.close();
    rmSync(file, { force: true });
    server.close(() => { done(); });
    server.closeAllConnections();
  });
  return { url: `http://${LOOPBACK}:${String(port)}${path}`, headersHelper: `cat ${quoted(file)}`, port, file, close };
};
