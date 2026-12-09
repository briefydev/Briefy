// Claude Code run plainly, headless — what a developer runs with nobody at the keyboard, and what E162's rival arms
// stand on (`evals/e162/arm-cli.ts`, `arm-ao.ts`): no Briefy between the line and the CLI. Flags read off
// `claude --help` (2.1.287, 2026-10-03): `-p`, `--output-format json`, `--permission-mode`, `--permission-prompts`,
// `--model`. The mode is the CLI's own `auto`, the one Agent Orchestrator runs its claude-code workers in (their
// transcripts say `"permissionMode":"auto"`), with nobody to answer a prompt (`--permission-prompts none`: anything
// that would ask is refused). The JSON result, proven on this machine, says how it ended (`subtype`, `is_error`), what
// it cost (`total_cost_usd`, and per model `modelUsage`), which models answered, and each permission refused
// (`permission_denials`): a prompt a person would have had to answer. The developer's own login and settings come
// with HOME; the env is the worker's scrubbed one, so nothing of the session that started the bench leaks in.
import { execFile } from 'node:child_process';
import { cliVersion } from '../providers/cli-bins.js';
import { readdir, readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { promisify } from 'node:util';
import { z } from 'zod';
import { recordOf } from '../core/schema.js';
import { claudeHome } from '../providers/login-homes.js';
import type { Usage } from '../providers/types.js';
import { projectKey } from './claude-memory.js';
import { workerEnv } from './env.js';
import { parseAssistant } from './session-log.js';
import { cliObserver, type CliObservation } from './print-observation.js';

/** The name Agent Orchestrator spawns this CLI's workers by (`ao spawn --harness`, 0.13.1). */
export const AO_HARNESS = 'claude-code';

/** What a tool says of one run of a line — the CLI here, and every arm of E162 (`evals/e162/arms.ts`). */
export type RunSaid = {
  /** The tool's own word that the work is done: here, the run ended on its own in success. */
  readonly done: boolean;
  /** Tokens and dollars as the tool itself reports them; null where it reports none — never estimated. Here, every
   *  token it moved (input, both cache halves, output), and none when it printed no result. */
  readonly tokens: number | null;
  readonly usd: number | null;
  /** How often the run stopped for a person: here, a permission refused for want of one. */
  readonly touches: number;
  /** The models that answered, as the tool's own log names them. */
  readonly models: readonly string[];
  readonly error: string;
  /** The run's last words, as the CLI printed them: what a chat answer is judged on (E165, task row 95). */
  readonly text?: string;
  readonly cliObservation?: CliObservation;
};

const run = promisify(execFile);
const OUTPUT_BYTES = 64_000_000;
const ERROR_CHARS = 200;

const resultSchema = z.object({
  subtype: z.string(),
  is_error: z.boolean(),
  result: z.string().default(''),
  total_cost_usd: z.number(),
  /** Per model, the whole session's: `usage` beside it is the last turn's alone — a run a background command's
   *  notification woke for a second turn said 84k there against 1.78M in its own log (2026-10-03). */
  modelUsage: z.record(z.string(), z.object({ inputTokens: z.number(), outputTokens: z.number(), cacheReadInputTokens: z.number(), cacheCreationInputTokens: z.number() })).default({}),
  permission_denials: z.array(z.unknown()).default([]),
});

/** A line to run: where, on which model, for how long — and `home`, a BRIEFY_HOME of its own for whatever of Briefy's the
 *  CLI runs there (a bench's snapshot of this repo), so none of it reaches the developer's own `~/.briefy` (task row 82). */
type PrintRun = {
  readonly cwd: string;
  readonly line: string;
  readonly model: string;
  readonly timeoutMs: number;
  readonly home?: string;
  /** Leave no session in the developer's own CLI home: a run nobody will resume (E165 asks eighteen questions). */
  readonly ephemeral?: true;
  /** Accounting-only observer for a bench; default output and CLI invocation stay unchanged. */
  readonly onUsage?: (usages: readonly Usage[]) => void;
  /** The effort to run at (`--effort`, read off the installed CLI's help, 2.1.325); unset, the CLI's own default. */
  readonly effort?: string;
  readonly permissionMode?: CliObservation['permissionMode'];
  readonly signal?: AbortSignal;
  readonly observe?: true;
};

const printArgs = (o: PrintRun): readonly string[] => {
  const format = o.observe === true ? ['--output-format', 'stream-json', '--verbose'] : ['--output-format', 'json'];
  return ['-p', o.line, ...format, '--permission-mode', o.permissionMode ?? 'auto', '--permission-prompts', 'none', ...(o.model === '' ? [] : ['--model', o.model]), ...(o.effort === undefined ? [] : ['--effort', o.effort]), ...(o.ephemeral === undefined ? [] : ['--no-session-persistence'])];
};
const resultLine = (line: string): boolean => z.object({ type: z.literal('result') }).safeParse(recordOf(line)).success;

/** The session's JSON, or why there is none: a run killed at its time limit prints nothing. */
const printed = async (o: PrintRun): Promise<{ readonly out: string; readonly error: string; readonly observation?: CliObservation }> => {
  const observer = o.observe === true ? cliObserver(o.permissionMode) : undefined;
  const call = run('claude', printArgs(o), { cwd: o.cwd, env: { ...workerEnv(), ...(o.home === undefined ? {} : { BRIEFY_HOME: o.home }) }, timeout: o.timeoutMs, maxBuffer: OUTPUT_BYTES, ...(o.signal === undefined ? {} : { signal: o.signal }) });
  let partial = '';
  call.child.stdout?.setEncoding('utf8');
  call.child.stdout?.on('data', (chunk: string | Buffer) => {
    if (observer === undefined) return;
    const lines = (partial + chunk.toString()).split('\n'); partial = lines.pop() ?? '';
    for (const line of lines) observer.hear(line, Date.now());
  });
  const observed = () => {
    if (observer === undefined) return {};
    if (partial !== '') observer.hear(partial, Date.now());
    return { observation: observer.finish(Date.now()) };
  };
  call.child.stdin?.end();
  try {
    return { out: (await call).stdout, error: '', ...observed() };
  } catch (e: unknown) {
    const said = z.object({ stdout: z.string().default(''), message: z.string().default('') }).safeParse(e);
    return { out: said.success ? said.data.stdout : '', error: said.success ? said.data.message.slice(0, ERROR_CHARS) : 'the CLI did not run', ...observed() };
  }
};

/** The line run to its end in `cwd`, and what its result says. */
export const printRun = async (o: PrintRun): Promise<RunSaid> => {
  const { out, error, observation } = await printed(o);
  const last = o.observe === true ? out.trim().split('\n').findLast(resultLine) ?? '' : out.trim();
  const parsed = resultSchema.safeParse(recordOf(last));
  const observed = observation === undefined ? {} : { cliObservation: observation };
  if (!parsed.success) return { done: false, tokens: null, usd: null, touches: 0, models: [], error: error === '' ? 'no result printed' : error, ...observed };
  const r = parsed.data;
  o.onUsage?.(Object.values(r.modelUsage).map((u) => ({ input: u.inputTokens, output: u.outputTokens, cacheRead: u.cacheReadInputTokens, cacheWrite: u.cacheCreationInputTokens })));
  const done = r.subtype === 'success' && !r.is_error;
  return {
    done,
    ...observed,
    tokens: Object.values(r.modelUsage).reduce((t, u) => t + u.inputTokens + u.outputTokens + u.cacheReadInputTokens + u.cacheCreationInputTokens, 0),
    usd: r.total_cost_usd,
    touches: r.permission_denials.length,
    models: Object.keys(r.modelUsage),
    error: done ? '' : `${r.subtype}: ${r.result.slice(0, ERROR_CHARS)}`,
    text: r.result,
  };
};

/** The models the CLI's own logs name for every session it ran in `cwd` (`~/.claude/projects/<its key>/*.jsonl`,
 *  `projectKey`), for a tool that runs it and reports none; `<synthetic>` is the CLI's, not a model. */
export const loggedModels = async (cwd: string): Promise<readonly string[]> => {
  const dir = join(claudeHome(), 'projects', projectKey(cwd));
  const logs = (await readdir(dir).catch(() => [])).filter((f) => f.endsWith('.jsonl'));
  const texts = await Promise.all(logs.map((f) => readFile(join(dir, f), 'utf8')));
  const models = texts.flatMap((text) => text.split('\n').flatMap((line) => parseAssistant(line)?.model ?? []));
  return [...new Set(models.filter((m) => m !== '' && !m.startsWith('<')))];
};

/** The version this CLI says of itself, or null where it says none: what a measured run records it ran on. */
export const printRunVersion = async (): Promise<string | null> => {
  const said = await cliVersion('claude');
  return said.ok ? said.value : null;
};
