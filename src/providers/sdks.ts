// The vendor SDKs Briefy ships on: what the daily job (`scripts/sdk-bump.mts`) moves to each package's latest release —
// a vendor ships a model to its newest CLI first, and two of these carry one — each with the words a commit message may
// name it by, since the commit hook keeps the vendor's own words out of the history.
import type { AdapterId } from '../workers/adapter.js';

/** The CLI an SDK carries: the route that runs it (`adapter.ts TESTED_ON`), and the keys in the SDK's own manifest
 *  that lead to the CLI's version. */
type Carried = { readonly route: AdapterId; readonly at: readonly string[] };
export type Sdk = { readonly name: string; readonly label: string; readonly carries?: Carried };

export const SDKS: readonly Sdk[] = [
  { name: '@anthropic-ai/claude-agent-sdk', label: 'the agent SDK and its CLI', carries: { route: 'claude-code', at: ['claudeCodeVersion'] } },
  { name: '@anthropic-ai/sdk', label: 'the messages SDK' },
  { name: '@openai/codex-sdk', label: 'the codex SDK and its CLI', carries: { route: 'codex', at: ['dependencies', '@openai/codex'] } },
  { name: 'openai', label: 'the responses SDK' },
];

const field = (node: unknown, key: string): unknown => (typeof node === 'object' && node !== null ? new Map<string, unknown>(Object.entries(node)).get(key) : undefined);

/** The CLI version a manifest names under `at`, or null where it names none. */
export const carriedVersion = (manifest: unknown, at: readonly string[]): string | null => {
  const found = at.reduce<unknown>(field, manifest);
  return typeof found === 'string' ? found : null;
};
