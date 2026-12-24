// A letter a dialog uses is also the first letter of a line. The dialog acts on it at once; when more of a word follows,
// the letters it used go to the composer in front of it, so the line you typed is whole.
import { burst } from './chords.js';
import { routeKey, type Command, type KeyContext, type KeyFlags } from './keymap.js';
import { usedByDialog } from './keymap-stack.js';

/** Keys closer together than this are one word: a page is not turned and left again so fast, and letters are typed faster. */
export const WORD_MS = 500;

const inserts = (commands: readonly Command[], text: string): boolean => commands.some((cmd) => cmd.type === 'edit' && cmd.action.type === 'insert' && cmd.action.text === text);

type Pressed = { readonly input: string; readonly key: KeyFlags; readonly named: string };

/** `routeKey` for each key as it comes, with the letters the dialog on top has just used remembered from key to key. */
export const createWholeWord = (context: (input: string, key: KeyFlags, named?: string) => KeyContext): ((pressed: Pressed, run: (c: Command) => void) => void) => {
  let used = { text: '', at: -Infinity };
  const routed = (c: KeyContext): readonly Command[] => {
    const before = c.now - used.at < WORD_MS ? used.text : '';
    const commands = routeKey(c);
    const whole = before + c.input;
    const letter = usedByDialog(c, commands);
    used = letter ? { text: whole, at: c.now } : { text: '', at: -Infinity };
    // A blank the dialog has no use for goes on with the word as a letter does.
    const more = inserts(commands, c.input) || (c.input === ' ' && commands.length === 0);
    return before !== '' && more ? routeKey({ ...c, input: whole }) : commands;
  };
  return ({ input, key, named }, run) => {
    // A named key — an F-key, a shifted arrow — is never part of a burst, so its name travels only when the
    // burst is the one key itself; that is the whole of what the passthrough needs it for.
    const keys = burst(input, key);
    for (const b of keys) for (const c of routed(context(b.input, b.key, keys.length === 1 ? named : ''))) run(c);
  };
};
