// `:` at two characters (§4a sigils): a short name becomes the glyph, in place. A table, not a library — the
// two dozen a developer reaches for in a prompt, each one cell wide or a known two-cell emoji.
import type { MenuItem } from './menu.js';

const EMOJI: readonly (readonly [name: string, glyph: string])[] = [
  ['smile', '😄'], ['grin', '😁'], ['laugh', '😂'], ['wink', '😉'], ['thinking', '🤔'], ['eyes', '👀'],
  ['thumbsup', '👍'], ['thumbsdown', '👎'], ['clap', '👏'], ['wave', '👋'], ['pray', '🙏'], ['muscle', '💪'],
  ['heart', '❤️'], ['fire', '🔥'], ['sparkles', '✨'], ['tada', '🎉'], ['rocket', '🚀'], ['star', '⭐'],
  ['check', '✅'], ['x', '❌'], ['warning', '⚠️'], ['bug', '🐛'], ['bulb', '💡'], ['memo', '📝'],
  ['lock', '🔒'], ['key', '🔑'], ['hourglass', '⏳'], ['zap', '⚡'], ['shrug', '🤷'], ['facepalm', '🤦'],
];

/** `:` followed by at least two letters, right before the cursor, and not part of a time like `14:02`. */
const AT_CURSOR = /(?:^|\s):([a-z]{2,})$/u;

export const emojiAt = (text: string, cursor: number): { readonly start: number; readonly query: string } | null => {
  const m = AT_CURSOR.exec(text.slice(0, cursor));
  if (!m) return null;
  const query = m[1] ?? '';
  return { start: cursor - query.length - 1, query };
};

export const emojiItems = (query: string, limit: number): readonly MenuItem[] =>
  EMOJI.filter(([name]) => name.startsWith(query.toLowerCase()))
    .slice(0, limit)
    .map(([name, glyph]) => ({ label: `${glyph} ${name}`, help: '', hint: '', insert: glyph }));
