// Shared transport fixtures for the native owner and its private executor.
import { PipedProcess } from './piped-process-fixture.js';
import type { WorkerEvent } from './adapter.js';
import { vi, type Mock } from 'vitest';
import { ok } from '../core/result.js';
import type { AppServer } from '../providers/codex-app.js';
import * as fences from './keeper-lock.js';

const EXECUTOR_PID = 601;
const FENCE_FD = 3;
type PipedNativeProcess = PipedProcess & { pid: number };

/** Real stream/event behavior without starting a binary. */
export const pipedNativeProcess = (pid = EXECUTOR_PID): PipedNativeProcess => {
  return new class extends PipedProcess {
    override readonly pid = pid;
  }();
};

/** A connected owner whose protocol methods can be scripted independently. */
export const scriptedNativeServer = (over: Partial<AppServer> = {}): AppServer => ({
  call: () => Promise.resolve(ok({})), alive: () => true,
  listen: () => () => undefined, watch: () => () => undefined, asks: () => () => undefined,
  ...over,
});

/** What Codex says of the settings it runs under, by method, on a computer that sets none. */
const NO_SETTINGS: Readonly<Record<string, Readonly<Record<string, unknown>>>> = { 'config/read': { config: {}, layers: [] }, 'configRequirements/read': { requirements: null }, 'hooks/list': { data: [] } };
/** A server's calls, those that read its settings answered as on such a computer, or as `imposed` says. */
export const underSettings = (call: AppServer['call'], imposed: typeof NO_SETTINGS = {}): AppServer['call'] => (method, params) => {
  const said = { ...NO_SETTINGS, ...imposed }[method];
  return said === undefined ? call(method, params) : Promise.resolve(ok(said));
};

/** An executor slot's lifetime fence, with an observable release. */
export const nativeFence = (): Mock<() => void> => {
  const close = vi.fn<() => void>();
  vi.spyOn(fences, 'lifetimeLock').mockResolvedValue(ok({ fd: FENCE_FD, close }));
  return close;
};

/** Preserve the exact worker-event sequence for protocol and authority assertions. */
export const collectedWorkerEvents = async (events: AsyncIterable<WorkerEvent>): Promise<WorkerEvent[]> => {
  const heard: WorkerEvent[] = [];
  for await (const event of events) heard.push(event);
  return heard;
};
