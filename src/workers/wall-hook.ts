// **The jail's wall, answered over HTTP** (task row 106, 2026-10-09). Claude Code runs outside the jail so it reads its own
// login, and its file tools run in its own process: the wall they meet is Briefy's tool-call hook (`jail-calls.ts`). A
// command hook runs inside the jail, through the CLI's prefix, and is answered through a folder the jail writes — where a
// hijacked agent's own background command could write "allow" first. Claude Code's HTTP hook is sent by the CLI itself,
// outside the jail, and its answer comes back on the same connection ("send the event's JSON input as an HTTP POST request
// to a URL", code.claude.com/docs/en/hooks): nothing in the jail can answer it. It says the wall alone — deny, or nothing —
// beside the command hook that keeps the cards and the never-rules, and "precedence is deny > defer > ask > allow" when
// two PreToolUse hooks disagree, so a forged allow on the folder never outweighs it. One server for the daemon on its own
// loopback port; each room or terminal a path and a token of its own, for as long as it is open.
import { createServer, type IncomingMessage, type Server, type ServerResponse } from 'node:http';
import { randomBytes, randomUUID, timingSafeEqual } from 'node:crypto';
import { z } from 'zod';
import { PTY } from '../core/budgets.js';
import { attempt } from '../core/result.js';
import { bodyOf } from '../browser/channel.js';
import { doorAgain } from './env.js';
import { answerJson } from './hooks.js';
import { callAsked } from './jail-calls.js';
import type { JailRules } from './jail.js';

/** What one door holds: the lines its calls are held to, the folder its CLI works in, and its token. */
type Door = { readonly rules: JailRules; readonly cwd: string; readonly token: Buffer };

const doors = new Map<string, Door>();
let started: Promise<number> | null = null;
let port = 0;

const BODY_LIMIT = 1_048_576;
const TOKEN_BYTES = 32;
const ANSWERED = 200;
const NOT_HERE = 404;
const PATH = /^\/wall\/([0-9a-f-]{36})$/u;
const BEARER = 'Bearer ';

/** The call as the CLI sends it — the rest of its fields are the command hook's to read. */
const callShape = z.object({ tool_name: z.string(), tool_input: z.unknown() });

const denied = (reason: string): string => answerJson({ permissionDecision: 'deny', permissionDecisionReason: reason });

/** The wall's word on one call: deny with the jail's reason, or nothing — the command hook decides the rest. A call it
 *  cannot read is refused, never waved through: this hook is the wall. */
const verdict = async (door: Door, body: string): Promise<string> => {
  const raw = attempt((): unknown => JSON.parse(body));
  const call = raw.ok ? callShape.safeParse(raw.value) : null;
  if (call?.success !== true) return denied('the hook sent something briefy could not read');
  const wall = await callAsked(door, call.data.tool_name, call.data.tool_input);
  return wall === null ? '' : denied(wall);
};

/** The door a request names, if its token is that door's: compared in constant time. */
const doorOf = (req: IncomingMessage): Door | null => {
  const door = doors.get(PATH.exec(req.url ?? '')?.[1] ?? '');
  if (req.method !== 'POST' || door === undefined) return null;
  const said = Buffer.from((req.headers.authorization ?? '').slice(BEARER.length));
  return said.length === door.token.length && timingSafeEqual(said, door.token) ? door : null;
};

const answer = (req: IncomingMessage, res: ServerResponse): void => {
  const door = doorOf(req);
  if (door === null) {
    res.writeHead(NOT_HERE).end();
    return;
  }
  // Any failure on the way is a refusal: this hook is the wall, and a request left unanswered is no verdict.
  void bodyOf(req, BODY_LIMIT).then((body) => verdict(door, body)).catch(() => denied('briefy could not check this call')).then((said) => {
    res.writeHead(ANSWERED, { 'content-type': 'application/json' }).end(said);
  });
};

/** **The one server, listening** — at boot, beside the key forwarders, before any room or terminal opens. A refusal is
 *  its caller's to see until a freed door is its port: never kept for good (`env.ts doorAgain`). */
export const wallHookReady = (): Promise<number> => {
  if (started !== null) return started;
  const server: Server = createServer(answer);
  server.unref();
  const door = doorAgain(server);
  const bound = door.bound.then((given) => {
    port = given;
    started = Promise.resolve(given);
    return given;
  });
  started = door.first.then(() => bound);
  return started;
};

/** **A room's or a terminal's own door**: the HTTP hook its CLI is started with, and its close. Before the server listens
 *  — a test that never booted a daemon — there is none, and the command hook's own wall is all there is. */
export const wallHook = (o: { readonly rules: JailRules; readonly cwd: string }): { readonly hooks: readonly Readonly<Record<string, unknown>>[]; readonly close: () => void } => {
  if (port === 0) return { hooks: [], close: () => undefined };
  const id = randomUUID();
  const token = randomBytes(TOKEN_BYTES).toString('hex');
  doors.set(id, { rules: o.rules, cwd: o.cwd, token: Buffer.from(token) });
  return {
    hooks: [{ type: 'http', url: `http://127.0.0.1:${String(port)}/wall/${id}`, headers: { Authorization: `${BEARER}${token}` }, timeout: PTY.roomHookS }],
    close: () => {
      doors.delete(id);
    },
  };
};
