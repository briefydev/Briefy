import type { Command, KeyContext } from './keymap.js';
import { patch } from './keymap-cmd.js';
import { deckTaken, deckFile } from './deck.js';
export const popupKey = (c: KeyContext): Command[] | null => {
  if (c.popup === null) return null;
  const help = popupHelp(c);
  if (help !== null) return help;
  if (c.key.tab) return deckTaken(c) ?? [{ type: 'complete' }];
  const file = deckFile(c);
  if (file !== null) return file;
  if (!c.key.upArrow && !c.key.downArrow) return null;
  return [patch({ menuIndex: Math.max(0, Math.min(c.popup.items.length - 1, c.popup.index + (c.key.upArrow ? -1 : 1))) })];
};
const popupHelp = (c: KeyContext): Command[] | null => {
  // Past the name, `?` is part of what is being said to the command.
  if (c.input !== '?' || c.popup?.kind !== 'menu' || c.editor.text.includes(' ') || c.key.ctrl || c.key.meta) return null;
  const item = c.popup.items[c.popup.index];
  return typeof item === 'object' ? [{ type: 'edit', action: { type: 'clear' } }, { type: 'line', text: `/help ${item.label}` }] : [];
};
