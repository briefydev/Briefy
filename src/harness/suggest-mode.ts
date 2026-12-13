// **Your next line, guessed — and whether you see it** (task row 96). The guess is the chat model's own: its CLI makes
// one after a turn (`front-session.ts guessed`), and Briefy makes none of its own. One word, `/suggest`, kept in the
// config: `on` shows it (the default), `off` shows none. A word an older build kept (`sure`, `every`) reads as `on`.
export const SUGGEST_MODES = ['on', 'off'] as const;
export type SuggestMode = (typeof SUGGEST_MODES)[number];
export const DEFAULT_SUGGEST: SuggestMode = 'on';

/** A word the setting knows, or null. */
export const asSuggestMode = (word: string): SuggestMode | null => SUGGEST_MODES.find((m) => m === word.trim().toLowerCase()) ?? null;

/** The kept word as the mode in force: a missing word, or one another build wrote, reads as the default. */
export const suggestModeOf = (kept: string | undefined): SuggestMode => asSuggestMode(kept ?? '') ?? DEFAULT_SUGGEST;

/** What each word buys, in the one spelling `/suggest` and the settings dialog both say (R7). */
export const SUGGEST_SAID: Readonly<Record<SuggestMode, string>> = {
  on: 'the chat model’s own guess after an answer, where it makes one',
  off: 'no suggestions',
};

export const suggestLine = (m: SuggestMode): string => `suggest ${m} · ${SUGGEST_MODES.map((w) => `${w} = ${SUGGEST_SAID[w]}`).join(' · ')} · Tab takes a guess into the line, Enter then sends it`;
