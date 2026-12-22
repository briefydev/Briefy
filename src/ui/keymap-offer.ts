// The offer under the latest reply, from the keys (T19 row 2; the decision card of 2026-10-22, `screens/offer-card.ts`):
// its `↓` to step on, its letters, its numbers, its ↑/↓, its Enter and its Esc, all on the one reading of when the offer has the keys (R7). Split from
// `keymap-cockpit.ts` at the 300-line cap.
import { commandNamed } from '../core/commands.js';
import { route } from '../core/router.js';
import { offerLettersOf, offerOnOf } from './offer.js';
import { decisionOf } from './screens/offer-card.js';
import type { Command, KeyContext } from './keymap.js';
import { patch } from './keymap-cmd.js';

/** Whether the offer under the latest reply could have the keys: the composer is yours and empty of a popup, and Briefy
 *  is not mid-turn. One reading for its `↓`, its letters, its Enter and its Esc (R7). */
export const offerKeys = (c: Pick<KeyContext, 'ui' | 'focus' | 'busy' | 'popup' | 'chips'>): boolean => c.chips.length > 0 && c.focus === 'input' && c.ui.attached === null && !c.busy && c.popup === null;

type OfferContext = Pick<KeyContext, 'ui' | 'focus' | 'busy' | 'popup' | 'chips'>;

/** **Where you stand on the offer, or null: typing always types** (the owner, 2026-11-12). An offer's letters, numbers
 *  and Enter used to be its own on any empty line, so the first key of a line you meant to type ran a command — `m` of
 *  `make it faster` merged a task, `p` paused one. Now the line is yours until you step onto the offer with `↓`; then
 *  its keys are its own, and `↑` off its first option or Esc gives the line back. */
const stoodOn = (c: OfferContext): number | null => (offerKeys(c) ? offerOnOf(c.ui, c.chips) : null);

/** **Whether the offer's letters run now**: the offer could have the keys, and you stand on it or the dry run is on
 *  (`offer.ts offerLettersOf`). One reading for `chipKey` and for the card, which draws a letter only then
 *  (`engine/session.ts`; walk 6: `m` drawn beside `Merge into main` was typed into the box). */
const lettersRun = (c: OfferContext): boolean => offerKeys(c) && offerLettersOf(c.ui, c.chips);
/** **The offer as the card draws it**: the `→` where you stand on it and its letters where they run — both on the reading
 *  the keys take, so mid-turn neither is drawn (`engine/session.ts`). */
export const offerShown = (c: OfferContext): { readonly on: number | null; readonly letters: boolean } => ({ on: stoodOn(c), letters: lettersRun(c) });

/** A chip's key (T19 row 2): the letter under the latest reply, where its letters run (`lettersRun`), runs the line the
 *  chip stands for, as if typed (`line`, pass 4 §2). Any other letter is typed, as it always was. */
export const chipKey = (c: OfferContext & Pick<KeyContext, 'input'>): Command[] | null => {
  if (!lettersRun(c)) return null;
  const chip = c.chips.find((x) => x.key === c.input);
  return chip === undefined ? null : [{ type: 'line', text: chip.line }];
};

/** The option at `index` taken: its line, as its letter would run it — past the options, `Not now`, which puts the offer
 *  away as its Esc does (`keymap-escape.ts turnEscape`). */
const taken = (d: NonNullable<ReturnType<typeof decisionOf>>, index: number, at: number | undefined): Command[] | null => {
  const option = d.options[index];
  if (option !== undefined) return [{ type: 'line', text: option.line }];
  return at === undefined ? null : [patch({ offerShut: at })];
};

/** The number a key is, where the card draws it: `1` to its last option's, `Not now` included; null for any other key. */
const numberOf = (input: string, d: NonNullable<ReturnType<typeof decisionOf>>): number | null => {
  const n = /^[1-9]$/u.test(input) ? Number(input) : 0;
  return n >= 1 && n <= d.options.length + 1 ? n - 1 : null;
};

/** Whether an offered line starts something no key takes back: a command the table declares as spending, publishing
 *  or deleting, or words for the model, which start paid work. */
const weighty = (line: string): boolean => route(line).kind !== 'command' || commandNamed(line.trim().split(/\s+/u)[0] ?? '')?.weighs !== undefined;

/** Such a line is never one key: its number steps onto it, and the same number or Enter takes it. */
const numbered = (d: NonNullable<ReturnType<typeof decisionOf>>, o: { readonly at: number; readonly number: number; readonly on: number | null }): Command[] | null => {
  const option = d.options[o.number];
  return option !== undefined && weighty(option.line) && o.on !== o.number ? [patch({ offerOn: { at: o.at, index: o.number } })] : taken(d, o.number, o.at);
};

/** `↑`/`↓` on the offer you stand on: the `→` walks down to `Not now` — a row of chips that asks nothing has one place
 *  — and `↑` off the first gives the keys back to the line (an index under zero, `offerOnOf`). */
const walked = (c: OfferContext & Pick<KeyContext, 'key'>, o: { readonly at: number; readonly on: number }): Command[] | null => {
  if (!c.key.upArrow && !c.key.downArrow) return null;
  const last = decisionOf(c.chips)?.options.length ?? 0;
  return [patch({ offerOn: { at: o.at, index: Math.min(last, o.on + (c.key.upArrow ? -1 : 1)) } })];
};

/** **The offer's own keys on an empty line**: a number takes its option at once, as the reference dialogs take one
 *  (the owner, 2026-11-30: "let numbers choose straight away" — pressed before `↓`, a number did nothing). `↓` steps
 *  onto it, and from there ↑/↓ walk the `→`. Until you step on, ↑ is the line's own (history, a waiting line). A letter
 *  is still typed (`lettersRun`), and a digit after anything typed is typed: this runs only on an empty line
 *  (`keymap-cockpit.ts emptyDraftKey`). */
export const decisionKey = (c: OfferContext & Pick<KeyContext, 'key' | 'input'>): Command[] | null => {
  const at = c.chips[0]?.at;
  if (!offerKeys(c) || at === undefined) return null;
  const decision = decisionOf(c.chips);
  const number = decision === null ? null : numberOf(c.input, decision);
  const on = offerOnOf(c.ui, c.chips);
  if (decision !== null && number !== null) return numbered(decision, { at, number, on });
  if (on === null) return c.key.downArrow ? [patch({ offerOn: { at, index: 0 } })] : null;
  return walked(c, { at, on });
};

/** **The decision's Enter** (the design, 2026-10-22): the option `→` stands on, as its number would — and nothing at
 *  all until you have stepped onto the offer: Enter on an empty line never acts by itself. */
export const decisionEnter = (c: OfferContext): Command[] | null => {
  const on = stoodOn(c);
  const decision = on === null ? null : decisionOf(c.chips);
  return decision === null || on === null ? null : taken(decision, on, c.chips[0]?.at);
};
