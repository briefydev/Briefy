import type { Result } from './result.js';

/** Nonsecret host observations, not a vendor-provided process-incarnation guarantee. */
export type NativeLaunchIdentity = { readonly launchId: string | null; readonly pid: number; readonly origin: { readonly pid: number; readonly start: number }; readonly generation: string };
export type NativeAssignmentStart = { readonly workerId: string; readonly leg: string; readonly runtime: { readonly version: string; readonly sha256: string } };
export type NativeAssignmentObserved = { readonly profile: string; readonly workerHome?: string | null; readonly owner: NativeLaunchIdentity | null; readonly environmentId: string; readonly threadId: string };
export type NativeAssignmentRecorder = { readonly begin: (request?: string) => Result<string, string>; readonly observed: (attempt: string, observation: NativeAssignmentObserved) => Result<void, string> };
