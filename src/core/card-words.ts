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
export const CARD_SECRET = 'a secret: answer it in Briefy, where it shows as dots — never type it here';
