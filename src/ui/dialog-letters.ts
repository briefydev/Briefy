// **A key of a dialog with no box may also begin a line.** One that only turns a page or moves a mark acts at once, and is
// put in front of the line if more follows. One that does anything else — files a task, picks a model, runs a command —
// waits for the next key (`engine/inputs.ts`), so a line that starts with it does nothing but become text.
import { routeKey, type Command, type KeyContext, type Ui } from './keymap.js';
import { unboxed } from './keymap-stack.js';
import { OPTION_DIGITS } from './keys.js';
import { topModal } from './modal-stack.js';
import { taskModelPicker } from './task-setup.js';

/** `waits`: it does more than change what is drawn. `lit`: the row it stands for. */
type DialogLetter = { readonly waits: boolean; readonly lit: Partial<Ui> };

const begins = (cmd: Command): boolean => cmd.type === 'edit' && cmd.action.type === 'insert';

/** What the dialog on top does with this letter, or null where it has no use for it. `/` and what follows it are its search. */
export const letterAtDialog = (c: KeyContext): DialogLetter | null => {
  if (!unboxed(topModal(c)) || c.input.length !== 1 || c.input === '/' || (c.ui.pickQuery ?? null) !== null || taskModelPicker(c.ui)) return null;
  const commands = routeKey(c);
  if (commands.length === 0 || commands.some(begins)) return null;
  const pick = commands.find((cmd) => cmd.type === 'pick');
  return { waits: commands.some((cmd) => cmd.type !== 'patch'), lit: pick === undefined ? {} : { pick: pick.index } };
};

/** Different letters typed as one are a word, even where each is a key: the same one again is a page turned back. */
export const isWord = (text: string): boolean => new Set(text).size > 1 && Array.from(text).some((ch) => !OPTION_DIGITS.includes(ch));
