// Vendor output Briefy does not model, as one plain event: its kind and what it carried, counted by CLI and version
// (`providers/plain-output.ts`). Shown, never dropped, and never the end of a message.
import { WORKER } from '../core/budgets.js';
import { countPlain } from '../providers/plain-output.js';
import type { WorkerEvent } from './adapter.js';
import { filterOutput } from './filter.js';

/** The CLI a stream is of, by its capability id, and its version: as the stream says it, or asked of the CLI. */
export type Speaker = { readonly cli: string; readonly version: string | (() => Promise<string>) };

export const plainly = (from: Speaker, kind: string, value: unknown): WorkerEvent => {
  countPlain(from.cli, from.version, kind);
  const text = typeof value === 'string' ? value : (JSON.stringify(value) ?? '');
  return { type: 'unmodeled', kind, text: filterOutput(text, WORKER.relayedTextChars) };
};
