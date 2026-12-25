// **One short question to the installed CLI, on its own login** (prove before ready, 2026-12-11): print mode, in the
// environment the chat's own CLI session runs in (`claude-binary.ts ON_THE_PLAN`), the binary unchanged, no token passed,
// stored or read here, never `--bare` (it skips the login). No tools, one turn, nothing kept.
import { spawn } from 'node:child_process';
import { z } from 'zod';
import { attempt, err, ok, type Result } from '../core/result.js';
import { ON_THE_PLAN } from './claude-binary.js';
import { onPathAsync } from './cli-bins.js';
import { emptyTemp } from '../workers/own-temp.js';

/** What one print call ran: its exit code, what it printed, and how long it took. */
type Printed = { readonly code: number | null; readonly out: string; readonly err: string };
/** **The one spawn**: the binary as installed, in the chat's environment, in an empty folder, the prompt on its
 *  stdin; killed at `ms`. A seam, so a test runs no CLI. */
const printOnce = async (bin: string, args: readonly string[], prompt: string, ms: number): Promise<Printed> => {
  const cwd = await emptyTemp();
  return new Promise((done) => {
    const child = spawn(bin, [...args], { cwd, env: { ...process.env, ...ON_THE_PLAN }, stdio: ['pipe', 'pipe', 'pipe'], signal: AbortSignal.timeout(ms), killSignal: 'SIGKILL' });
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

const said = z.object({ is_error: z.boolean().optional(), result: z.string().optional() });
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

/** **One question to the installed CLI on its own login**: its whole answer, or what the CLI said. */
export const cliSaid = async (model: string | null, q: Question, ms: number, o: Seams = {}): Promise<Result<string, string>> => {
  const bin = await (o.find ?? (() => onPathAsync('claude')))();
  if (bin === null) return err('CLI not installed');
  return answerOf(await (o.print ?? printOnce)(bin, ['-p', ...(model === null ? [] : ['--model', model]), '--tools', '', '--max-turns', '1', '--no-session-persistence', '--output-format', 'json', '--system-prompt', q.system, '--setting-sources', 'user', '--strict-mcp-config'], q.prompt, ms));
};

/** **One word from the installed CLI on its own login** (prove before ready): asked a question any model answers. How long
 *  the answer took, or what the CLI said — a signed-out CLI says "Not logged in" in 12 ms. */
export const cliAnswers = async (model: string | null, ms: number, o: Seams = {}): Promise<Result<number, string>> => {
  const started = Date.now();
  const answered = await cliSaid(model, OK_QUESTION, ms, o);
  return answered.ok ? ok(Date.now() - started) : answered;
};
