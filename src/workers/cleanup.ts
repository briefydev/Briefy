import { toError, type Result } from '../core/result.js';

/** Cleanup is a hold on this worker's task, never permission to start a replacement. */
export class WorkerCleanupError extends Error {}

const HOLD = 'paused because its worker could not be stopped: ';
export const cleanupHeld = (message: string): boolean => message.startsWith(HOLD);
export const cleanupHold = (cause: unknown): string => {
  const message = toError(cause).message;
  return cleanupHeld(message) ? message : `${HOLD}${message}; /resume to continue`;
};

export const cleanupOf = (result: Result<unknown, Error>): { readonly cleanup?: string } => !result.ok && result.error instanceof WorkerCleanupError ? { cleanup: result.error.message } : {};
