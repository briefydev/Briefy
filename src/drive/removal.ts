// What the person asked, in their own words. A removal and a file are read against the person's line, never the goal
// a model wrote for them (Conseca: a policy from the trusted context). A press its model declares `removes` is theirs
// to allow on every dial and on any page, its card showing their words beside it (`simulate.ts stepConsequence`); a
// file goes into a page only where their words name it or this goal downloaded it (`gate.ts filesUnasked`).

/** How much of the person's line a card quotes; a longer line ends in an ellipsis that says it was cut. */
const QUOTED = 160;

/** The person's own line when there is one, else the goal (a task's brief, a replay — no line was typed, and the goal
 *  is the nearest thing to what was asked). */
export const askedWords = (o: { readonly goal: string; readonly said?: string }): string => (o.said !== undefined && o.said.trim() !== '' ? o.said : o.goal);

/** What a removal's card says after it, so the person sees their own words beside what the press would take away. */
export const yourWords = (o: { readonly goal: string; readonly said?: string }): string => {
  const words = askedWords(o);
  return `you asked: “${words.length > QUOTED ? `${words.slice(0, QUOTED)}…` : words}”`;
};
