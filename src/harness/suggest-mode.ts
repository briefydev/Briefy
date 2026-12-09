// **Your next line, guessed — and how much of it you see** (task row 96, the owner 2026-10-08: "suggestions in briefy
// chat … 99% always correct" → "ship both, honest gate"). One word, `/suggest`, kept in the config: `sure` — Briefy's
// own guess on every chat model, shown only when it says it is sure and you have not been ignoring it (the default);
// `every` — every guess: the chat model's own where its path makes one, else Briefy's, the way the reference CLI shows
// its own; `off` — none.
export const SUGGEST_MODES = ['sure', 'every', 'off'] as const;
export type SuggestMode = (typeof SUGGEST_MODES)[number];
export const DEFAULT_SUGGEST: SuggestMode = 'sure';

/** A word the setting knows, or null. */
export const asSuggestMode = (word: string): SuggestMode | null => SUGGEST_MODES.find((m) => m === word.trim().toLowerCase()) ?? null;

/** The kept word as the mode in force: a missing word, or one a newer build wrote, reads as the default. */
export const suggestModeOf = (kept: string | undefined): SuggestMode => asSuggestMode(kept ?? '') ?? DEFAULT_SUGGEST;

/** What each word buys, in the one spelling `/suggest` and the settings dialog both say (R7). */
export const SUGGEST_SAID: Readonly<Record<SuggestMode, string>> = {
  sure: 'only when Briefy is sure — after 3 to 5 answers in 100, right about half the time on your own past',
  every: 'every guess, the chat model’s own where it makes one',
  off: 'no guess',
};

export const suggestLine = (m: SuggestMode): string => `suggest ${m} · ${SUGGEST_MODES.map((w) => `${w} = ${SUGGEST_SAID[w]}`).join(' · ')} · Tab takes a guess into the line, Enter then sends it`;
