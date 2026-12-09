// A removal nobody asked for (2026-09-24, the owner: "i gave it a task and instead of editing it deleted its a
// blunder"): "edit my lumen card" reached the planner as a goal the front had widened — "if it cannot be edited,
// delete it" — full-auto answered the planner's own "should I delete?" by itself, and the card went. The policy
// is made from the person's own words, never the goal a model wrote for them (Conseca: a policy from the trusted
// context): a press, a planner's ask or a step's outcome that takes something away is the person's to allow on
// every dial unless their line asked for a removal. Money is the other floor (§13); this is the second.

/** Words that take a thing away: a post, a card, a file, a follower, an account — for good or until re-made. */
const REMOVES = /\b(?:delet\w*|remov\w*|discard\w*|eras\w*|trash\w*|destroy\w*|wip(?:e|es|ed|ing)\b|purg\w*|unfollow\w*|unsubscrib\w*|revok\w*|disconnect\w*|uninstall\w*|deactivat\w*|clear(?:s|ed)? (?:all|every)\w*)/iu;
/** …and what else in a person's line allows one: a replace or a swap takes the old thing away by asking for it. */
const ALLOWS = /\b(?:replac\w*|swap\w*)/iu;

/** How much of the person's line a card quotes. */
const QUOTED = 160;

export const removes = (text: string): boolean => REMOVES.test(text);

/** The words a removal is allowed by: the person's own line when there is one, else the goal (a task's brief,
 *  a replay — no line was typed, and the goal is the nearest thing to what was asked). */
export const askedWords = (o: { readonly goal: string; readonly said?: string }): string => (o.said !== undefined && o.said.trim() !== '' ? o.said : o.goal);

/** Whether `what` — a step's words, its outcome, a planner's ask — takes something away the person did not ask to lose. */
export const removalUnasked = (o: { readonly goal: string; readonly said?: string }, what: string): boolean => removes(what) && !removes(askedWords(o)) && !ALLOWS.test(askedWords(o));

/** What the card says, so the person sees their own words beside what the press would do. */
export const unaskedSaid = (o: { readonly goal: string; readonly said?: string }): string => `you asked: “${askedWords(o).slice(0, QUOTED)}” — nothing in it asks to remove anything`;
