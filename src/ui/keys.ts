// The key map (R11): every key that means something is named once, here, as data — the help panel and E31
// read this table; the app routes keys by it. Adopted from the CLI developers already know.
export type Binding = { readonly keys: string; readonly action: string; readonly when: string };

export const BINDINGS: readonly Binding[] = [
  { keys: 'Enter', action: 'send · queue while a turn runs · on an empty line, a second or more after your last Enter, stop the answer and send the queued lines now · run the highlighted command', when: 'input' },
  { keys: '\\ Enter · ⇧Enter · ⌥Enter · ^J', action: 'newline (the first and last work in every terminal)', when: 'input' },
  { keys: 'Esc', action: 'back exactly one level: close the menu · stop addressing a worker · let the selection go. It never closes briefy — and in a worker\'s own terminal it is that program\'s Esc', when: 'always' },
  { keys: 'Esc Esc', action: 'clear the draft (kept in history)', when: 'input' },
  { keys: '^C', action: 'interrupt · clear · twice: quit', when: 'always' },
  { keys: '^D', action: 'quit (twice) · delete forward when there is text', when: 'input' },
  { keys: '↑ ↓ · ^P ^N', action: 'move a row inside a multi-line draft, keeping the column you were in, then history · ↑ on an empty line takes a queued line back', when: 'input' },
  { keys: 'Home End · ^A ^A · ⌥↑ ⌥↓', action: 'start and end of the line you are on (^A is the cockpit prefix, so ^A ^A is start-of-line) · the start and end of the whole draft', when: 'input' },
  { keys: '^V', action: 'the picture on your clipboard, into the draft', when: 'input' },
  { keys: '^E', action: 'the draft in your editor ($VISUAL, $EDITOR, else vi) — back into the composer as you saved it', when: 'input' },
  { keys: 'click the line you type on', action: 'the caret goes to that character — a row below the first is the line drawn there, not the start of the draft', when: 'input' },
  { keys: 'click a dialog', action: 'an answer, a row, a chord on its footer or an action does what that key does · a click outside it is Esc', when: 'always' },
  { keys: '^R', action: 'search history backwards: type to filter · ^R again is the next older · Tab takes it · Enter runs it', when: 'input' },
  { keys: '← → · ⌥← ⌥→ · ⌥B ⌥F', action: 'move the cursor · by word', when: 'input' },
  { keys: '^W ^U ^K · ⌥D · ^Y · ^_', action: 'kill word/line · kill forward · paste killed · undo', when: 'input' },
  { keys: '⌥Y', action: 'after ^Y: swap the pasted text for the kill before it (the kill ring)', when: 'input' },
  { keys: '^S', action: 'stash the draft · restore it', when: 'input' },
  { keys: '/', action: 'the command menu, as a dialog over the pane: type to filter · ↑↓ select · Enter runs it · Esc closes', when: 'input' },
  { keys: '@path · @5', action: 'mention a file (Tab completes) · a task', when: 'input' },
  { keys: '! command', action: 'run a shell command yourself; the lines you ran before complete it · the reply reads its output', when: 'input' },
  { keys: ':name', action: 'an emoji at two characters · Tab or Enter puts it in place', when: 'input' },
  { keys: '?', action: 'this help', when: 'empty input' },
  { keys: 'Tab · Enter', action: 'the guess at your next line, dim in the empty box after an answer: Tab takes it into the box, then Enter sends it · typing anything else drops it (/suggest on · off)', when: 'empty input' },
  { keys: '↓ then y m d r p', action: 'the offer under the last reply — `Merge? [m] · Diff [d]`: ↓ steps onto it, then its letter, its number or Enter takes an option · ↑ off the first or Esc gives the line back · until then every key is typed', when: 'empty input' },
  { keys: 'Tab · Shift+Tab', action: 'accept the suggestion · cycle the profile: manual · auto-edits · full-auto · plan', when: 'input' },
  { keys: '↑↓ Enter · 1-9 · Tab ←→', action: 'the picker (/model): walk and choose · a digit chooses · Tab or ←→ moves who it is for: briefy · worker · reviewer', when: 'picker' },
  // The cockpit's own chords (§3). `^A` is the only prefix, armed everywhere, and the suffix is herdr's.
  { keys: '^A then b d z x X o , c n p ; 0-9 v - h j k l H J K L [ r ? s t f a ←→↑↓ =', action: 'the cockpit: b folds the sidebar · d the diff pane — the board on the Briefy tab · z zoom · x close the pane · X the selected row leaves the crew · o the worker\'s checkout in your editor · , rename the worker in front of you · c new tab · n p next/previous tab · ; the tab you were on before, and again back here · 0 the Briefy tab · 1-9 a worker tab · v split beside · - split under · h j k l move the keys · H J K L swap panes · [ copy mode · r resize mode · ? these keys · s settings · t the timeline of the worker in front of you (↵ jumps to a turn · f forks a task from it) · f opens the workers filter dropdown · a attach to the selected worker · ←→↑↓ move the nearest edge a cell (shift: five) · = every edge back', when: 'always' },
  // The worker pane alive (T18): what a row of it answers, and the two keys that reach it from the composer.
  { keys: 'click a call · Enter on a hovered call · y · drag', action: 'a call\'s row opens or folds what is under it — a command\'s first three lines, all of them, none; a run of looking\'s line, its calls · Enter does the same on the row the pointer rests on · y copies the text a drag selected in a pane · ctrl+o (or /details) opens every fold, and shuts them again · /motion turns the shimmer and the star off and on', when: 'cockpit' },
  // The dock's own rows (T19 rows 6–7): the answer shape, a code block, a task id.
  { keys: 'click why ▸ · a code block\'s caption · #12 in a reply', action: 'the rest of the answer opens under its first line or table (again: shuts) · the block\'s lines are copied · the task is selected — Enter does the same on the row the pointer rests on', when: 'cockpit' },
  // The board beside the Briefy tab (2026-09-24): Tab or a click gives it the keys; its border turns the accent.
  { keys: '↑↓ · Enter · . · a chip\'s letter · Esc', action: 'the board: walk its rows — what needs you first, the longest waiting first — · open the lit row on a worker tab; one that waits on you is then yours, and back on the board the next one is lit · the lit row\'s menu, as a right click on it opens · run a chip the lit row shows, as the reply\'s own chip would · back to the chat — any other letter is typed in the chat · a click lights a row, a click on the lit row opens it', when: 'board' },
  { keys: '↑↓', action: 'move through rows, stopping at either end', when: 'board list' },
  { keys: 'Enter', action: 'open the worker, or chat if there is none', when: 'board list' },
  { keys: '.', action: 'open the selected row’s menu', when: 'board list' },
  { keys: 's', action: 'switch the selected task’s model and effort', when: 'board list' },
  { keys: 'n', action: 'new task', when: 'board list' },
  { keys: 'F2', action: 'new task, as + on the tab strip', when: 'always' },
  { keys: 'a chip’s letter', action: 'run the selected chip; d opens its changes', when: 'board list' },
  { keys: '1-9 · t', action: 'choose a displayed answer · answer in words', when: 'board list' },
  { keys: '/ · Backspace', action: 'start a filter · delete its last character; letters become filter text', when: 'board list' },
  { keys: 'Space · t', action: 'peek · tell a working worker, or a failed one by /resume; in peek: Space closes, Enter opens, t tells', when: 'board list' },
  { keys: 'x · m', action: 'mark/unmark · merge marked ready rows, or run the selected merge chip', when: 'board list' },
  { keys: '↑↓', action: 'select a file', when: 'changes pane' },
  { keys: 'Enter', action: 'open or close the whole diff', when: 'changes pane' },
  { keys: '↑↓', action: 'select a finding', when: 'review pane' },
  { keys: '↑↓', action: 'select a check', when: 'checks pane' },
  { keys: '[ ]', action: 'previous/next tab; exit Board filter or peek', when: 'board pane' },
  { keys: 'Tab', action: 'move the keys to the next pane', when: 'board pane' },
  { keys: 'Esc', action: 'back to Board; on Board: close peek, clear filter, clear marks, then chat', when: 'board pane' },
  { keys: '?', action: 'help; while filtering, use ^A ?', when: 'board pane' },
  { keys: 'a', action: 'attach to the selected worker: every key after it is the worker\'s, Esc included, until ^Q gives them back', when: 'worker selected' },
  { keys: '^L', action: 'redraw: back to the bottom, nothing open over the pane', when: 'always' },
  { keys: '^O', action: 'every fold open, in the chat and on the panes — what a card or a failure folds behind +N ▸, a cut, a run of looking — and shut again', when: 'always' },
  { keys: '^Z', action: 'undo the last thing that changed something, or say why it cannot be undone', when: 'always' },
  { keys: '^Space', action: 'the Deck: one fuzzy list over commands, tasks and files — Tab completes, Enter runs', when: 'always' },
  { keys: '^F', action: 'free the mouse: reporting off so your terminal selects text again, and back on', when: 'always' },
  { keys: '^G', action: 'review the selected task hunk by hunk; with nothing selected, open the waiting plan', when: 'always' },
  { keys: '⌥R', action: 'review the selected task, or the last one', when: 'input' },
  { keys: '⌥C', action: 'the constraints in force (/memory rule)', when: 'input' },
  { keys: '⌥E · → on a Deck file', action: 'the files screen: type to filter · ↑↓ · Enter mentions the file · PgUp PgDn scroll the preview', when: 'input' },
  { keys: 'j k · y n e d · esc q', action: 'move · keep · take it back · edit it yourself · dismiss · back to the cockpit', when: 'review' },
  { keys: 'click ▸ agents · /drive', action: 'start a CLI of your own to drive here, in its own copy of your repo: ▸ agents at the top right, or /drive alone, lists the ones open and the CLIs to start one on · /drive <cli> starts that one', when: 'always' },
  { keys: '^Q', action: 'Briefy and the CLI you drive, back and forth: in your agent\'s CLI, the first opens Briefy\'s line over it and the second the Briefy tab and its board — the CLI keeps running · in a worker\'s own terminal, the Briefy tab at once · on the Briefy tab, back into the CLI you left · on any other tab, the Briefy tab. Attached, every other key — Esc and chords included — is the CLI\'s, as in its own terminal', when: 'always' },
  { keys: 'PgUp PgDn · ^End', action: 'scroll the pane your keys are in · back to its live end', when: 'always' },
  { keys: '↑↓ Enter · y a n · 1-9 · v e · space', action: 'answer a card: walk and take · go to once, always, no (Enter takes it) · r: the rest of its session, a: always in this project, where the card offers them · take by number · view · edit — or space, then your words, which is the only way a typed line reaches a card', when: 'card' },
  { keys: 'click a row · click a pane · click a tab · click « »', action: 'a click on a repo moves the session there — on the one you are in, its board · on a worker selects it · on a pane moves the keys and its rule turns accent · on a chip picks that tab, and briefy stays at the strip\'s left, counting what needs you · < 3 and 12 > say how many tabs are out of sight that way, in the warn ink when one of them asks you · on the sidebar\'s « or » folds it · on the diff\'s « folds it · the pane title\'s Board tab goes back to the board · on the right rail\'s » brings it back', when: 'cockpit' },
  { keys: 'right click a row', action: 'the menu for that repo or worker: ↑↓ walk it, ⏎ runs the item it is on, Esc closes it', when: 'cockpit' },
  { keys: 'wheel · drag', action: 'the wheel scrolls whatever is under the pointer — either half of the sidebar, the transcript, the diff — three lines a notch · sideways (a trackpad, or shift and the wheel) it slides the diff\'s code when a line runs past the pane, and so do ← → while the diff has the keys · drag the sidebar\'s last column to resize it, or a border between two panes', when: 'cockpit' },
];

/** **A key is written the way the reference writes it** (P2): `shift+tab`, `ctrl+a a`, `enter`, `esc` — words a
 *  developer can read aloud, never `^A`, which is a manual's notation for a byte. One owner, because a status
 *  line that spells a chord one way and a help panel another is two answers to "which key?" (R7, R11).
 *
 *  The table above is the *help panel's* own vocabulary and keeps its glyphs — it is read as a table, next to
 *  the modifier symbols the keyboard itself is printed with. This is the vocabulary for a line of prose. */
/** A ctrl chord on a letter, as a line of prose says it. */
export const ctrlOf = (letter: string): string => `ctrl+${letter}`;

export const KEY = {
  cycle: 'shift+tab',
  attach: 'ctrl+a a',
  detach: 'ctrl+q',
  open: 'enter',
  help: '?',
  diff: 'd',
  merge: 'm',
  /** In a list of what briefy knows: `d` retires a memory or revokes a grant (pass 4 §1 — `/forget` and
   *  `/revoke` fold into the modal). It is the same letter `d` opens a diff with, on a surface where there is
   *  no diff to open: one letter for "the destructive one on the row you are on", which is what the reference's
   *  own lists spend `d` on. */
  forget: 'd',
  /** `w` on a memory opens `/why` on it: when it was kept, from where, and why. */
  why: 'w',
  /** Back to the live end of the region the keys are in — where the rows you have not read are (T62 row 2). */
  liveEnd: 'ctrl+end',
} as const;

export const OPTION_DIGITS: readonly string[] = ['1', '2', '3', '4', '5', '6', '7', '8', '9'];

export const MAX_TRANSCRIPT_LINES = 400;
