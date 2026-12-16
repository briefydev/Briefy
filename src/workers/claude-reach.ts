// What a headless session on this CLI reaches for: its own tools, manual and your settings — or, for a job answered from
// its own text (`SpawnOptions.textOnly`), none of them. The manual and the tools are about 24,000 tokens such a job never
// uses: the same small question was sent with 1,100 (measured 2026-12-16, CLI 2.1.348).
import type { Options as SdkOptions } from '@anthropic-ai/claude-agent-sdk';
import { WORKER_TOOLS_OFF } from './claude-home.js';

export const TEXT_ONLY: Pick<SdkOptions, 'tools' | 'systemPrompt' | 'settingSources'> = {
  tools: [],
  settingSources: [],
  systemPrompt: 'Answer the request from the text it gives you. You have no tools and need none. Reply once, with the report asked for.',
};

/** The same choice as the installed CLI's flags. */
export const reachFlags = ({ systemPrompt }: SdkOptions): readonly string[] =>
  typeof systemPrompt === 'string'
    ? ['--tools', '', '--system-prompt', systemPrompt, '--setting-sources', '']
    : ['--tools', 'default', '--exclude-dynamic-system-prompt-sections', '--disallowedTools', WORKER_TOOLS_OFF.join(','), '--setting-sources', 'user'];
