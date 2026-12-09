// The vendor SDKs Briefy ships on (task row 63): what the daily job (`scripts/sdk-bump.mts`) moves to each package's
// latest release — a vendor ships a model to its newest CLI first, and two of these carry one — each with the words a
// commit message may name it by, since R18 keeps the vendor's own words out of the history.
export type Sdk = { readonly name: string; readonly label: string };

export const SDKS: readonly Sdk[] = [
  { name: '@anthropic-ai/claude-agent-sdk', label: 'the agent SDK and its CLI' },
  { name: '@anthropic-ai/sdk', label: 'the messages SDK' },
  { name: '@openai/codex-sdk', label: 'the codex SDK and its CLI' },
  { name: 'openai', label: 'the responses SDK' },
];
