// `briefy browser …` (T3, T5, T33) and `briefy device …` (T22): the shell's way to the paired Chrome and to the
// phone. `browser pair` is the human line — the daemon holds the door, so the daemon is asked, started if it is
// not up, and its answer printed as `/browser pair` would print it in the room: what is on, or the one load
// step. `browser host` is the browser's, never a person's: the native messaging host the daemon registered
// (`clients/browser-host.ts`), run by the browser to hand the extension the key. `do "<goal>" [url|app]`,
// `check "<claim>" [url|app]` and `read <url|app>` are a worker's: run from inside a jail, where the daemon's
// socket is out of reach, the ask goes by file into the task's facts directory (`workers/browser-asks.ts`) and
// the answer line is printed when the daemon has it. `outside "<command>"` asks the same way for one command run outside
// the sandbox (`workers/outside.ts`), and exits 1 when it was refused or failed.
import { randomUUID } from 'node:crypto';
import { writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import type { Readable, Writable } from 'node:stream';
import { err, ok, tryCatch, type Result } from '../core/result.js';
import { objectIn } from '../core/json.js';
import type { Client } from '../ui/client.js';
import { ANSWERS_ENV, askThroughDir, FACTS_ENV, type BrowserAsk } from '../workers/browser-asks.js';
import { browserReplySchema, type BrowserReply } from '../workers/browser-schema.js';

const USAGE: Readonly<Record<BrowserAsk['hands'], string>> = {
  browser: 'usage: briefy browser pair — the extension\'s state and, when none is on, the one load step · briefy browser do "<goal>" [url] · check "<claim>" [url] · read <url> — from inside a task · act \'<JSON>\' controls the task page. Use act --stdio for several actions, one JSON line each. Open, click, type and select return page text and controls. Use "readAfter":false for only the receipt.',
  device: 'usage: briefy device do "<goal>" [app] · check "<claim>" [app] · read [app] — from inside a task; the app by its bundle id or package, else the one in front',
  outside: 'usage: briefy outside "<command>" — from inside a task: one command run outside the sandbox in the task’s folder, once the person allows it; only for a tool that refuses to run in the sandbox',
};
const notAWorker = (hands: BrowserAsk['hands']): string => hands === 'outside' ? 'briefy outside runs inside a task, where the daemon answers through the facts directory; in your own shell, run the command yourself' : `briefy ${hands} do runs inside a task, where the daemon answers through the facts directory; from the room, ask the front: “${hands === 'device' ? 'on the phone' : 'in the browser'}, …”`;

const ASK_KINDS: ReadonlySet<string> = new Set<BrowserAsk['kind']>(['do', 'check', 'read', 'act']);
const isKind = (word: string): word is BrowserAsk['kind'] => ASK_KINDS.has(word);

const actionAsk = (hands: BrowserAsk['hands'], text: string, url: string | undefined): BrowserAsk | null =>
  hands === 'browser' && text !== '' && url === undefined ? { hands, kind: 'act', text } : null;

/** `do "<goal>" [url|app]` and the other two, as an ask — or null for a line that is not one. A device read
 *  may name no app: the screen in front. */
const askOf = (hands: BrowserAsk['hands'], args: readonly string[]): BrowserAsk | null => {
  const [kind, text = '', url, ...rest] = args;
  if (kind === undefined || !isKind(kind) || rest.length > 0) return null;
  if (kind === 'act') return actionAsk(hands, text, url);
  if (text === '' && !(hands === 'device' && kind === 'read')) return null;
  return { hands, kind, text, ...(url === undefined ? {} : { url }) };
};

const pair = async (connect: () => Promise<Result<Client, string>>): Promise<Result<string, string>> => {
  const client = await connect();
  if (!client.ok) return err(`cannot reach the daemon: ${client.error}`);
  const answer = await client.value.call('browser.pair');
  client.value.close();
  if (!answer.ok) return answer;
  const { pairingResult } = await import('../core/rpc.js');
  const read = pairingResult.safeParse(answer.value);
  return read.success ? ok(read.data) : err('the daemon answered browser.pair with something that is not a line — it may be older than this client; `briefy restart`');
};

/** The signals a CLI stops a command it gave up on with: each takes the ask back before this process goes. */
const STOPS: readonly NodeJS.Signals[] = ['SIGINT', 'SIGTERM', 'SIGHUP'];

/** An inline MCP image becomes a file the CLI's own image tool can read inside its existing writable facts dir. */
const delivered = async (facts: string, reply: BrowserReply): Promise<Result<string, string>> => {
  const lines = reply.content.flatMap((part) => part.type === 'text' ? [part.text] : []);
  if (reply.isError === true) return err(lines.join('\n'));
  const saved = await tryCatch(async () => {
    for (const part of reply.content) {
      if (part.type !== 'image') continue;
      const path = join(facts, `screenshot-${randomUUID()}.${part.mimeType === 'image/jpeg' ? 'jpg' : 'png'}`);
      await writeFile(path, Buffer.from(part.data, 'base64'), { flag: 'wx', mode: 0o600 });
      lines.push(`Read this screenshot with your CLI's image tool before planning or checking the next action: ${path}`);
    }
  });
  return saved.ok ? ok(lines.join('\n')) : err(`screenshot could not be saved for this worker: ${saved.error.message}`);
};

/** Only direct-act replies are decoded here; the relay authenticates goal handoffs against their request. */
const actionReply = (facts: string, said: string): Promise<Result<string, string>> => {
  const reply = browserReplySchema.safeParse(objectIn(said));
  return reply.success ? delivered(facts, reply.data) : Promise.resolve(err('the daemon returned an unreadable browser act result; the action may have run — report this failure rather than repeat it'));
};

/** The worker's folders: where its asks go, and where they are answered. */
type TaskFolders = { readonly facts: string; readonly answers?: string };
const taskFolders = (hands: BrowserAsk['hands'], env: NodeJS.ProcessEnv): Result<TaskFolders, string> => {
  const facts = env[FACTS_ENV], answers = env[ANSWERS_ENV];
  return facts === undefined || facts === '' ? err(notAWorker(hands)) : ok({ facts, ...(answers === undefined ? {} : { answers }) });
};

/** Stop the active ask when the shell takes its command back, including between streamed actions. */
const untilStopped = async <T>(run: (signal: AbortSignal) => Promise<T>): Promise<T> => {
  const stop = new AbortController();
  const taken = (): void => {
    stop.abort();
  };
  for (const signal of STOPS) process.once(signal, taken);
  try {
    return await run(stop.signal);
  } finally {
    for (const signal of STOPS) process.off(signal, taken);
  }
};

/** Both shell forms publish once through the same task relay and decode the same checked reply; an outside run's
 *  reply is the same shape, so its failure exits 1. */
const relay = async ({ facts, answers }: TaskFolders, ask: BrowserAsk, signal: AbortSignal): Promise<Result<string, string>> => {
  const reply = await askThroughDir(facts, ask, { signal, ...(answers === undefined ? {} : { answers }), said: (line) => process.stderr.write(`${line}\n`), handoff: (value) => delivered(facts, value) });
  return reply.ok && (ask.kind === 'act' || ask.hands === 'outside') ? actionReply(facts, reply.value) : reply;
};

/** `briefy outside "<command>"`: the command whole, as one word. */
const outsideAsk = (args: readonly string[]): BrowserAsk | null => {
  const [command = '', ...rest] = args;
  return command.trim() === '' || rest.length > 0 ? null : { hands: 'outside', kind: 'do', text: command };
};

const asked = async (hands: BrowserAsk['hands'], args: readonly string[], env: NodeJS.ProcessEnv): Promise<Result<string, string>> => {
  const ask = hands === 'outside' ? outsideAsk(args) : askOf(hands, args);
  if (ask === null) return err(USAGE[hands]);
  const at = taskFolders(hands, env);
  return at.ok ? untilStopped((signal) => relay(at.value, ask, signal)) : at;
};

export const browserStdio = async (input: Readable, output: Writable, env: NodeJS.ProcessEnv = process.env): Promise<Result<void, string>> => {
  const at = taskFolders('browser', env);
  if (!at.ok) return at;
  const { streamActions } = await import('./browser-stdio.js');
  return untilStopped((signal) => streamActions(input, output, (text, active) => relay(at.value, { hands: 'browser', kind: 'act', text }, active), signal));
};

export const browserVerb = (args: readonly string[], connect: () => Promise<Result<Client, string>>, env: NodeJS.ProcessEnv = process.env): Promise<Result<string, string>> => (args[0] === 'pair' && args.length === 1 ? pair(connect) : asked('browser', args, env));

export const deviceVerb = (args: readonly string[], env: NodeJS.ProcessEnv = process.env): Promise<Result<string, string>> => asked('device', args, env);

export const outsideVerb = (args: readonly string[], env: NodeJS.ProcessEnv = process.env): Promise<Result<string, string>> => asked('outside', args, env);
