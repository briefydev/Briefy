// Cards follow their work (the owner, 2026-10-05). A card is drawn with the task it belongs to, not on whatever tab is
// open: a browser permission #N's CLI asked for was drawn on the Briefy tab, because the bar's `ctrl+q to answer`
// from #N's CLI went there (row 64's toggle). Now a card's **home** is the tab whose pane shows its task, else the
// Briefy tab; a card no task raised answers your own line, and stays where you are. On its home a card opens at once,
// over a CLI whose keys you hold it waits for a breakpoint (`breakpoint.ts`), and anywhere else it marks its home's
// chip and says one line on the bar. The Briefy tab stays the inbox: every card,
// oldest first. `ctrl+q` answers the card the bar names, here, from anywhere — `summon` — and only with none waiting
// is it row 64's toggle. Pure: the cards and the state in, the card and the commands out (R7).
import { panesIn, type Cockpit } from './cockpit-tree.js';
import { holdingKeys } from './breakpoint.js';
import type { Command, Ui } from './keymap.js';
import { patch } from './keymap-cmd.js';
import type { Question } from './state.js';

/** Where on the strip a tab shows this task in one of its panes, or -1 where none does. */
export const tabShowing = (cockpit: Pick<Cockpit, 'tabs'>, taskId: string): number => cockpit.tabs.findIndex((t) => panesIn(t.tree).some((id) => t.panes[id]?.subject === taskId));

/** A card's home: the tab that shows its task, or null — the Briefy tab — for a task no tab shows, or no task. */
export const homeOf = (cockpit: Pick<Cockpit, 'tabs'>, q: Pick<Question, 'taskId'>): number | null => {
  const at = q.taskId === undefined ? -1 : tabShowing(cockpit, q.taskId);
  return at < 0 ? null : at;
};

type Where = Pick<Ui, 'cockpit' | 'summoned'> & Partial<Pick<Ui, 'cardHidden' | 'answering'>> & Typing;
type Typing = Partial<Pick<Ui, 'newTask' | 'newPick' | 'commandForm'>>;

/** What is typed in the `+` box while it is up: its line, the key it asks for, its panel's filter. */
const boxWords = ({ newTask = null, newPick }: Typing): string => (newTask === null ? '' : `${newTask}${newPick?.key ?? ''}${newPick?.panel?.filter ?? ''}`);

/** **Words you are typing in a box you opened** — the `+` box's line, a command form's field — as a draft in the composer
 *  is: a card that arrives meanwhile waits for them and is named on the bar, but Briefy's own ask for a key (`cardHere`). Drawn over the box, its next letters were
 *  answers: `a` a standing grant, `k` a kill (2026-11-24). */
export const typingIn = (ui: Typing): boolean => {
  const form = ui.commandForm ?? null;
  return boxWords(ui).trim() !== '' || (form !== null && form.editing !== null && form.editor.text.trim() !== '');
};

/** The card drawn where you are: the one you summoned; on the Briefy tab the oldest; on a worker tab the oldest whose
 *  home it is, or one no task raised — Briefy's own, a plan or the git card, answers the line you just typed, so it is
 *  where you typed it. Over a CLI whose keys you hold it is still not drawn — `modal-stack.ts cardShown` asks that. */
export const cardHere = (cards: readonly Question[], ui: Where): Question | null => {
  // Briefy's own ask for a key is before any other, and over a box's words: hidden under either, a pasted key was the line's.
  const up = cards.filter((q) => ui.cardHidden !== q.questionId), key = up.find((q) => q.secret === true && q.taskId === undefined);
  // One being answered in words keeps its line until then: its words would be the key.
  if (key !== undefined && !up.some((q) => q !== key && q.questionId === ui.answering)) return key;
  const summoned = (ui.summoned ?? null) === null ? undefined : cards.find((q) => q.questionId === ui.summoned);
  if (summoned !== undefined) return summoned;
  if (typingIn(ui)) return null;
  if (ui.cockpit.front) return cards[0] ?? null;
  return cards.find((q) => q.taskId === undefined || homeOf(ui.cockpit, q) === ui.cockpit.at) ?? null;
};

/** On the Briefy tab a card waits only under a box being typed in. */
const frontAsks = (cards: readonly Question[], here: Question | null, ui: Typing): Question | null => (here === null && typingIn(ui) ? (cards[0] ?? null) : null);

/** The card that waits for you and is not drawn: what the bar names and `ctrl+q` opens in place. Over a CLI whose keys
 *  you hold, this tab's own card first, and only at a breakpoint; anywhere but the Briefy tab, the oldest elsewhere
 *  while nothing of this tab's is up. Null on the Briefy tab — every card opens there, once no box is being typed in. */
export const cardAsks = (cards: readonly Question[], ui: Where & Pick<Ui, 'focus' | 'attached'>, o: { readonly breakpoint: boolean }): Question | null => {
  const here = cardHere(cards, ui);
  if (ui.cockpit.front) return frontAsks(cards, here, ui);
  if (!holdingKeys(ui)) return here === null ? (cards[0] ?? null) : null;
  return o.breakpoint ? (here ?? cards[0] ?? null) : null;
};

/** Who asks, as the bar names it: `#N`, or Briefy for a card no task raised. */
export const askerOf = (q: Pick<Question, 'taskId'>): string => (q.taskId === undefined ? 'briefy' : `#${q.taskId}`);

/** The card opened here, on no tab jump. Over a CLI whose keys you hold the keys come off it while you answer and go
 *  back to it after (`keysBack`) — the program hears the focus leave and come back, and is not detached. */
export const summon = (ui: Pick<Ui, 'focus' | 'attached'>, q: Question): readonly Command[] => [
  patch({ summoned: q.questionId, cardHidden: null, choice: 0, answering: null, modalScroll: 0, ...(holdingKeys(ui) && ui.attached !== null ? { focus: 'input', keysBack: ui.attached } : {}) }),
];

/** What gives the keys back to the CLI they came off for a summoned card, once that card is answered or put away — or
 *  forgets the way back when you went elsewhere meanwhile. Null while there is nothing to do. */
export const keysBack = (ui: Pick<Ui, 'keysBack' | 'summoned' | 'attached' | 'focus' | 'cardHidden'>, cards: readonly Question[]): Partial<Ui> | null => {
  if ((ui.keysBack ?? null) === null) return null;
  const up = (ui.summoned ?? null) !== null && ui.cardHidden !== ui.summoned && cards.some((q) => q.questionId === ui.summoned);
  if (ui.attached !== ui.keysBack || ui.focus === 'pty') return { keysBack: null, summoned: null };
  return up ? null : { keysBack: null, summoned: null, focus: 'pty' };
};

/** The worker tabs a card waits on, by where they are on the strip: their chip wears the mark. */
export const tabsAsked = (cards: readonly Question[], cockpit: Pick<Cockpit, 'tabs'>): ReadonlySet<number> =>
  new Set(cards.map((q) => homeOf(cockpit, q)).filter((at): at is number => at !== null));
