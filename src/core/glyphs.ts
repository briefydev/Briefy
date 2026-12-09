// The glyphs both sides need. The client draws them; the daemon puts them in the rows it sends, so a state is
// never carried by a colour the terminal might not have (R11). One cell wide and in the Basic Multilingual
// Plane: anything wider drifts every column after it on the terminals that guess wrong.
//
// They live in `core` rather than in `theme.ts` because a command answer is composed on the daemon and drawn on
// the client, and two copies of `✓` is exactly the duplication R7 forbids.
// One family, one column, six members (plan.md 31.3, 2026-09-03): the eleven marks the floor used to carry are
// six states and two marks that are not states. `◆ ◐ ◑ ⇡ ⋯ ⋮ ✗ ✓✓` are retired and must not come back.
export const GLYPH = {
  /** Needs you — the only row that also wears the `warn` ground. A ring with something in it. */
  needsYou: '◉',
  /** Working. Solid: the half-circles were a spinner that never spun. */
  working: '●',
  /** Queued — the same circle, unfilled: work that has not started. */
  queued: '○',
  ready: '✓',
  /** Finished work waiting for you to take it: ↑ is movement toward you. */
  take: '↑',
  failed: '✕',
  done: '∙',
  /** Not a state: a task that has a plan — it runs and writes nothing. A different shape, because `●` in the
   *  plan ink would be colour as the only signal (section 12's fifth forbidden frame). */
  plan: '▸',
  /** Not a state either, but a pairing: one brief, two attempts (31.8b). The vocabulary carries it and its twin
   *  so the family is complete; `/twin`, which would produce one, is plan.md 27.8 g10 and is not built. */
  pair: '⇄',
  tool: '⏺',
  card: '┃',
  cursor: '▍',
  selected: '▶',
  more: '…',
} as const;

