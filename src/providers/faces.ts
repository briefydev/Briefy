// **How each CLI is named on screen**: its maker's name and its mark, as data (R18). A module of its own with no import
// that runs, so a card's words can name the CLI without loading the providers.
import type { RoomOnlyId } from '../workers/adapter.js';

export const CLAUDE_MARK = '✳';
export const OPENAI_MARK = '⬢';
/** A model on this machine, and a server of the developer's own: neither is a vendor, so neither wears one's glyph. */
export const LOCAL_MARK = '⌂';
export const COMPAT_MARK = '⬡';
/** A CLI you drive that is neither vendor's: the command you type for it, unmarked by any family. */
const OTHER_MARK = '◇';

/** How a CLI you drive is named on screen (task row 64): its maker's name for it and the glyph its models wear in the
 *  picker — said here because the screen may not spell either (R18), so both travel to it as data. `warm`: its mark
 *  wears the theme's warm hue. Any other CLI is the command you type for it. */
export type CliFace = { readonly name: string; readonly mark: string; readonly warm?: true };
/** The other CLIs by their products' own names (task row 107): `gemini`, `copilot` and `cursor` stood in lowercase beside
 *  Claude Code and Codex, the command where every other answer had a name. The command you type is `ROOM_WORDS`'. */
export const NAMED: Readonly<Record<RoomOnlyId, string>> = { gemini: 'Gemini', copilot: 'Copilot', cursor: 'Cursor', opencode: 'OpenCode', amp: 'Amp', aider: 'Aider', kilo: 'Kilo Code', pi: 'Pi', droid: 'Droid', qwen: 'Qwen Code', kimi: 'Kimi', grok: 'Grok', crush: 'Crush', goose: 'Goose' };
export const FACES: Readonly<Record<string, CliFace>> = { 'claude-code': { name: 'Claude Code', mark: CLAUDE_MARK, warm: true }, 'claude-code-key': { name: 'Claude Code', mark: CLAUDE_MARK, warm: true }, codex: { name: 'Codex', mark: OPENAI_MARK }, ...Object.fromEntries(Object.entries(NAMED).map(([id, name]) => [id, { name, mark: OTHER_MARK }])) };
export const cliFace = (id: string): CliFace => FACES[id === 'codex-native' ? 'codex' : id] ?? { name: id, mark: OTHER_MARK };
