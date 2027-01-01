// The first thing on an empty pane (task row 54), and the dry run's captions. Two shapes of the same promise:
// the card offers to show the whole loop before anything is spent, and each caption says which part of it just
// happened. Kept apart from `conversation.ts`, which only places them.
import { wrapPlain } from '../markdown.js';
import { c, p, row, type Cell, type Ink, type Row } from '../paint/model.js';
import type { Ui } from '../keymap.js';
import type { Screen } from '../state.js';
import { topModal, type Facts } from '../modal-stack.js';
import { rowName } from './model-words.js';

/** One line of the empty pane: plain words, or a key and what pressing it does. */
export type Welcome = { readonly text: string; readonly key?: string; readonly ink?: Ink; /** The line without what it can spare, drawn where the whole card would not fit (`welcomeRows`). */ readonly short?: string };

/** What an empty conversation says to anyone past their first run: what to type, what happens to it, and where the keys
 *  are. **Three lines, in the quiet step** (§1) — a hint inside a pane, not a page. The keys it names are the cockpit's
 *  own. Its promise is what Briefy does (2026-12-12): the chat makes a small change itself, in the folder, and `^Z` takes
 *  it back (`tools/edit_file.ts`); bigger work is a worker's, on a branch, checked, reviewed and merged. */
export const WELCOME: readonly Welcome[] = [
  { text: 'Tell me what you want done — one line is enough.' },
  { text: 'Small changes I make right in your folder; ^Z undoes them. Bigger work gets its own branch, checks and a review before it merges.' },
  { text: '/ commands   ? keys   ^A ? chords   ⇧⇥ mode' },
];

/** What the first open says of the dial a new folder starts on (`shadow.ts DEFAULT_PROFILE`, README "Get started"), and
 *  the key that turns it. One row of the 49 columns an 80x24 pane has: its first form took three, and the card's
 *  greeting and `ready:` went off the top of a new user's pane with nothing installed (e163, 2026-12-11). */
export const FULL_AUTO = 'full-auto (⇧⇥) merges by itself; first push asks';

/** The same for someone past their first run, in a folder where full-auto is in force: nothing else on the pane says that
 *  finished work merges with no word from them. */
const MERGES_ITSELF: Welcome = { text: 'This folder is on full-auto: finished work merges by itself. ⇧⇥ changes that.' };

/** The welcome card (Zellij's rule: one question, Enter takes the default): what is already ready, and the one
 *  choice — watch the dry run, or skip it. Nothing is asked that a default can answer. Its two keys are offered only
 *  while nothing above it takes them (`held`): on the first open the CLI picker said `↵ choose` over `⏎ watch a
 *  one-minute dry run`, and Enter chose a CLI (walk 2, 2026-11-28). They are there the moment the picker is answered.
 *  No blank row stands above them: their key column sets them apart, and the card is the height that fit an 80x24 pane
 *  before the dial's line joined it — the room keeps its newest rows, so a taller card loses its top. */
/** What is ready, said after the model: who reviews agents' work, where the daemon names one. */
const readyLine = (found: readonly string[], o: { readonly review: string; readonly signedOut?: string | undefined }): Welcome => {
  const ready = o.signedOut === undefined ? found : found.slice(1), at = o.signedOut === undefined ? 1 : 0;
  const text = `ready: ${(o.review === '' ? ready : [...ready.slice(0, at), o.review, ...ready.slice(at)]).join(', ')}`;
  return { text, ink: 't3', ...(o.review === '' ? {} : { short: `ready: ${ready.join(', ')}` }) };
};

const welcomeCard = (found: readonly string[], o: { readonly held?: boolean; readonly signedOut?: string; readonly review?: string | undefined } = {}): readonly Welcome[] => [
  { text: 'Hi — I am Briefy. I make small changes myself; your agents do the bigger work.', ink: 't1' },
  // The first of `found` is the model (`tour-routes.ts offered`). A CLI its own status calls signed out is not ready, and
  // the card said `ready:` over it until a first line failed (outside test, 2026-12-11).
  ...(o.signedOut === undefined ? [] : [{ text: `${o.signedOut} is signed out — pick it, then l on its card signs you in`, ink: 'warn' as const }]),
  readyLine(found, { review: o.review ?? '', signedOut: o.signedOut }),
  // Said before the first merge, not after it (outside test, 2026-12-11): on full-auto, work on GitHub goes out unasked.
  { text: FULL_AUTO, ink: 't3' },
  ...(o.held === true ? [] : [
    { key: '⏎', text: 'watch a free one-minute dry run first, on a throwaway repo' },
    { key: 'esc', text: 'skip it and type your own task' },
  ]),
];

/** **Nothing said in the room yet**: notes, and the daemon's own news — an event turn's note and the model-free reply
 *  and end its front writes under it (`state.ts confirmed`). The boot's news line ("Briefy’s plans and reviews run in
 *  your agents …") is such a turn, written before anyone types: counted as a reply, the first run's welcome card
 *  and its dry run were never drawn (first-time walk, 2026-11-28). */
export const quietRoom = (lines: Screen['lines']): boolean => {
  const news = new Set(lines.flatMap((l) => (l.kind === 'note' && l.news !== undefined ? [l.news] : [])));
  return lines.every((l) => l.kind === 'note' || ((l.kind === 'reply' || l.kind === 'ended') && news.has(l.turnId)));
};

/** **The welcome card ends where the room begins**: once anything is said in it, or any work stands on its board, the card
 *  is drawn no more (`conversation.ts transcriptBlocks`), so it takes no key either — an Enter meant for a card answered a
 *  moment before started the dry run twenty minutes into real work. `/tour` still runs it any time. */
export const welcomeOver = <S extends { readonly ui: Pick<Ui, 'welcome'>; readonly screen: Pick<Screen, 'lines'>; readonly tree: { readonly order: readonly string[] } }>(s: S): S =>
  (s.ui.welcome === null || (quietRoom(s.screen.lines) && s.tree.order.length === 0) ? s : { ...s, ui: { ...s.ui, welcome: null } });

const quietLines = (ui: Pick<Ui, 'profile' | 'shadow'>): { readonly lines: readonly Welcome[]; readonly key: string } =>
  ui.profile === 'full-auto' && ui.shadow.state !== 'shadow' ? { lines: [...WELCOME, MERGES_ITSELF], key: 'merges' } : { lines: WELCOME, key: '' };

/** The empty pane's lines, for whichever it is — the card while it is offered, the quiet lines after — and
 *  their memo key: the same facts draw the same rows. The card holds its keys while a dialog is on top of the stack,
 *  which the keys reach first (`modal-stack.ts topModal`, the one order the frame and the router share, R7). */
export const welcomeShown = (offer: { readonly found: readonly string[]; readonly review?: string } | null, f: Facts & { readonly ui: Pick<Ui, 'profile' | 'shadow'> }): { readonly lines: readonly Welcome[]; readonly key: string } => {
  const held = offer !== null && topModal(f) !== null;
  const on = f.fronts?.fronts.find((x) => x.selected);
  const signedOut = on?.login?.signedIn === false ? rowName(on) : undefined;
  return offer === null ? quietLines(f.ui) : { lines: welcomeCard(offer.found, { held, review: offer.review, ...(signedOut === undefined ? {} : { signedOut }) }), key: `${[...offer.found, offer.review].join('|')}|${String(held)}|${signedOut ?? ''}` };
};

const KEY_WIDTH = 5;
/** The space between a caption's `3/7` and its words. */
const GAP = 2;

/** The empty state is `subtext0` — one step brighter than the hints around it, because it is the only thing on the
 *  pane and has to be readable rather than merely present (§1). A key is drawn in the accent, in a column of its
 *  own, so the two choices read as two keys before they read as words. */
const linesRows = (lines: readonly Welcome[], width: number): readonly Row[] =>
  lines.flatMap((l) => {
    const lead: readonly Cell[] = l.key === undefined ? [] : [c('accent', l.key.padEnd(KEY_WIDTH))];
    const wrapped = wrapPlain(l.text, Math.max(1, width - (l.key === undefined ? 0 : KEY_WIDTH)));
    return (wrapped.length === 0 ? [''] : wrapped).map((t, i): Row => row('base', [...(i === 0 ? lead : l.key === undefined ? [] : [p(' '.repeat(KEY_WIDTH))]), c(l.ink ?? 't2', t)]));
  });
/** The lines as rows; `short`, each line that has a short form in it — what a room too low for the whole card draws
 *  (`conversation.ts transcriptBlocks`). */
export const welcomeRows = (lines: readonly Welcome[], width: number, o: { readonly short?: true } = {}): readonly Row[] =>
  linesRows(o.short === true ? lines.map((l) => ({ ...l, text: l.short ?? l.text })) : lines, width);

/** A caption: `3/7` in the accent (or the fail ink, where what happened is not what should have), then the line.
 *  The opening line has no number — it says what the dry run is before the first stage happens. */
export const stepRows = (s: { readonly n: number; readonly of: number; readonly text: string; readonly fail: boolean }, width: number): readonly Row[] => {
  const mark = s.n === 0 ? '▸' : `${String(s.n)}/${String(s.of)}`;
  const lead = mark.length + GAP;
  return wrapPlain(s.text, Math.max(1, width - lead)).map((t, i): Row => row('base', [i === 0 ? c(s.fail ? 'fail' : 'accent', mark.padEnd(lead)) : p(' '.repeat(lead)), c(s.fail ? 'fail' : 't1', t)]));
};

/** **The room's first row where earlier lines are not in it** (`state.ts Screen.older`), dim, where the welcome would
 *  stand: as the reference CLIs say it ("N previous messages", "Rendering latest messages"), a room that starts
 *  mid-conversation never passes for its start. It names no chord: none brings those lines back into the room. */
const OLDER = 'earlier conversation not shown';
export const olderRows = (): readonly Row[] => [row('base', [p('  '), c('t4', OLDER)])];
