// **Who answered a permission prompt**, as the CLI itself reports it. Its log names who decided only once the command is over.
// Its telemetry names it as the command starts, so a session with no sandbox reports to a listener of its own in this process.
// Of an event only the call and who decided it are read, and nothing leaves the machine.
import { createServer, type IncomingMessage } from 'node:http';
import { randomBytes, timingSafeEqual } from 'node:crypto';
import { z } from 'zod';
import { bodyOf } from '../browser/channel.js';
import { attempt, tryCatch } from '../core/result.js';
import { sleep } from '../core/time.js';
import { listenDoor } from './env.js';
import { telemetrySet, TELEMETRY_ON } from './claude-telemetry.js';
import type { CallAnswers, SessionReads } from './session-calls.js';

const HEADER = 'x-briefy-session';
const SECRET_BYTES = 32;
const BODY_LIMIT = 1_048_576;
const ANSWERED = 200;
const NOT_HERE = 404;
/** How often the CLI sends what it has, and how long a push waits for it: an answer comes as its command starts. */
const EVERY_MS = 100;
const WAIT_MS = 1000;
/** The calls whose answer is kept: only the last one asked about is ever read. */
const KEPT = 64;

const DECISION = 'tool_decision';
/** The user's own answer in the CLI's prompt: for this call, or for later ones too. A hook, a rule and a mode report others. */
const BY_USER: ReadonlySet<string> = new Set(['user_temporary', 'user_permanent']);

const attribute = z.object({ key: z.string(), value: z.object({ stringValue: z.string().optional() }) });
const report = z.object({ resourceLogs: z.array(z.object({ scopeLogs: z.array(z.object({ logRecords: z.array(z.object({ attributes: z.array(attribute) })) })) })) });
type Decided = { readonly id: string; readonly byUser: boolean };
const decisionsIn = (body: string): readonly Decided[] => {
  const raw = attempt((): unknown => JSON.parse(body)), read = raw.ok ? report.safeParse(raw.value) : null;
  if (read?.success !== true) return [];
  return read.data.resourceLogs.flatMap(({ scopeLogs }) => scopeLogs).flatMap(({ logRecords }) => logRecords).flatMap(({ attributes }) => {
    const said = (key: string): string | undefined => attributes.find((each) => each.key === key)?.value.stringValue, id = said('tool_use_id');
    return said('event.name') !== DECISION || id === undefined ? [] : [{ id, byUser: said('decision') === 'accept' && BY_USER.has(said('source') ?? '') }];
  });
};

/** The general names alone: where settings that Briefy cannot read name an endpoint, theirs is used in place of this one. */
const reportingTo = (port: number, secret: string): Readonly<Record<string, string>> => ({
  [TELEMETRY_ON]: '1', OTEL_LOGS_EXPORTER: 'otlp', OTEL_EXPORTER_OTLP_PROTOCOL: 'http/json', OTEL_LOGS_EXPORT_INTERVAL: String(EVERY_MS),
  OTEL_EXPORTER_OTLP_ENDPOINT: `http://127.0.0.1:${String(port)}`, OTEL_EXPORTER_OTLP_HEADERS: `${HEADER}=${secret}`,
});

const listening = async (): Promise<CallAnswers> => {
  const secret = randomBytes(SECRET_BYTES).toString('hex'), known = new Map<string, boolean>(), waiting = new Map<string, () => void>();
  const isSession = (req: IncomingMessage): boolean => {
    const said = Buffer.from(String(req.headers[HEADER] ?? '')), held = Buffer.from(secret);
    return req.method === 'POST' && said.length === held.length && timingSafeEqual(said, held);
  };
  const keep = ({ id, byUser }: Decided): void => {
    if (known.has(id)) return;
    known.set(id, byUser);
    for (const oldest of known.keys()) { if (known.size <= KEPT) break; known.delete(oldest); }
    waiting.get(id)?.();
  };
  const server = createServer((req, res) => {
    if (!isSession(req)) { res.writeHead(NOT_HERE).end(); return; }
    void bodyOf(req, BODY_LIMIT).then((body) => {
      decisionsIn(body).forEach(keep);
      res.writeHead(ANSWERED, { 'content-type': 'application/json' }).end('{}');
    });
  });
  server.unref();
  const port = await listenDoor(server);
  return {
    env: reportingTo(port, secret),
    byUser: async (id) => {
      if (!known.has(id)) {
        const { promise, resolve } = Promise.withResolvers<undefined>();
        waiting.set(id, () => { resolve(undefined); });
        await Promise.race([promise, sleep(WAIT_MS)]);
        waiting.delete(id);
      }
      return known.get(id) === true;
    },
    close: () => { server.close(); server.closeAllConnections(); },
  };
};

const EACH = 'so each push from this session is asked about on a card at this machine';
/** Telemetry that is set up already is left as it is. */
export const claudeAnswers: NonNullable<SessionReads['record']>['answers'] = async (variables) => {
  if (await telemetrySet(variables)) return { unheard: `this CLI’s telemetry is already set up and is left as it is, ${EACH}` };
  const heard = await tryCatch(listening);
  return heard.ok ? heard.value : { unheard: `Briefy could not listen for this CLI’s answers (${heard.error.message}), ${EACH}` };
};
