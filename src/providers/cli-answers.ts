// **One short question to the installed CLI, on its own login** (prove before ready, 2026-12-11): print mode, in the
// environment the chat's own CLI session runs in (`claude-binary.ts ON_THE_PLAN`), the binary unchanged, no token passed,
// stored or read here, never `--bare` (it skips the login). No tools, one turn, nothing kept.
import { spawn } from 'node:child_process';
import { z } from 'zod';
import { attempt, err, ok, type Result } from '../core/result.js';
import { claudeBill } from './claude-billed.js';
import { ON_THE_PLAN } from './claude-binary.js';
import { claudeSdkMessage } from './claude-messages.js';
import { onPathAsync } from './cli-bins.js';
import { failedUsage, lastUserContent, type Provider, type StreamEvent } from './types.js';
import { emptyTemp } from '../workers/own-temp.js';

/** What one print call ran: its exit code, what it printed, and how long it took. */
type Printed = { readonly code: number | null; readonly out: string; readonly err: string };
/** **The one spawn**: the binary as installed, in the chat's environment, in an empty folder, the prompt on its
 *  stdin; killed at `stop`. A seam, so a test runs no CLI. */
const printOnce = async (bin: string, args: readonly string[], prompt: string, stop: AbortSignal): Promise<Printed> => {
  const cwd = await emptyTemp();
  return new Promise((done) => {
    const child = spawn(bin, [...args], { cwd, env: { ...process.env, ...ON_THE_PLAN }, stdio: ['pipe', 'pipe', 'pipe'], signal: stop, killSignal: 'SIGKILL' });
    let [out, said] = ['', ''];
    child.stdout.on('data', (b: Buffer) => { out += String(b); });
    child.stderr.on('data', (b: Buffer) => { said += String(b); });
    child.once('error', (cause) => { done({ code: null, out, err: cause.message }); });
    child.once('close', (code) => { done({ code, out, err: said }); });
    child.stdin.on('error', () => undefined);
    child.stdin.end(prompt);
  });
};

/** How much of the CLI's own words a failed run keeps. */
const SAID_CHARS = 200;
/** The seams a test sets: where the CLI is, and the spawn. */
type Seams = { readonly find?: () => Promise<string | null>; readonly print?: typeof printOnce };

const said = z.object({ type: z.string().optional(), is_error: z.boolean().optional(), result: z.string().optional() });
/** What a print run answered, whole; or, failed, what it said — its own result line where it gave one ("Not logged in ·
 *  Please run /login"). Anything but a JSON line is read by its exit code and stderr alone. */
const answerOf = (p: Printed): Result<string, string> => {
  const json = attempt((): unknown => JSON.parse(p.out));
  const r = json.ok ? said.safeParse(json.value).data : undefined;
  if (p.code === 0 && r?.is_error !== true) return ok(r?.result ?? '');
  const words = (r?.result ?? p.err.trim()).slice(0, SAID_CHARS);
  return err(words === '' ? `the CLI ended ${String(p.code)}` : words);
};

/** One question: a short system prompt of the CLI's own (measured: about a third of the CLI's own prompt's cost), and the
 *  message on its stdin. */
type Question = { readonly system: string; readonly prompt: string };
const OK_QUESTION: Question = { system: 'Reply with the single word ok.', prompt: 'ok?' };

/** A print run's arguments. `stream-json`, as the SDK starts the CLI, says every message as it comes: its start names who
 *  pays, and each request its tokens. */
const argsOf = (model: string | null, system: string, format: 'json' | 'stream-json'): readonly string[] =>
  ['-p', ...(model === null ? [] : ['--model', model]), '--tools', '', '--max-turns', '1', '--no-session-persistence', '--output-format', format, ...(format === 'json' ? [] : ['--verbose']), '--system-prompt', system, '--setting-sources', 'user', '--strict-mcp-config'];
const whereIs = (o: Seams): Promise<string | null> => (o.find ?? (() => onPathAsync('claude')))();

/** **One question to the installed CLI on its own login**: its whole answer, or what the CLI said. */
export const cliSaid = async (model: string | null, q: Question, ms: number, o: Seams = {}): Promise<Result<string, string>> => {
  const bin = await whereIs(o);
  if (bin === null) return err('CLI not installed');
  return answerOf(await (o.print ?? printOnce)(bin, argsOf(model, q.system, 'json'), q.prompt, AbortSignal.timeout(ms)));
};

/** The messages a stream-json run printed, as the chat reads them; a line that is none books nothing. */
const messagesIn = (lines: readonly string[]): readonly ReturnType<typeof claudeSdkMessage>[] =>
  lines.flatMap((line) => { const m = attempt(() => claudeSdkMessage(JSON.parse(line))); return m.ok ? [m.value] : []; });
/** Its result line, read as `cliSaid` reads its one line: the words stand where the rest of it does not parse. */
const resultLine = (lines: readonly string[]): string => lines.findLast((line) => {
  const json = attempt((): unknown => JSON.parse(line));
  return json.ok && said.safeParse(json.value).data?.type === 'result';
}) ?? '';

/** **One question to the installed CLI as a call** (`answers.ts askedOn`): the same answer or words as `cliSaid`, and what it
 *  spent, judged as a chat turn is (`claude-billed.ts`): its tokens on a plan, the CLI's dollars on an API account or a
 *  plan's extra usage, and what a run cut off or refused after a request had spent. */
export const cliAsked = (model: string | null, system: string, o: Seams = {}): Provider => ({
  id: 'claude-session', toolMode: 'none', keepsHistory: false, close: () => Promise.resolve(),
  async *stream(req, signal): AsyncGenerator<StreamEvent> {
    const bin = await whereIs(o);
    if (bin === null) { yield { type: 'error', message: 'CLI not installed' }; return; }
    const bill = claudeBill({ resumed: false, told: new Set() });
    bill.begins({});
    const printed = await (o.print ?? printOnce)(bin, argsOf(model, system, 'stream-json'), lastUserContent(req.messages), signal ?? new AbortController().signal);
    const lines = printed.out.split('\n');
    for (const m of messagesIn(lines)) bill.hears(m);
    const answer = answerOf({ ...printed, out: resultLine(lines) }), turn = bill.spent('');
    const paid = turn.billed ? { billedUsd: turn.usd, billedSaid: bill.said() } : {};
    const cut = failedUsage(turn.usage);
    if (!answer.ok) { yield { type: 'error', message: answer.error, ...paid, ...(cut.usage === null ? {} : { usageObservation: cut }) }; return; }
    if (answer.value !== '') yield { type: 'delta', text: answer.value };
    // An answer always spent something: where no count was read, it is unknown, never a known zero.
    yield { type: 'done', usage: turn.usage, ...(cut.usage === null ? { usageKnown: false as const } : {}), finish: 'stop', providerTtftMs: null, ...paid };
  },
});

/** **One word from the installed CLI on its own login** (prove before ready): asked a question any model answers. How long
 *  the answer took, or what the CLI said — a signed-out CLI says "Not logged in" in 12 ms. */
export const cliAnswers = async (model: string | null, ms: number, o: Seams = {}): Promise<Result<number, string>> => {
  const started = Date.now();
  const answered = await cliSaid(model, OK_QUESTION, ms, o);
  return answered.ok ? ok(Date.now() - started) : answered;
};
