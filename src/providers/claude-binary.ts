// The installed CLI's persistent print protocol, shared by workers, chat and discovery.
import { spawn } from 'node:child_process';
import type { Options as SdkOptions, SpawnedProcess } from '@anthropic-ai/claude-agent-sdk';
import type { Readable } from 'node:stream';
import { isAbsolute } from 'node:path';
import { createInterface } from 'node:readline';
import { z } from 'zod';
import { withAbort } from '../core/abort.js';
import { PTY } from '../core/budgets.js';
import { CLIENT_APP } from '../workers/claude-home.js';
import { tooOld } from '../workers/room-cli.js';
import { cliVersion, onPathAsync } from './cli-bins.js';
import { ClaudeProtocol, type BinaryControls, type BinaryExit, type BinaryObserver, type BinaryProcess, type ProtocolCounts } from './claude-protocol.js';
import { watchedStart } from './claude-start.js';
import { lastUserContent, lastUserImages, type ChatRequest } from './types.js';

const DIAGNOSTIC_CHARS = 4096;
const CLOSED = 'The installed CLI chat is closed.';
/** **The oldest CLI the driver speaks to**: 2.1.310's recorded control family. A floor alone, as a room's
 *  (`room-cli.ts`) and Superset's chat (2.1.226 or newer, `acpCatalogue.ts`): the CLI updates itself, and the old
 *  `<2.2.0` ceiling would have stopped every plan chat and worker on its next minor until Briefy moved it (the owner,
 *  2026-10-29: "no user would like to do it by hand"). A newer CLI that answers differently fails at its initialize,
 *  before any turn, and the jail holds its commands either way. */
const OLDEST = '2.1.310';
/** A stable release as `--version` says it: digits by dot, none led by a zero. */
const STABLE = /^(?:0|[1-9]\d*)\.(?:0|[1-9]\d*)\.(?:0|[1-9]\d*)$/u;
/** A plan session runs on the plan: inherited key variables outrank the CLI's own login.
 *  Empty values are unset to the CLI (verified on 2.1.296); shared with the SDK plan path. */
export const ON_THE_PLAN: Readonly<Record<string, string>> = { ANTHROPIC_API_KEY: '', ANTHROPIC_AUTH_TOKEN: '', ...CLIENT_APP };
/** Why this version is not driven, or null: none read, not a stable release, or older than `OLDEST`. */
const refusedVersion = (version: string | null): string | null =>
  version === null || !STABLE.test(version) ? `could not read a release version from the installed claude (${version ?? 'it said none'}) — run \`claude update\`` : tooOld('claude', version, OLDEST, 'claude update');
const image = z.object({ mediaType: z.enum(['image/jpeg', 'image/png', 'image/webp']), data: z.base64().min(1) });
const driverInput = z.object({
  cwd: z.string().refine(isAbsolute, 'Installed CLI sessions need an absolute folder.'),
  resume: z.uuid({ error: 'Installed CLI resume needs a session UUID.' }).optional(),
});

/** A process-free seam: tests exercise the protocol without starting a logged-in CLI. */
type Transport = {
  readonly installed: () => Promise<string | null>;
  readonly version: (bin: string) => Promise<string | null>;
  readonly start: (bin: string, args: readonly string[], cwd: string, signal: AbortSignal) => BinaryProcess;
};
type DriverOptions = {
  readonly cwd: string; readonly binary?: string; readonly persist?: boolean; readonly controls?: BinaryControls;
  readonly resume?: string; readonly observer?: BinaryObserver;
  /** The shared catalog uses pickNewest's binary; chat and workers keep the installed PATH check. */
  readonly binarySource?: 'installed' | 'catalog';
};
/** Discovery, version checking and line adaptation stay shared with jailed worker spawns. */
const claudeBinaryTransport = (
  start: (bin: string, args: readonly string[], cwd: string, signal: AbortSignal) => SpawnedProcess & { readonly stderr?: Readable | null },
): Transport => ({
  installed: () => onPathAsync('claude'),
  version: async (bin) => { const v = await cliVersion(bin); return v.ok ? v.value : null; },
  start: (bin, args, cwd, signal) => {
    const child = start(bin, args, cwd, signal);
    let diagnostic = '';
    let failure = '';
    child.stderr?.on('data', (text: Buffer | string) => { diagnostic = (diagnostic + String(text)).slice(-DIAGNOSTIC_CHARS); });
    child.stdin.on('error', (cause) => { failure = cause.message; });
    const ended = new Promise<BinaryExit>((resolve) => {
      child.once('error', (cause) => { failure = cause.message; resolve({ code: null, error: failure }); });
      child.once('exit', (code) => { resolve({ code, error: failure || diagnostic.trim() }); });
    });
    const lines = createInterface({ input: child.stdout, crlfDelay: Infinity });
    return { lines, ended, send: (text) => { child.stdin.write(text); }, stop: () => {
      // Asked to end, so it ends the commands it left running too: killed outright, a server it started for the chat stayed up (2026-12-15).
      child.kill('SIGTERM');
      const hard = setTimeout(() => { child.kill('SIGKILL'); }, PTY.killGraceMs);
      void ended.then(() => { clearTimeout(hard); });
      lines.close();
    } };
  },
});

// Reuse the SDK plan override; the installed CLI keeps its own login and profile.
/** The installed CLI, started with `env` over the plan's environment as it starts: the prefix its commands run through. */
export const installedWith = (env: () => Readonly<Record<string, string>>): Transport => claudeBinaryTransport((bin, args, cwd, signal) =>
  spawn(bin, [...args], { cwd, env: { ...process.env, ...ON_THE_PLAN, ...env() }, stdio: ['pipe', 'pipe', 'pipe'], signal, killSignal: 'SIGKILL' }));
const installedTransport = installedWith(() => ({}));

/** Keep the worker's custom spawn, environment and command jail on the shared transport seam. */
export const claudeWorkerTransport = (options: Pick<SdkOptions, 'spawnClaudeCodeProcess' | 'env'>): Transport => claudeBinaryTransport((bin, args, cwd, signal) => {
  if (options.spawnClaudeCodeProcess === undefined) throw new Error('Worker sessions require their custom spawn.');
  return options.spawnClaudeCodeProcess({ command: bin, args: [...args], cwd, env: options.env ?? {}, signal });
});

/** Validate the production binary chat's user/image boundary before sending a turn. */
export const claudeUserRefusal = (req: ChatRequest): string | null => {
  if (!/^[a-zA-Z0-9][a-zA-Z0-9._:/-]*$/u.test(req.model)) return 'Installed CLI chat needs a model name.';
  if (req.messages.at(-1)?.role !== 'user' || (lastUserContent(req.messages).trim() === '' && lastUserImages(req.messages).length === 0)) return 'Installed CLI chat needs a nonempty user message.';
  if (lastUserImages(req.messages).some((i) => !image.safeParse(i).success)) return 'Installed CLI chat needs valid base64 JPEG or PNG images.';
  return null;
};
const installedBinary = async (o: Pick<DriverOptions, 'binary' | 'binarySource'>, transport: Transport): Promise<string> => {
  const bin = o.binarySource === 'catalog' ? o.binary ?? null : await transport.installed();
  if (bin === null) throw new Error('The installed claude binary is unavailable.');
  if (o.binary !== undefined && o.binary !== bin) throw new Error('The installed CLI changed; refresh its connection.');
  const refused = refusedVersion(await transport.version(bin));
  if (refused !== null) throw new Error(refused);
  return bin;
};

/** Shared installed-CLI lifetime. Workers supply their existing jailed spawn through the transport seam. */
export const claudeBinaryDriver = (
  o: DriverOptions,
  transport: Transport = installedTransport,
): {
  readonly open: (args: (session: string | null) => readonly string[], signal?: AbortSignal) => Promise<ClaudeProtocol>;
  readonly sessionId: () => string | null;
  readonly protocolStats: () => Readonly<ProtocolCounts>;
  readonly signal: AbortSignal;
  readonly close: () => Promise<void>;
} => {
  let session = o.resume ?? null;
  let live: ClaudeProtocol | null = null;
  let opening: Promise<ClaudeProtocol> | null = null;
  const shut = new AbortController();
  const counts: ProtocolCounts = { spawns: 0, sentBytes: 0, receivedBytes: 0 };
  const start = async (args: (id: string | null) => readonly string[], signal: AbortSignal): Promise<ClaudeProtocol> => {
    signal.throwIfAborted();
    driverInput.parse(o);
    if (live?.alive === true) return live;
    if (live !== null) await live.close();
    const bin = await withAbort(installedBinary(o, transport), signal);
    signal.throwIfAborted();
    if (o.persist === false) session = null;
    const begun = watchedStart(transport.start(bin, args(session), o.cwd, shut.signal));
    counts.spawns += 1;
    live = new ClaudeProtocol(begun.process, o.controls ?? {}, counts, { session: (id) => { session = id; }, ...(o.observer === undefined ? {} : { observer: o.observer }) });
    try { await withAbort(live.initialize(), signal); begun.started(); return live; }
    catch (cause) { await live.close(); throw begun.because(cause); }
  };
  return {
    open: (args, signal) => {
      const stop = signal === undefined ? shut.signal : AbortSignal.any([signal, shut.signal]);
      opening ??= start(args, stop).finally(() => { opening = null; });
      return opening;
    },
    sessionId: () => session,
    protocolStats: () => ({ ...counts }),
    signal: shut.signal,
    close: async () => {
      // Its end awaited before the abort, whose signal kills at once and leaves the CLI's own commands running.
      await live?.close();
      shut.abort(new Error(CLOSED));
    },
  };
};
