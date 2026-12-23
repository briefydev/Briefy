// Why an installed CLI ended before its first answer, where its own result says so: read as data, never off its words.
import { z } from 'zod';
import { attempt } from '../core/result.js';
import type { BinaryProcess } from './claude-protocol.js';

/** A start the CLI refused with a result of its own; `reason` null where it named none. Any other failed start is a plain error. */
export class StartRefused extends Error { constructor(cause: unknown, readonly reason: string | null) { super(cause instanceof Error ? cause.message : String(cause), { cause }); this.name = 'Error'; } }

const refusal = z.object({ type: z.literal('result'), is_error: z.literal(true), startup_failure_reason: z.string().optional() });

/** The process with its lines read on the way until it has `started`; `because` is a failed start with the reason it gave. */
export const watchedStart = (process: BinaryProcess): { readonly process: BinaryProcess; readonly started: () => void; readonly because: (cause: unknown) => unknown } => {
  let starting = true;
  let refused: { readonly reason: string | null } | null = null;
  const lines = async function* read(): AsyncGenerator<string> {
    for await (const line of process.lines) {
      // A line that is no JSON is the protocol's to judge, never this reader's to fail on.
      const frame = starting ? attempt((): unknown => JSON.parse(line)) : null;
      const said = frame?.ok === true ? refusal.safeParse(frame.value) : null;
      if (said?.success === true) refused = { reason: said.data.startup_failure_reason ?? null };
      yield line;
    }
  };
  return { process: { ...process, lines: lines() }, started: () => { starting = false; }, because: (cause) => (refused === null ? cause : new StartRefused(cause, refused.reason)) };
};
