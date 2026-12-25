// The native owner's tools run in this task's existing jail, or with none where the task's worker has none (`SpawnOptions.asYou`).
// Only the exec-server wire crosses the private bridge.
import { spawn } from 'node:child_process';
import { createInterface } from 'node:readline';
import { randomBytes, timingSafeEqual } from 'node:crypto';
import { join } from 'node:path';
import { stringify } from 'smol-toml';
import { listenChannel, type Peer, type PeerEnd } from '../browser/channel.js';
import { attempt, err, ok, tryCatch, type Result } from '../core/result.js';
import { stopProcess } from './pty.js';
import { executorHealth } from './native-health.js';
import { writeNativeFile } from '../providers/native-files.js';
import { contextForCodex } from './context-servers.js';
import { spawnEnv } from './env.js';
import { startedOnce } from './open-env.js';
import type { SpawnOptions } from './adapter.js';
import { killGroup } from '../core/shell.js';
import { log } from '../core/log.js';
import { NATIVE_REFUSED } from '../core/words.js';

export type ExecutorCloser = 'authority-revoked' | 'caller' | 'health-timeout' | 'bridge-disconnected' | 'startup-failed' | 'environment-add-failed' | 'thread-open-failed' | 'lease-retired' | 'owner-ended' | 'interrupt-timeout' | 'turn-start-failed';
export type ExecutorExit = {
  readonly code: number | null;
  readonly signal: NodeJS.Signals | null;
  readonly closedBy: ExecutorCloser | 'external';
  readonly error: string | null;
  readonly stdout: string;
  readonly stderr: string;
  readonly outputComplete: boolean;
  /** How the owner's bridge session ended, where it did: `bridge-disconnected` alone cannot tell the owner hanging up
   *  from this side refusing a frame (`channel.ts` CLOSE: binary, oversize, unmasked). */
  readonly bridge?: PeerEnd;
  /** On `health-timeout`: how long before the missed reply the executor last wrote anything, null for never. A small
   *  number is an executor still working when its health reply came late, not a frozen one. */
  readonly quietMs?: number | null;
};
export type NativeExecutor = {
  readonly url: string;
  readonly token: string;
  readonly alive: () => boolean;
  readonly gone: Promise<ExecutorExit>;
  readonly close: (who?: ExecutorCloser) => Promise<void>;
};
/** Revocation is an expected policy refusal, even when a vendor startup call reports only a transport error. */
export const executorAuthorityRefusal = (exit: ExecutorExit): string | null => {
  if (exit.closedBy !== 'authority-revoked') return null;
  const why = exit.error?.startsWith(NATIVE_REFUSED.authority) === true ? exit.error : `${NATIVE_REFUSED.authority} ${exit.error ?? 'The current policy cannot be enforced.'}`;
  return `${why}\nExecutor exit: ${JSON.stringify(exit)}`;
};
const CAPABILITY_BYTES = 32;
const FORBIDDEN = 403;
const OUTPUT_KEPT = 4096;
const OUTPUT_LINES = 8;
const DRAIN_MS = 300;
const tail = (text: string): string => text.slice(-OUTPUT_KEPT).split('\n').slice(-OUTPUT_LINES).join('\n');
const same = (a: string, b: string): boolean => {
  const left = Buffer.from(a), right = Buffer.from(b);
  return left.length === right.length && timingSafeEqual(left, right);
};

/** Check every frame without interpreting vendor protocol or shell text. Exceptions are lost authority. */
const authorityOf = (o: SpawnOptions): Result<void, string> => {
  const checked = attempt(() => o.sessionAuthority?.());
  if (!checked.ok) return err(`${NATIVE_REFUSED.authority} The current policy reader failed.`);
  if (checked.value === undefined) return err(`${NATIVE_REFUSED.authority} The current policy reader is unavailable.`);
  return checked.value.ok ? checked.value : err(checked.value.error.startsWith(NATIVE_REFUSED.authority) ? checked.value.error : `${NATIVE_REFUSED.authority} ${checked.value.error}`);
};

/** What its commands run with beside the worker's environment, let go as the executor ends. */
const ownEnvOf = ({ asYou }: SpawnOptions): Pick<ReturnType<typeof startedOnce>, 'env' | 'done'> =>
  (asYou === undefined ? { env: () => Promise.resolve({}), done: () => Promise.resolve() } : startedOnce((over) => asYou.start(over)));

const executorProcess = (o: SpawnOptions, bin: string, o2: { readonly env: Readonly<Record<string, string>>; readonly fence: number | undefined }) => {
  const wrapped = o.jail.wrapWorker(bin, ['exec-server', '--listen', 'stdio']);
  const child = spawn(wrapped.file, [...wrapped.args], { cwd: o.cwd, env: { ...o2.env }, detached: true, stdio: ['pipe', 'pipe', 'pipe', o2.fence ?? 'ignore'] });
  const input = child.stdin, output = child.stdout, errors = child.stderr;
  if (input === null || output === null || errors === null) { child.on('error', () => undefined); child.kill('SIGKILL'); return err('Briefy could not open the native executor pipes. Restart Briefy and retry.'); }
  return ok({ child, input, output, errors });
};

const prepareExecutor = async (o: SpawnOptions, bin: string, { own, fence }: { readonly own: ReturnType<typeof ownEnvOf>; readonly fence: number | undefined }) => {
  // No jail is for the worker the pool started with none, never for a machine whose jail is switched off.
  if ((o.jail.backend === 'off' && o.asYou === undefined) || o.vendorHome === null) return err('Briefy’s own Codex login needs an active jail and a private worker home. Enable the jail and retry.');
  const admitted = authorityOf(o);
  if (!admitted.ok) return admitted;
  const home = o.vendorHome;
  const config = await tryCatch(() => writeNativeFile(join(home, 'config.toml'), stringify({ features: { hooks: false, plugins: false, apps: false, code_mode_host: false }, notify: [], mcp_servers: contextForCodex(o.context ?? []) })));
  if (!config.ok) return err(`Briefy cannot prepare this native worker’s config: ${config.error.message}`);
  const base = spawnEnv(o), asks = await tryCatch(() => own.env(base));
  if (!asks.ok) return err(`Briefy cannot prepare this native worker’s commands: ${asks.error.message}`);
  // Preparing config yields: authority may have changed while the file was being written.
  const current = authorityOf(o);
  if (!current.ok) return current;
  return executorProcess(o, bin, { env: { ...base, ...asks.value, CODEX_HOME: home }, fence });
};

export const nativeExecutor = async (o: SpawnOptions, bin: string, fence?: number): Promise<Result<NativeExecutor, string>> => {
  const own = ownEnvOf(o), started = await prepareExecutor(o, bin, { own, fence });
  if (!started.ok) { await own.done(); return started; }
  const { child, input, output, errors } = started.value;
  let dead = false;
  let cleanupError: Error | null = null;
  let finish: (exit: ExecutorExit) => void = () => undefined;
  const ended = new Promise<ExecutorExit>((resolve) => { finish = resolve; });
  let closedBy: ExecutorExit['closedBy'] | null = null;
  const closingAs = (who: ExecutorCloser): void => { closedBy ??= who; };
  let code: number | null = null, signal: NodeJS.Signals | null = null;
  let error: string | null = null, stdout = '', stderr = '';
  let pipesClosed = false, reaped = false, recorded = false;
  let bridged: PeerEnd | null = null;
  let wrote: number | null = null, quiet: number | null | undefined;
  let drain: ReturnType<typeof setTimeout> | undefined;
  const record = (): void => {
    if (recorded) return;
    recorded = true; clearTimeout(drain); void own.done();
    const exit: ExecutorExit = { code, signal, closedBy: closedBy ?? 'external', error, stdout: tail(stdout), stderr: tail(stderr), outputComplete: pipesClosed, ...(bridged === null ? {} : { bridge: bridged }), ...(quiet === undefined ? {} : { quietMs: quiet }) };
    log(`native executor ended ${JSON.stringify({ workerId: o.workerId, cwd: o.cwd, pid: child.pid ?? null, ...exit })}`);
    const reported = attempt(() => { o.onExecutorExit?.(exit); });
    if (!reported.ok) log(`native executor evidence delivery failed ${JSON.stringify({ workerId: o.workerId, error: reported.error.message })}`);
    finish(exit);
  };
  output.setEncoding('utf8');
  errors.setEncoding('utf8');
  const keepOutput = (chunk: string): void => { wrote = Date.now(); stdout = (stdout + chunk).slice(-OUTPUT_KEPT); };
  const keepErrors = (chunk: string): void => { stderr = (stderr + chunk).slice(-OUTPUT_KEPT); };
  output.on('data', keepOutput);
  errors.on('data', keepErrors);
  const peers = new Set<Peer>();
  let shutting: ((who: ExecutorCloser) => Promise<void>) | null = null;
  const health = executorHealth({ send: (line) => { input.write(`${line}\n`); }, failed: () => { quiet ??= wrote === null ? null : Date.now() - wrote; closedBy ??= 'health-timeout'; dead = true; void shutting?.('health-timeout').catch(() => undefined); } });
  const lost = (): void => {
    if (reaped) return;
    health.close(); dead = true; reaped = true;
    for (const peer of peers) peer.close();
    if (pipesClosed) record();
    else drain = setTimeout(record, DRAIN_MS);
  };
  child.once('close', () => { pipesClosed = true; if (reaped) record(); });
  child.once('exit', (exitCode, exitSignal) => {
    code = exitCode; signal = exitSignal ?? null; closedBy ??= 'external';
    dead = true;
    void tryCatch(() => killGroup(child, 'SIGKILL')).then((killed) => {
      if (!killed.ok) cleanupError = killed.error;
      lost();
    });
  });
  child.once('error', (cause) => { error = cause.message; closedBy ??= 'external'; lost(); });
  input.on('error', (cause) => { error = cause.message; dead = true; for (const peer of peers) peer.close(); });
  const token = randomBytes(CAPABILITY_BYTES).toString('hex');
  const bridge = await listenChannel({
    port: 0,
    admit: (_url, _origin, header) => !dead && same(header('authorization') ?? '', `Bearer ${token}`),
    onRequest: (_req, res) => { res.writeHead(FORBIDDEN); res.end('private executor'); },
    onPeer: (peer) => {
      // A native owner has one connection. A second peer cannot inject work into the same executor.
      if (peers.size > 0) { peer.close(); return; }
      peers.add(peer);
      health.start();
      peer.onText((line) => {
        if (dead) return;
        const current = authorityOf(o);
        if (current.ok) { input.write(`${line}\n`); return; }
        // Revoke synchronously: further frames, even in the same input chunk, cannot reach stdin.
        error = current.error; closedBy ??= 'authority-revoked'; dead = true;
        health.close();
        peer.close();
        void shutting?.('authority-revoked').catch(() => undefined);
      });
      peer.onClose((end) => { bridged ??= end; peers.delete(peer); void shutting?.('bridge-disconnected').catch(() => undefined); });
    },
  });
  if (!bridge.ok || child.pid === undefined) {
    closingAs('startup-failed');
    health.close();
    if (child.pid !== undefined) await stopProcess(child.pid, ended, () => { input.end(); });
    else child.kill('SIGKILL');
    if (bridge.ok) await bridge.value.close();
    return err(bridge.ok ? 'Briefy’s jailed executor could not start. Restore the pinned runtime and retry.' : bridge.error);
  }
  const pid = child.pid;
  const lines = createInterface({ input: output });
  lines.on('line', (line) => { if (health.accepts(line)) return; health.alive(); for (const peer of peers) peer.send(line); });
  let closing: Promise<void> | null = null;
  const close = (who: ExecutorCloser = 'caller'): Promise<void> => closing ??= (async () => {
    closedBy ??= who;
    dead = true;
    health.close();
    await bridge.value.close();
    await stopProcess(pid, ended, () => { input.end(); });
    lines.close();
    output.off('data', keepOutput);
    errors.off('data', keepErrors);
    if (cleanupError !== null) throw cleanupError;
  })();
  shutting = close;
  return ok({ gone: ended, url: `ws://127.0.0.1:${String(bridge.value.port)}`, token, alive: () => !dead, close });
};
