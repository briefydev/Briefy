// Vendor output Briefy does not model, as one plain event: its kind and what it carried, counted by CLI and version
// (`providers/plain-output.ts`). Shown, never dropped, and never the end of a message.
import { WORKER } from '../core/budgets.js';
import { cliVersion, codexBinary } from '../providers/cli-bins.js';
import { countPlain } from '../providers/plain-output.js';
import type { Result } from '../core/result.js';
import { isObject } from '../core/schema.js';
import type { StreamEvent } from '../providers/types.js';
import { filterOutput } from './filter.js';

/** The CLI a stream is of, by its capability id, and its version: as the stream says it, or asked of the CLI. */
export type Speaker = { readonly cli: string; readonly version: string | (() => Promise<string>) };

/** A CLI's version asked of its binary once, for a stream that does not say it; empty where it cannot be read. */
const askedVersion = (binary: () => Result<string, string>): (() => Promise<string>) => {
  let asked: Promise<string> | null = null;
  const ask = async (): Promise<string> => {
    const bin = binary();
    const said = bin.ok ? await cliVersion(bin.value) : bin;
    return said.ok ? said.value : '';
  };
  return () => (asked ??= ask());
};

/** A vendor message's own `type`, as its kind is named. */
export const typeIn = (v: unknown): string => (isObject(v) && typeof v['type'] === 'string' ? v['type'] : 'unknown');

/** Codex says no version in its stream, so its CLI is asked. */
export const CODEX_SPEAKER: Speaker = { cli: 'codex', version: askedVersion(() => codexBinary()) };

export const plainly = (from: Speaker, kind: string, value: unknown): Extract<StreamEvent, { type: 'unmodeled' }> => {
  countPlain(from.cli, from.version, kind);
  const text = typeof value === 'string' ? value : JSON.stringify(value);
  return { type: 'unmodeled', kind, text: filterOutput(text, WORKER.relayedTextChars) };
};
