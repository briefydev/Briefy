// **The chat's judge on the person's own CLI** (the owner, 2026-12-01, option A): while own calls are on, Briefy has no
// model door of its own (`harness/goal-doors.ts OWN_CALLS_ROUTED`), so the judge of the chat's shell card
// (`tools/shell-judge.ts`) is one short print-mode call of the installed CLI, on its own login, in the same environment
// the chat's own CLI session runs in (`claude-binary.ts ON_THE_PLAN`): the binary unchanged, no token passed, stored or
// read here, never `--bare` (it skips the login). A small model, no tools, one turn, nothing kept, the prompt on stdin
// and the verdict as structured output. Anything but a clean verdict is an error, which the judge reads as unknown, and
// an unknown is the card.
import { spawn } from 'node:child_process';
import { tmpdir } from 'node:os';
import { z } from 'zod';
import { err, ok, type Result } from '../core/result.js';
import { tooOld } from '../workers/room-cli.js';
import { ON_THE_PLAN } from './claude-binary.js';
import { cliVersion, onPathAsync } from './cli-bins.js';

/** `--json-schema` and print mode's structured output are there from this release on. */
const OLDEST = '2.1.293';
/** The small model, by the CLI's own alias; where the CLI refuses it, its default once more. */
const SMALL = 'haiku';
const SCHEMA = JSON.stringify({ type: 'object', properties: { verdict: { type: 'string', enum: ['ordinary', 'sensitive', 'unknown'] } }, required: ['verdict'], additionalProperties: false });

/** What one print call ran: its exit code, what it printed, and how long it took. */
export type Printed = { readonly code: number | null; readonly out: string; readonly err: string };
/** What the judge's call spent, for the turn's record. */
export type JudgeSpent = { readonly input: number; readonly output: number; readonly cacheRead: number; readonly cacheWrite: number; readonly ms: number };

/** The flags of one judge call: print mode, the small model (or the CLI's default), no tools, one turn, nothing kept. */
export const judgeArgs = (model: string | null, system: string): readonly string[] => [
  '-p', ...(model === null ? [] : ['--model', model]), '--tools', '', '--max-turns', '1', '--no-session-persistence',
  '--output-format', 'json', '--json-schema', SCHEMA, '--system-prompt', system, '--setting-sources', 'user', '--strict-mcp-config',
];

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

const num = z.number().catch(0);
const answer = z.object({
  is_error: z.boolean().optional(),
  structured_output: z.object({ verdict: z.enum(['ordinary', 'sensitive', 'unknown']) }).optional(),
  duration_ms: num.optional(),
  usage: z.object({ input_tokens: num, output_tokens: num, cache_read_input_tokens: num.optional(), cache_creation_input_tokens: num.optional() }).optional(),
});

/** How much of the CLI's own words a failed run keeps. */
const SAID_CHARS = 200;
const parsedOf = (out: string): z.infer<typeof answer> | null => {
  try { const r = answer.safeParse(JSON.parse(out)); return r.success ? r.data : null; } catch { return null; }
};
const spentOf = (a: z.infer<typeof answer> | null): JudgeSpent | null => {
  const u = a?.usage;
  return u === undefined ? null : { input: u.input_tokens, output: u.output_tokens, cacheRead: u.cache_read_input_tokens ?? 0, cacheWrite: u.cache_creation_input_tokens ?? 0, ms: a?.duration_ms ?? 0 };
};

/** The verdict a clean run gave, and what it spent; an error for anything else. */
const verdictIn = (p: Printed): { readonly verdict: Result<string, string>; readonly spent: JudgeSpent | null } => {
  const a = parsedOf(p.out);
  const spent = spentOf(a);
  if (p.code !== 0) return { verdict: err(`the judge's CLI ended ${String(p.code)}: ${p.err.trim().slice(0, SAID_CHARS)}`), spent };
  const verdict = a?.is_error === true ? undefined : a?.structured_output?.verdict;
  return { verdict: verdict === undefined ? err('the judge gave no verdict') : ok(verdict), spent };
};

/** A refusal of the model alias, which the CLI's default answers instead. */
const MODEL_REFUSED = /model/iu;

/** **The judge's door on the installed CLI**: the policy as its system prompt, the question on stdin, answered with the
 *  verdict word within `ms` in all, or an error — no CLI, one too old, a failed run, no verdict. `spent` is what the last
 *  call cost. A refused model alias is asked once more only while time is left. */
/** The seams a test sets: where the CLI is, its version, and the spawn. */
type Seams = { readonly find?: () => Promise<string | null>; readonly version?: (bin: string) => Promise<Result<string, string>>; readonly print?: typeof printOnce };
export type CliAsk = { readonly system: string; readonly prompt: string; readonly ms: number };

const said = z.object({ is_error: z.boolean().optional(), result: z.string().optional() });
/** What a failed print run said — its own result line where it gave one ("Not logged in · Please run /login") — or
 *  null for a clean answer. */
const failedWords = (p: Printed): string | null => {
  const r = (() => { try { return said.safeParse(JSON.parse(p.out)).data; } catch { return undefined; } })();
  if (p.code === 0 && r?.is_error !== true) return null;
  const words = (r?.result ?? p.err.trim()).slice(0, SAID_CHARS);
  return words === '' ? `the CLI ended ${String(p.code)}` : words;
};
/** **One word from the installed CLI on its own login** (prove before ready, 2026-12-11): the judge's door, asked a
 *  question any model answers, with a short system prompt of its own (measured: about a third of the CLI's own prompt's
 *  cost). How long the answer took, or what the CLI said — a signed-out CLI says "Not logged in" in 12 ms. */
export const cliAnswers = async (model: string | null, ms: number, o: Pick<Seams, 'find' | 'print'> = {}): Promise<Result<number, string>> => {
  const bin = await (o.find ?? (() => onPathAsync('claude')))();
  if (bin === null) return err('CLI not installed');
  const started = Date.now();
  const p = await (o.print ?? printOnce)(bin, ['-p', ...(model === null ? [] : ['--model', model]), '--tools', '', '--max-turns', '1', '--no-session-persistence', '--output-format', 'json', '--system-prompt', 'Reply with the single word ok.', '--setting-sources', 'user', '--strict-mcp-config'], 'ok?', ms);
  const failed = failedWords(p);
  return failed === null ? ok(Date.now() - started) : err(failed);
};
export const cliJudge = (o: Seams = {}): { readonly ask: (q: CliAsk) => Promise<Result<string, string>>; readonly spent: () => JudgeSpent | null } => {
  let spent: JudgeSpent | null = null;
  const print = o.print ?? printOnce;
  const ask = async ({ system, prompt, ms }: CliAsk): Promise<Result<string, string>> => {
    const until = Date.now() + ms;
    const bin = await (o.find ?? (() => onPathAsync('claude')))();
    if (bin === null) return err('no installed CLI to judge with');
    const version = await (o.version ?? cliVersion)(bin);
    const old = version.ok ? tooOld('claude', version.value, OLDEST, 'claude update') : version.error;
    if (old !== null) return err(old);
    const first = verdictIn(await print(bin, judgeArgs(SMALL, system), prompt, Math.max(0, until - Date.now())));
    const left = until - Date.now();
    const again = !first.verdict.ok && MODEL_REFUSED.test(first.verdict.error) && left > 0;
    const last = again ? verdictIn(await print(bin, judgeArgs(null, system), prompt, left)) : first;
    spent = last.spent;
    return last.verdict;
  };
  return { ask, spent: () => spent };
};
