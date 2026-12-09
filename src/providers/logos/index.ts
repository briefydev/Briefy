import { LOGOS } from './assets.js';

// Match identities, never a model's display name or arbitrary terminal output.
const ALIASES: Readonly<Record<string, string>> = {
  'claude-code': 'claude', 'claude-code-key': 'claude', 'claude-session': 'claude', 'claude-binary': 'claude', 'anthropic-api': 'claude',
  codex: 'codex', 'codex-native': 'codex', 'codex-thread': 'codex', 'codex-native-thread': 'codex',
  copilot: 'githubcopilot', kilo: 'kilocode', 'openai-api': 'openai',
  'raw-openai': 'openai', 'raw-anthropic': 'claude', 'raw-ollama': 'ollama',
};

export const logoKey = (id: string): string | undefined => {
  const key = id.startsWith('acp:') ? id.slice('acp:'.length).split(':')[0] : id.split(':')[0];
  const name = ALIASES[key ?? ''] ?? key ?? '';
  return Object.hasOwn(LOGOS, name) ? name : undefined;
};

export const logoPng = (key: string, mode: 'dark' | 'light'): string | undefined => LOGOS[key]?.[mode];
