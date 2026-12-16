// What a headless session on this CLI reaches for: its own tools, manual and your settings — or, for a job answered from
// its own text (`SpawnOptions.textOnly`), none of them. The manual and the tools are about 24,000 tokens such a job never
// uses: the same small question was sent with 1,100 (measured 2026-12-16, CLI 2.1.348).
import type { Options as SdkOptions } from '@anthropic-ai/claude-agent-sdk';
import { WORKER_TOOLS_OFF } from './claude-home.js';
import { ownSetting } from './own-config.js';

const TEXT_ONLY: Pick<SdkOptions, 'tools' | 'systemPrompt' | 'settingSources'> = {
  tools: [],
  settingSources: [],
  systemPrompt: 'Answer the request from the text it gives you. You have no tools and need none. Reply once, with the report asked for.',
};

/** The text-only start. It reads none of your settings, so the model you picked there is named where the role names none. */
export const textOnlyReach = (model: string | undefined, own: unknown = ownSetting('model')): Pick<SdkOptions, 'model' | 'tools' | 'systemPrompt' | 'settingSources'> =>
  model === undefined && typeof own === 'string' && own !== '' ? { ...TEXT_ONLY, model: own } : TEXT_ONLY;

/** The same choice as the installed CLI's flags. */
export const reachFlags = ({ systemPrompt }: SdkOptions): readonly string[] =>
  typeof systemPrompt === 'string'
    ? ['--tools', '', '--system-prompt', systemPrompt, '--setting-sources', '']
    : ['--tools', 'default', '--exclude-dynamic-system-prompt-sections', '--disallowedTools', WORKER_TOOLS_OFF.join(','), '--setting-sources', 'user'];
