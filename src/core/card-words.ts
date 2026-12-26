// What a card with nothing to press says, at every door (row 41) — here alone, and importing nothing, because the
// relay's page carries it to Cloudflare, where a module that reaches the store does not build (`relay-worker.ts`).

/** **A card with nothing to press says where it is answered** (row 41). A card that takes words alone — the question a
 *  task asks before it starts — went to every door with y and n under it, so a tap answered it "y"; a password card
 *  (`secret`) the same. No door carries a typed reply back to a card: a line typed in a chat or the panel is a new turn
 *  (`turn.run`), never an answer (`harness/tell-card.ts`). So such a card has no buttons and says it is answered in
 *  Briefy; and a secret, answered from no door whatever it offers, says never to type it into one — the chat keeps it. */
export const CARD_IN_WORDS = 'answer it in Briefy, in words — a message here is not its answer';
/** A card only the terminal at this machine answers: said at every other door, and by the refusal of an answer sent from one. */
export const CARD_HERE = 'this card is for Briefy’s own terminal window on this machine, because what asks runs as you, with no sandbox: answer it there';
/** The same as a phone reads it, where "this machine" would be the phone. */
export const CARD_AT_COMPUTER = 'Answer it at your computer, in Briefy’s own terminal window: what asks runs as you, with no sandbox.';
/** Said on a card that takes several answers, at a door whose press sends one. */
export const CARD_SENDS_ONE = 'several answers can be right, and a button here sends only the one you press: to choose more than one, answer it in Briefy';
/** An answer sent as a list to a card that takes one: refused, never read as either. */
export const NOT_SEVERAL = 'this card takes one answer, and a list was sent: nothing was answered';
/** Several picked answers as one line: the form the question tool that allows several reads (`answers`, comma-separated). */
export const pickedSaid = (picked: readonly string[]): string => picked.join(', ');
/** One answer to a card that takes several, from a place that can send only one: whoever asked is told, so it is never read as all of them. */
export const onlyOne = (answer: string): string => `${answer} (answered from a place that can send only one choice; others may hold too)`;
/** What an answer of one letter reads as wherever a card is drawn; the answer sent stays the letter. */
export const ANSWER_LABELS: ReadonlyMap<string, string> = new Map([['y', 'Yes'], ['n', 'No']]);
export const answerLabel = (answer: string): string => ANSWER_LABELS.get(answer) ?? answer;
export const CARD_SECRET = 'a secret: answer it in Briefy, where it shows as dots — never type it here';
