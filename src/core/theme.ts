// Two themes, one word each (M17 17.0, plan.md 7.8 D1; §31.9 named the dark one): a dark room and a light page. A
// theme is a choice the developer makes once (`/theme`) and every client only paints it; the tables live in
// `ui/paint/palettes.ts`,
// this names the choice so the config, the command, the event and the painter agree on one word. The dark room
// was Bone until 2026-09-03 and Verdigris until 2026-09-17 (the owner's call: the terracotta accent, and a name
// that says so); both are retired, not kept as a third: a stored `bone` or `verdigris` reads as the default
// through `themeOf`.
export const THEMES = ['clay', 'paper'] as const;

export type Theme = (typeof THEMES)[number];

export const DEFAULT_THEME: Theme = 'clay';

/** A typed or stored word as a theme, or null: `/theme` answers with the list rather than guessing. */
export const asTheme = (said: string): Theme | null => THEMES.find((t) => t === said.trim().toLowerCase()) ?? null;

/** What a stored value means on this build: an unknown word is the default, never a blank screen. */
export const themeOf = (value: string | undefined): Theme => asTheme(value ?? '') ?? DEFAULT_THEME;

/** How a worker's state is marked (the sidebar, the board): one dot whose colour says it, or a glyph per state for
 *  a terminal whose colours you do not trust. The theme's neighbour, and kept the same way: a word in the config
 *  (`/marks`) that every client paints, so a choice made once survives a restart and a repo switch. It was the
 *  one setting held by the client alone, and it was back to dots every time the client started (2026-10-01). */
export const MARKS = ['dots', 'symbols'] as const;
export type Marks = (typeof MARKS)[number];
export const DEFAULT_MARKS: Marks = 'dots';
export const asMarks = (said: string): Marks | null => MARKS.find((m) => m === said.trim().toLowerCase()) ?? null;
export const marksOf = (value: string | undefined): Marks => asMarks(value ?? '') ?? DEFAULT_MARKS;
