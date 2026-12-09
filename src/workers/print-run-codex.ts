// Codex run plainly, headless — what a developer runs with nobody at the keyboard, and E165's plain arm on a Codex front
// (task row 95): `codex exec` in the folder, the folder's own AGENTS.md read as the CLI reads it, read-only, the
// developer's own login and config. Flags read off `codex exec --help` (0.160.0, 2026-10-08): `--skip-git-repo-check`,
// `--ephemeral` (no session kept in the developer's home), `-s read-only`, `-m`, `-o` (the last message, to a file).
// E162's writing run adds `-s workspace-write --json` (0.163.0, 2026-10-25: "Print events to stdout as JSONL").
// Effort: a bench may pin it (`-c model_reasoning_effort=…`, the form a room passes it in, `codex-room.ts`); with none
// the developer's CLI default applies. A writing run says which effort it ran at and how that is known: pinned, the
// startup banner where one is printed, else the developer's own config file, read and never written. A `--json` run
// prints no banner: every plain row of 2026-11-15 said "CLI default (not reported)" while that config said max and the
// worker it was compared with ran at medium.
import { execFile } from 'node:child_process';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { promisify } from 'node:util';
import { codexUsage } from '../providers/codex-thread.js';
import { z } from 'zod';
import { recordOf } from '../core/schema.js';
import { cliVersion, codexBinary } from '../providers/cli-bins.js';
import type { Usage } from '../providers/types.js';
import { codexHome } from '../providers/login-homes.js';
import { workerEnv } from './env.js';
import { tomlChosen } from './room-chosen.js';
import { codexReadDenials } from './codex-read-denials.js';

const OUTPUT_BYTES = 64_000_000;
const ERROR_CHARS = 200;

/** What one plain run said: its last message, or why there is none. */
export type CodexSaid = { readonly done: boolean; readonly text: string; readonly error: string; readonly tokens?: number | null; readonly models?: readonly string[]; readonly effort?: string; /** How `effort` is known. */ readonly effortFrom?: 'pinned' | 'banner' | 'config' };

const completed = z.object({
  type: z.literal('turn.completed'),
  usage: z.object({
    input_tokens: z.number(), cached_input_tokens: z.number(), output_tokens: z.number(),
    cache_write_input_tokens: z.number().default(0), reasoning_output_tokens: z.number().default(0),
  }),
});

/** Every completed turn, including turns before a failed exit. Cached input and reasoning are already included. */
export const codexRunUsage = (out: string, onUsage?: (usages: readonly Usage[]) => void): number | null => {
  const turns = out.split('\n').flatMap((line) => {
    const event = completed.safeParse(recordOf(line));
    return event.success ? [codexUsage(event.data.usage)] : [];
  });
  if (turns.length === 0) return null;
  onUsage?.(turns);
  return turns.reduce((n, u) => n + Math.max(u.input, u.cacheRead) + u.cacheWrite + u.output, 0);
};

type PrintOptions = { readonly cwd: string; readonly line: string; readonly model: string; readonly timeoutMs: number; readonly writing?: true; readonly home?: string; readonly readDenied?: readonly string[]; readonly onUsage?: (usages: readonly Usage[]) => void; /** The effort to run at; unset, the developer's CLI default. */ readonly effort?: string };

const bannerValue = (stderr: string, key: string): string | undefined => stderr.split('\n').find((line) => line.startsWith(key))?.slice(key.length).trim();

/** The effort the developer's own config names, where it names one: the file the CLI itself loads, in the home the
 *  run's scrubbed environment leaves it (`workerEnv` keeps HOME and drops a home named by a variable). */
const configuredEffort = async (): Promise<string | undefined> =>
  tomlChosen(await readFile(join(codexHome(workerEnv()), 'config.toml'), 'utf8').catch(() => '')).effort;

/** The config is read only where it can say something: a writing run with no effort pinned. */
const configuredFor = (o: PrintOptions): Promise<string | undefined> =>
  o.writing === true && o.effort === undefined ? configuredEffort() : Promise.resolve(undefined);

/** The effort a writing run ran at and how that is known; unknown stays the words the rows have always carried. */
const effortOf = (o: PrintOptions, stderr: string, configured: string | undefined): Pick<CodexSaid, 'effort' | 'effortFrom'> => {
  if (o.effort !== undefined) return { effort: o.effort, effortFrom: 'pinned' };
  const banner = bannerValue(stderr, 'reasoning effort:');
  if (banner !== undefined) return { effort: banner, effortFrom: 'banner' };
  return configured === undefined ? { effort: 'CLI default (not reported)' } : { effort: configured, effortFrom: 'config' };
};

const measured = (o: PrintOptions, out: string, stderr: string, configured?: string): Pick<CodexSaid, 'tokens' | 'models' | 'effort' | 'effortFrom'> => o.writing === true ? {
  tokens: codexRunUsage(out, o.onUsage),
  models: [bannerValue(stderr, 'model:') ?? (o.model || 'CLI default (not reported)')],
  ...effortOf(o, stderr, configured),
} : {};

const sandboxArgs = (o: PrintOptions): readonly string[] => o.readDenied === undefined ? ['-s', o.writing === true ? 'workspace-write' : 'read-only'] : ['--strict-config', ...codexReadDenials(o.readDenied)];
const argsOf = (o: PrintOptions, last: string): readonly string[] =>
  ['exec', '--skip-git-repo-check', '--ephemeral', ...sandboxArgs(o), ...(o.writing === true ? ['--json'] : []), ...(o.model === '' ? [] : ['-m', o.model]), ...(o.effort === undefined ? [] : ['-c', `model_reasoning_effort=${JSON.stringify(o.effort)}`]), '-o', last, o.line];

/** The line run to its end in `cwd` on `model` (the login's default where empty). */
export const codexPrintRun = async (o: PrintOptions): Promise<CodexSaid> => {
  const bin = codexBinary();
  if (!bin.ok) return { done: false, text: '', error: bin.error };
  const dir = await mkdtemp(join(tmpdir(), 'codex-said-'));
  const last = join(dir, 'last.txt');
  const configured = await configuredFor(o);
  let accounting = measured(o, '', '', configured);
  try {
    const call = promisify(execFile)(bin.value, argsOf(o, last), { cwd: o.cwd, env: { ...workerEnv(), ...(o.home === undefined ? {} : { BRIEFY_HOME: o.home }) }, timeout: o.timeoutMs, maxBuffer: OUTPUT_BYTES });
    call.child.stdin?.end();
    const { stdout, stderr } = await call;
    accounting = measured(o, stdout, stderr, configured);
    const text = (await readFile(last, 'utf8')).trim();
    return { done: text !== '', text, error: text === '' ? 'no answer printed' : '', ...accounting };
  } catch (e: unknown) {
    const said = z.object({ message: z.string().default(''), stdout: z.string().optional(), stderr: z.string().default('') }).safeParse(e);
    if (said.success && said.data.stdout !== undefined) accounting = measured(o, said.data.stdout, said.data.stderr, configured);
    return { done: false, text: '', error: said.success ? said.data.message.slice(0, ERROR_CHARS) : 'the CLI did not run', ...accounting };
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
};

/** The version this CLI says of itself, or null where it is not installed or says none. */
export const codexPrintVersion = async (): Promise<string | null> => {
  const bin = codexBinary();
  const said = bin.ok ? await cliVersion(bin.value) : bin;
  return said.ok ? said.value : null;
};
