import type { NativeLaunchIdentity } from '../core/native-assignment.js';
// One authenticated native process per profile across the daemon's repos. The inherited kernel lock covers its children too.
import { execFile, spawn, type ChildProcess } from 'node:child_process';
import { readdir, rm } from 'node:fs/promises';
import { join } from 'node:path';
import { sleep as pause } from '../core/time.js';
import { randomBytes, createHash, randomUUID } from 'node:crypto';
import { z } from 'zod';
import { promisify } from 'node:util';
import { lifetimeLock, type Lifetime } from '../workers/keeper-lock.js';
import { freePort } from '../workers/env.js';
import { heldTable, ownerLives, sweepStrays, type Held } from '../workers/owned.js';
import { BORN, markOf, thisOwner } from '../workers/owner-mark.js';
import { configFlags } from '../workers/openai-plan.js';
import { readNativeFile, writeNativeFile } from './native-files.js';
import { codexSocket } from './codex-socket.js';
import type { AppServer } from './codex-app.js';
import { attempt, err, ok, tryCatch, type Result } from '../core/result.js';

export type NativeSpec = { readonly profile: string; readonly bin: string; readonly generation: string; readonly config: Readonly<Record<string, unknown>> };
const receipt = z.object({
  pid: z.number().int().positive(), owner: z.object({ pid: z.number().int().positive(), start: z.number().positive() }),
  generation: z.string().min(1), launchId: z.uuid().optional(), url: z.string().regex(/^ws:\/\/127\.0\.0\.1:\d+$/u),
});
type Receipt = z.infer<typeof receipt>;
/** The owner this daemon started for each profile, with its control token: kept here alone, so the owner takes control
 *  from this daemon alone. */
const started = new Map<string, { readonly launchId: string; readonly token: string; readonly child: ChildProcess }>();
const RECEIPT_FILE = 'briefy-owner.json';
/** Files of earlier builds, which nothing reads any more. */
const oldFile = (name: string): boolean => name === 'briefy-control-token' || /^briefy-(?:control-token|owner\.json)\..+\.new$/u.test(name);
/** Only once no owner of an earlier build can run on them: its lock is this start's. */
const clearOld = async (profile: string): Promise<void> => {
  await Promise.all((await readdir(profile)).filter(oldFile).map((name) => rm(join(profile, name), { force: true })));
};
const identities = new WeakMap<AppServer, NativeLaunchIdentity>();
export const nativeOwnerIdentity = (server: AppServer): NativeLaunchIdentity | null => identities.get(server) ?? null;
const ownedNative = new WeakMap<AppServer, ChildProcess>();
const opened = new Map<string, { readonly generation: string; readonly ready: Promise<Result<AppServer, string>> }>();
const HELLO_MS = 10000;
const WAIT_MS = 20000;
const POLL_MS = 100;
const CONTROL_BYTES = 32;
const CONTROL = new Set(['thread/start', 'thread/resume', 'thread/read', 'thread/unsubscribe', 'turn/start', 'turn/steer', 'turn/interrupt', 'environment/add', 'environment/status', 'environment/info', 'model/list', 'config/read', 'configRequirements/read', 'hooks/list', 'account/read', 'account/rateLimits/read']);
/** The one note a thread is given: why a call was refused, in words (`codex-refused.ts`). Nothing else goes in by that call. */
const NOTE = z.strictObject({ threadId: z.string(), items: z.tuple([z.strictObject({
  type: z.literal('message'), role: z.literal('developer'), content: z.array(z.strictObject({ type: z.literal('input_text'), text: z.string() })).min(1),
})]) });
const exposed = (method: string, params: unknown): boolean => CONTROL.has(method) || (method === 'thread/inject_items' && NOTE.safeParse(params).success);
const run = promisify(execFile);

const privateReceipt = async (file: string): Promise<Receipt | null> => {
  const read = await tryCatch(async () => {
    return receipt.parse(JSON.parse(await readNativeFile(file)));
  });
  return read.ok ? read.value : null;
};

/** Reuse g47's kernel environment ownership and PID/start recheck. An unreadable table authorizes no signal. */
const cleanOrphan = async (old: Receipt): Promise<Result<void, string>> => {
  const table = await heldTable();
  if (!table.ok) return table;
  if (ownerLives(table.value, old.owner)) return ok(undefined);
  const mark = markOf(old.owner);
  const grouped = await tryCatch(() => run('/bin/ps', ['-axo', 'pid=,pgid='], { encoding: 'utf8' }));
  if (!grouped.ok) return err('Briefy cannot verify the previous native process group. Restore process access and retry.');
  const members = new Set(grouped.value.stdout.split('\n').flatMap((line) => {
    const [pid, group] = line.trim().split(/\s+/u).map(Number);
    return group === old.pid && pid !== undefined ? [pid] : [];
  }));
  const matching = (rows: readonly Held[]): readonly Held[] => rows.filter((row) => (row.mark === mark && members.has(row.pid)) || row.pid === old.owner.pid);
  const swept = await sweepStrays({
    table: async () => { const read = await heldTable(); return read.ok ? ok(matching(read.value)) : read; },
    kill: (pid, signal) => { process.kill(pid, signal); }, graceMs: 2000, self: process.pid,
  });
  return swept.ok ? ok(undefined) : swept;
};

/** Handshake headers are control capabilities only. Never expose the native owner's account/config mutation API. */
const attached = async (old: Receipt, token: string): Promise<Result<AppServer, string>> => {
  const connected = await codexSocket(old.url, token);
  if (!connected.ok) return connected;
  const { server, close } = connected.value;
  const timeout = setTimeout(close, HELLO_MS);
  const hello = await server.call('initialize', { clientInfo: { name: 'Briefy', title: 'Briefy', version: 'native-v1' }, capabilities: { experimentalApi: true } });
  clearTimeout(timeout);
  if (!hello.ok) { close(); return hello; }
  connected.value.initialized();
  const restricted: AppServer = { ...server, call: (method, params) => {
    if (!exposed(method, params)) return Promise.resolve(err(`Briefy does not expose native Codex ${method}; no login or account setting was changed.`));
    return server.call(method, params);
  } };
  identities.set(restricted, { launchId: old.launchId ?? null, pid: old.pid, origin: old.owner, generation: old.generation });
  return ok(restricted);
};

/** Why an owner this daemon did not start is not joined, while the Briefy that did still runs; null where that one is gone,
 *  or is this one, whose own start is under way. */
const heldElsewhere = async ({ owner }: Receipt): Promise<string | null> => {
  const self = thisOwner();
  if (owner.pid === self.pid && owner.start === self.start) return null;
  const table = await heldTable();
  return table.ok && ownerLives(table.value, owner)
    ? `Another Briefy (process ${String(owner.pid)}) holds Briefy’s native Codex login, and only the Briefy that started it can use it. Do this work there, or stop that Briefy and retry.` : null;
};

/** The running owner, where this daemon started it, or why it is not to be used; null while neither can be said. */
const joined = async (profile: string, generation: string, current: Receipt): Promise<Result<AppServer, string> | null> => {
  const held = started.get(profile);
  if (held === undefined || held.launchId !== current.launchId) {
    const elsewhere = await heldElsewhere(current);
    return elsewhere === null ? null : err(elsewhere);
  }
  if (current.generation !== generation) return err('Briefy’s Codex policy changed while its owner is running. Restart Briefy before retrying; no second owner was started.');
  const connected = await attached(current, held.token);
  if (!connected.ok) return null;
  ownedNative.set(connected.value, held.child);
  return connected;
};

/** Keep contending while a crashed owner's helpers drain. A stale receipt never strands a now-free fence. */
const ownerFence = async (spec: NativeSpec, generation: string): Promise<Result<{ readonly lock: Lifetime } | { readonly server: AppServer }, string>> => {
  const file = join(spec.profile, RECEIPT_FILE);
  const until = Date.now() + WAIT_MS;
  while (Date.now() < until) {
    const lock = await lifetimeLock(join(spec.profile, 'briefy-owner.lock'));
    if (lock.ok) return ok({ lock: lock.value });
    if (lock.error.kind !== 'busy') return err(lock.error.message);
    const current = await privateReceipt(file);
    if (current !== null && attempt(() => process.kill(current.pid, 0)).ok) {
      const running = await joined(spec.profile, generation, current);
      if (running !== null) return running.ok ? ok({ server: running.value }) : running;
    }
    await pause(POLL_MS);
  }
  return err('Briefy’s Codex owner is still running or closing. Restart Briefy, then retry; no second owner was started.');
};

const stopped = (child: ChildProcess): boolean => child.exitCode !== null || child.signalCode !== null;
/** Why no owner starts while the one of the last receipt may still run; null where it is gone, or its process id is now
 *  another program's. */
const unfencedOwner = async (old: Receipt | null): Promise<string | null> => {
  if (old === null || !attempt(() => process.kill(old.pid, 0)).ok) return null;
  const table = await heldTable();
  if (table.ok && !table.value.some((row) => row.pid === old.pid && row.mark === markOf(old.owner))) return null;
  return `Briefy found a native Codex process without its lifetime fence. Restart Briefy before retrying. If that does not help, process ${String(old.pid)} still has that Codex’s id: wait for it to end, or end it yourself, then retry.`;
};

const launchNative = (spec: NativeSpec, generation: string, fd: number) => tryCatch(async () => {
    const file = join(spec.profile, RECEIPT_FILE);
    const token = randomBytes(CONTROL_BYTES).toString('hex'), launchId = randomUUID();
    await clearOld(spec.profile);
    const url = `ws://127.0.0.1:${String(await freePort())}`;
    const owner = thisOwner();
    const child = spawn(spec.bin, ['app-server', '--strict-config', '--listen', url, '--ws-auth', 'capability-token', '--ws-token-sha256', createHash('sha256').update(token).digest('hex'), ...configFlags(spec.config)], {
      detached: true, cwd: spec.profile, stdio: ['ignore', 'ignore', 'ignore', fd],
      env: { HOME: process.env['HOME'] ?? spec.profile, USER: process.env['USER'] ?? '', PATH: process.env['PATH'] ?? '/usr/bin:/bin', LANG: 'en_US.UTF-8', CODEX_HOME: spec.profile, CODEX_EXEC_SERVER_URL: 'none', BRIEFY_OWNER: markOf(owner), [BORN]: '1' },
    });
    const pid = child.pid;
    child.on('error', () => undefined);
    child.once('exit', () => { if (pid !== undefined) attempt(() => process.kill(-pid, 'SIGKILL')); });
    child.unref();
    if (child.pid === undefined) throw new Error('The pinned native Codex could not start; restore the runtime and retry.');
    const next: Receipt = { pid: child.pid, owner, generation, launchId, url };
    // Held before the receipt names it, so whoever reads the receipt here can join.
    started.set(spec.profile, { launchId, token, child });
    try { await writeNativeFile(file, JSON.stringify(next)); }
    catch (cause) { started.delete(spec.profile); attempt(() => process.kill(-next.pid, 'SIGKILL')); throw cause; }
    return { next, child, token };
  });

/** The lock is never deleted. Closing our copy after spawn leaves the native process and helpers holding it. */
const startOwner = async (spec: NativeSpec, generation: string): Promise<Result<AppServer, string>> => {
  const file = join(spec.profile, RECEIPT_FILE);
  const old = await privateReceipt(file);
  if (old !== null) {
    const cleaned = await cleanOrphan(old);
    if (!cleaned.ok) return cleaned;
  }
  const acquired = await ownerFence(spec, generation);
  if (!acquired.ok) return acquired;
  if ('server' in acquired.value) return ok(acquired.value.server);
  const lock = acquired.value.lock;
  // Even an invalid owner implementation cannot be duplicated just because it lost its descriptor.
  const unfenced = await unfencedOwner(await privateReceipt(file));
  if (unfenced !== null) {
    lock.close();
    return err(unfenced);
  }
  const launched = await launchNative(spec, generation, lock.fd);
  lock.close();
  if (!launched.ok) return err(launched.error.message);
  // Waited for while it lives, until it listens: a cold start on a grown profile under load listened after 2.5 s and was
  // killed at a fixed 2 s (2026-10-28). One that exits fails at once; WAIT_MS bounds one that hangs.
  const until = Date.now() + WAIT_MS;
  while (Date.now() < until) {
    const up = await attached(launched.value.next, launched.value.token);
    if (up.ok) { ownedNative.set(up.value, launched.value.child); return up; }
    if (stopped(launched.value.child)) break;
    await pause(POLL_MS);
  }
  attempt(() => process.kill(-launched.value.next.pid, 'SIGKILL'));
  return err('Briefy’s pinned Codex did not start safely. Check its profile config, restart Briefy and retry; the login choice has not changed.');
};

/** A failed scoped interruption stops only this daemon's exact native child, never an ambient Codex process. */
export const stopNativeOwner = async (server: AppServer): Promise<Result<void, string>> => {
  const child = ownedNative.get(server);
  if (child === undefined) return err('Briefy cannot verify direct ownership of this native Codex process. Restart Briefy to recover its private owner safely; no other Codex process was signalled.');
  if (stopped(child)) return ok(undefined);
  const ended = new Promise<void>((resolve) => { child.once('exit', () => { resolve(); }); });
  if (!child.kill('SIGKILL')) return err('Briefy could not stop its private Codex owner. Restart Briefy before retrying; no other login was selected.');
  await ended;
  return ok(undefined);
};

export const nativeOwner = async (spec: NativeSpec): Promise<Result<AppServer, string>> => {
  const generation = `${spec.generation}:${createHash('sha256').update(JSON.stringify(spec.config)).digest('hex')}`;
  const existing = opened.get(spec.profile);
  if (existing !== undefined) {
    const server = await existing.ready;
    if (server.ok && server.value.alive()) return existing.generation === generation ? server : err('Restart Briefy to apply its changed native Codex policy; no second owner was started.');
  }
  const ready = startOwner(spec, generation);
  opened.set(spec.profile, { generation, ready });
  return ready;
};
