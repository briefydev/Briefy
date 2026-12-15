// **One short question to the installed CLI, on its own login** (prove before ready, 2026-12-11): print mode, in the
// environment the chat's own CLI session runs in (`claude-binary.ts ON_THE_PLAN`), the binary unchanged, no token passed,
// stored or read here, never `--bare` (it skips the login). No tools, one turn, nothing kept.
import { spawn } from 'node:child_process';
import { tmpdir } from 'node:os';
import { z } from 'zod';
import { err, ok, type Result } from '../core/result.js';
import { ON_THE_PLAN } from './claude-binary.js';
import { onPathAsync } from './cli-bins.js';

/** What one print call ran: its exit code, what it printed, and how long it took. */
export type Printed = { readonly code: number | null; readonly out: string; readonly err: string };
/** **The one spawn**: the binary as installed, in the chat's environment, in a folder of no project, the prompt on its
 *  stdin; killed at `ms`. A seam, so a test runs no CLI. */
const printOnce = (bin: string, args: readonly string[], prompt: string, ms: number): Promise<Printed> =>
  new Promise((done) => {
    const child = spawn(bin, [...args], { cwd: tmpdir(), env: { ...process.env, ...ON_THE_PLAN }, stdio: ['pipe', 'pipe', 'pipe'], signal: AbortSignal.timeout(ms), killSignal: 'SIGKILL' });
    let [out, said] = ['', ''];
    child.stdout.on('data', (b: Buffer) => { out += String(b); });
    child.stderr.on('data', (b: Buffer) => { said += String(b); });
    child.once('error', (cause) => { done({ code: null, out, err: cause.message }); });
    child.once('close', (code) => { done({ code, out, err: said }); });
    child.stdin.on('error', () => undefined);
    child.stdin.end(prompt);
  });

/** How much of the CLI's own words a failed run keeps. */
const SAID_CHARS = 200;
/** The seams a test sets: where the CLI is, and the spawn. */
type Seams = { readonly find?: () => Promise<string | null>; readonly print?: typeof printOnce };

const said = z.object({ is_error: z.boolean().optional(), result: z.string().optional() });
/** What a failed print run said — its own result line where it gave one ("Not logged in · Please run /login") — or
 *  null for a clean answer. */
const failedWords = (p: Printed): string | null => {
  const r = (() => { try { return said.safeParse(JSON.parse(p.out)).data; } catch { return undefined; } })();
  if (p.code === 0 && r?.is_error !== true) return null;
  const words = (r?.result ?? p.err.trim()).slice(0, SAID_CHARS);
  return words === '' ? `the CLI ended ${String(p.code)}` : words;
};
/** **One word from the installed CLI on its own login** (prove before ready, 2026-12-11): asked a
 *  question any model answers, with a short system prompt of its own (measured: about a third of the CLI's own prompt's
 *  cost). How long the answer took, or what the CLI said — a signed-out CLI says "Not logged in" in 12 ms. */
export const cliAnswers = async (model: string | null, ms: number, o: Seams = {}): Promise<Result<number, string>> => {
  const bin = await (o.find ?? (() => onPathAsync('claude')))();
  if (bin === null) return err('CLI not installed');
  const started = Date.now();
  const p = await (o.print ?? printOnce)(bin, ['-p', ...(model === null ? [] : ['--model', model]), '--tools', '', '--max-turns', '1', '--no-session-persistence', '--output-format', 'json', '--system-prompt', 'Reply with the single word ok.', '--setting-sources', 'user', '--strict-mcp-config'], 'ok?', ms);
  const failed = failedWords(p);
  return failed === null ? ok(Date.now() - started) : err(failed);
};
