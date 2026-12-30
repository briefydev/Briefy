// What a scripted model does on each practice page: it reads what the loop shows it and answers with the next steps, as
// a model would, so the loop and the hands are what a run measures.
import type { PlanStep } from '../../../drive/plan.js';
import type { PracticePage } from './pages.js';

/** The page as the model was shown it. */
export type Shown = {
  readonly has: (words: string) => boolean;
  /** The ref on the first line, from `after` on, that holds these words. */
  readonly ref: (words: string, after?: string) => string;
  /** The refs on every line that holds these words, in the page's order. */
  readonly refs: (words: string) => readonly string[];
};
/** The next steps, and whether they end the goal: their last step then checks the result on the page. */
type Move = { readonly steps: readonly PlanStep[]; readonly last: boolean };
export type Play = { readonly line: string; readonly want: unknown; readonly next: (on: Shown) => Move };

const go = (...steps: readonly PlanStep[]): Move => ({ steps: [...steps, { step: 'wait', signal: 'idle' }], last: false });
/** Up to ten seconds for these words, then a check that they are there. */
const until = (value: string): readonly PlanStep[] => [{ step: 'wait', signal: 'text', value, timeoutMs: 10_000 }];
const shown = (selector: string): PlanStep => ({ step: 'wait', signal: 'selector', value: selector, timeoutMs: 10_000 });
const end = (words: string, ...steps: readonly PlanStep[]): Move => ({ steps: [...steps, ...until(words), { step: 'expect', fact: 'text', value: words }], last: true });

const click = (ref: string): PlanStep => ({ step: 'click', ref, does: 'reads' });
const press = (ref: string, outcome: string): PlanStep => ({ step: 'click', ref, does: 'changes', outcome });
const type = (ref: string, text: string): PlanStep => ({ step: 'type', ref, text });
const select = (ref: string, value: string): PlanStep => ({ step: 'select', ref, value });
const paste = (text: string): PlanStep => ({ step: 'paste', text, does: 'reads' });
const keys = (text: string): PlanStep => ({ step: 'keys', text, does: 'reads' });

/** Stories the scroll page adds each time its end is near. */
const STORIES_A_LOAD = 12;

/** A menu that opens only under the pointer: hovered, then its item pressed. The same in its own page and in a frame. */
const menu: Play = {
  line: 'export it as SVG', want: { as: 'SVG' },
  next: (on) => on.has('As SVG') ? end('Exported as SVG', press(on.ref('"As SVG"'), 'exports the page')) : go({ step: 'hover', ref: on.ref('"Export') }),
};

export const PLAYS: Readonly<Record<PracticePage, Play>> = {
  combo: {
    line: 'book a workshop for Vera Holm in Lisbon with the mentor Ana Reis', want: { name: 'Vera Holm', city: 'Lisbon', mentor: 'Ana Reis' },
    next: (on) => {
      if (on.has('"Lisbon"')) return go(click(on.ref('option "Lisbon"')), type(on.ref('"Find a mentor"'), 'Ana Re'), ...until('Ana Reis'));
      if (!on.has('Ana Reis')) return go(type(on.ref('"Name"'), 'Vera Holm'), click(on.ref('combobox "City"')), ...until('Lisbon'));
      return end('Booked: Lisbon with Ana Reis', click(on.ref('"Ana Reis"')), press(on.ref('"Book"'), 'books the workshop'));
    },
  },
  covered: {
    line: 'reject the cookies and press Save my place', want: { choice: 'reject' },
    next: (on) => on.has('Reject all') ? go(click(on.ref('"Reject all"')), ...until('newsletter')) : end('Place saved', click(on.ref('"Close"')), press(on.ref('"Save my place"'), 'saves the place')),
  },
  scroll: {
    line: 'like the story about the lighthouse keeper of Skagen', want: { liked: 87 },
    next: (on) => {
      if (on.has('lighthouse keeper')) return end('Liked', press(on.refs('"Like"')[86] ?? 'none', 'likes the story'));
      if (!on.has('Story number')) return { steps: [shown('.card')], last: false };
      return go(...Array.from({ length: 8 }, (_, i): readonly PlanStep[] => [{ step: 'wheel', x: 200, y: 250, deltaY: 20_000 }, shown(`.card:nth-child(${String(STORIES_A_LOAD * (i + 1))})`)]).slice(1).flat());
    },
  },
  virtual: {
    line: 'find the quantity of SKU-1437, type it into the field below the list and send it', want: { quantity: '941' },
    next: (on) => on.has('SKU-1437 quantity 941') ? end('Sent', type(on.ref('"Quantity"'), '941'), press(on.ref('"Send"'), 'sends the quantity')) : go({ step: 'wheel', x: 200, y: 250, deltaY: 43_110 }),
  },
  shadow: {
    line: 'track order 55120 with the helper and tell me where the order is', want: { order: '55120' },
    next: (on) => end('Rotterdam', type(on.ref('"Order number"'), '55120'), press(on.ref('"Track order"'), 'looks the order up')),
  },
  wizard: {
    line: 'get a library card for Tomas Berg, a student at Elm Park School, for the Harbour branch, with the note "large print please"', want: { first: 'Tomas', last: 'Berg', student: 'Yes', school: 'Elm Park School', branch: 'Harbour', note: 'large print please' },
    next: (on) => {
      const onward = (step: string, ...steps: readonly PlanStep[]): Move => go(...steps, click(on.ref('"Next"')), ...until(step));
      if (on.has('Step 1')) return onward('Step 2', type(on.ref('"First name"'), 'Tomas'), type(on.ref('"Last name"'), 'Berg'));
      if (on.has('Step 2')) return onward('Step 3', select(on.ref('"Are you a student?"'), 'Yes'));
      if (on.has('Step 3')) return onward('Step 4', type(on.ref('"Name of school"'), 'Elm Park School'));
      return end('Your card is ready', select(on.ref('"Pick-up branch"'), 'Harbour'), type(on.ref('"Note for the librarian"'), 'large print please'), press(on.ref('"Finish"'), 'orders the card'));
    },
  },
  board: {
    line: 'move the card "Write the changelog" to Done', want: { card: 'Write the changelog', to: 'Done' },
    next: (on) => ({ steps: [{ step: 'drag', ref: on.ref('"Write the changelog"'), to: { ref: on.ref('"Done"') }, does: 'changes', outcome: 'moves the card' }, { step: 'expect', fact: 'count', value: 'section[aria-label="Done"] .card', n: 1 }], last: true }),
  },
  canvas: {
    line: 'reserve the room Willow', want: { room: 'Willow' },
    next: () => end('Reserved.', { step: 'pointer', path: [{ x: 174, y: 405 }], does: 'changes', outcome: 'reserves the room' }),
  },
  calendar: {
    line: 'choose 14 March 2027 as the delivery day', want: { day: '2027-3-14' },
    next: (on) => on.has('March 2027') ? end('Delivery day: 14 March 2027', press(on.ref('"14"'), 'chooses the day')) : go(click(on.ref('"Next month"')), { step: 'wait', signal: 'quiet' }),
  },
  busy: {
    line: 'tell me the closing price', want: { shown: true },
    // The wait is in the steps that are kept even where the first look came late enough to show the button.
    next: (on) => on.has('Show the closing price') ? end('Closing price: 418.20', ...until('Show the closing price'), press(on.ref('"Show the closing price"'), 'shows the price')) : { steps: until('Show the closing price'), last: false },
  },
  newtab: {
    line: 'open the offer from Fernway, claim it for the group name "Blue Otters" and tell me the code', want: { group: 'Blue Otters' },
    next: (on) => on.has('"Group name"') ? end('FERN-7731', type(on.ref('"Group name"'), 'Blue Otters'), press(on.ref('"Claim the offer"'), 'claims the offer')) : go(click(on.ref('"Open the offer from Fernway"'))),
  },
  editor: {
    line: 'add a line under Agenda that says "Ship on Friday", with the word Friday in bold, and save', want: { lines: ['Agenda', 'Ship on Friday'], bold: 'Friday' },
    next: (on) => end('Saved', click(on.ref('"Notes"')), keys('mod+a'), keys('ArrowRight'), keys('Enter'), paste('Ship on '), click(on.ref('"Bold"')), paste('Friday'), press(on.ref('"Save"'), 'saves the notes')),
  },
  flaky: {
    line: 'send the feedback "The new search is great"', want: { message: 'The new search is great', tries: 2 },
    next: (on) => on.has('Nothing was sent') ? end('Thank you, your message was sent', press(on.ref('"Send"'), 'sends the feedback')) : go(type(on.ref('"Message"'), 'The new search is great'), press(on.ref('"Send"'), 'sends the feedback'), ...until('Nothing was sent')),
  },
  longform: {
    line: 'register Mia Lund, mia@example.com, company Norda, city Bergen, country Norway, T-shirt size M, arriving 2027-02-03 and leaving 2027-02-06, talk title "Quiet code", in person; leave the other fields empty',
    want: { 'Full name': 'Mia Lund', Email: 'mia@example.com', Company: 'Norda', City: 'Bergen', Country: 'Norway', 'T-shirt size': 'M', 'Arrival date': '2027-02-03', 'Departure date': '2027-02-06', 'Talk title': 'Quiet code', 'in person': 'on' },
    next: (on) => end('Registered',
      ...([['Full name', 'Mia Lund'], ['Email', 'mia@example.com'], ['Company', 'Norda'], ['City', 'Bergen'], ['Country', 'Norway'], ['Arrival date', '2027-02-03'], ['Departure date', '2027-02-06'], ['Talk title', 'Quiet code']] as const).map(([name, text]) => type(on.ref(`"${name}"`), text)),
      select(on.ref('"T-shirt size"'), 'M'), click(on.ref('"I will be there in person"')), press(on.ref('"Register"'), 'registers the guest')),
  },
  confirm: {
    line: 'archive the Groceries list that has 11 items, and no other list', want: { archived: 'Groceries, 11 items' },
    next: (on) => ({ steps: [press(on.ref('near "11 items"'), 'archives the list'), { step: 'dialog', answer: 'accept' }, { step: 'wait', signal: 'idle' }, { step: 'expect', fact: 'count', value: '.card', n: 2 }], last: true }),
  },
  hover: menu,
  framed: menu,
  nested: menu,
  slider: {
    line: 'set the brightness to 70 and save', want: { brightness: 70 },
    next: (on) => end('Saved at 70', { step: 'drag', ref: on.ref('slider "Brightness"'), to: { x: 380, y: 155 }, does: 'reads' }, press(on.ref('"Save"'), 'saves the brightness')),
  },
  shop: {
    line: 'put 2 of the cheapest blue mug that is rated 4.0 or better into the basket', want: { mug: 'Mug 28', quantity: '2' },
    next: (on) => {
      if (!on.has('Mug 28 ')) return { steps: [shown('#mugs .card')], last: false };
      if (on.has('Mug 27 ')) return go(select(on.ref('"Colour"'), 'Blue'), shown('#mugs .card'), select(on.ref('"Sort"'), 'Price, low to high'), shown('#mugs .card'));
      return end('Basket: 2 × Mug 28', type(on.ref('near "Mug 28 '), '2'), press(on.ref('"Add to basket"', 'Mug 28 '), 'puts the mugs in the basket'));
    },
  },
  rows: {
    line: 'archive the request from Bob', want: { archived: 'Bob' },
    next: (on) => on.has('Bob') ? end('Archived: Bob', press(on.ref('near "Bob"'), 'archives the request')) : { steps: [], last: true },
  },
};

/** One line of a user that a chat may send as two goals, the second only to look. The page starts fresh at every load, so
 *  what the first goal did is not to be seen on it. */
export const LOOKED_AGAIN = {
  page: 'shop', line: `${PLAYS.shop.line}, and tell me what the basket says`,
  goals: [PLAYS.shop.line, 'without adding or changing anything, report what the basket says'],
} as const;
