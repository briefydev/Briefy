// What a terminal sends for a key, as data (UITodo WP-B4). The escape sequences every terminal since xterm has
// used for the arrows, the function keys and the editing keys, and the kitty protocol's codepoints for the keys
// that have no character. The names are the ones the keymap was built against; nothing here decides anything.

/** `ESC [ … ` and `ESC O …` sequences, less the leading escapes, the modifier and any meaningless `1;`. */
export const NAMES: Readonly<Record<string, string>> = {
  OP: 'f1', OQ: 'f2', OR: 'f3', OS: 'f4',
  '[P': 'f1', '[Q': 'f2', '[R': 'f3', '[S': 'f4',
  '[11~': 'f1', '[12~': 'f2', '[13~': 'f3', '[14~': 'f4',
  '[[A': 'f1', '[[B': 'f2', '[[C': 'f3', '[[D': 'f4', '[[E': 'f5',
  '[15~': 'f5', '[17~': 'f6', '[18~': 'f7', '[19~': 'f8', '[20~': 'f9', '[21~': 'f10', '[23~': 'f11', '[24~': 'f12',
  '[A': 'up', '[B': 'down', '[C': 'right', '[D': 'left', '[E': 'clear', '[F': 'end', '[H': 'home',
  OA: 'up', OB: 'down', OC: 'right', OD: 'left', OE: 'clear', OF: 'end', OH: 'home',
  '[1~': 'home', '[2~': 'insert', '[3~': 'delete', '[4~': 'end', '[5~': 'pageup', '[6~': 'pagedown',
  '[[5~': 'pageup', '[[6~': 'pagedown',
  '[7~': 'home', '[8~': 'end',
  '[a': 'up', '[b': 'down', '[c': 'right', '[d': 'left', '[e': 'clear',
  '[2$': 'insert', '[3$': 'delete', '[5$': 'pageup', '[6$': 'pagedown', '[7$': 'home', '[8$': 'end',
  Oa: 'up', Ob: 'down', Oc: 'right', Od: 'left', Oe: 'clear',
  '[2^': 'insert', '[3^': 'delete', '[5^': 'pageup', '[6^': 'pagedown', '[7^': 'home', '[8^': 'end',
  '[Z': 'tab',
};

/** rxvt's shifted and controlled forms carry the modifier in the final byte rather than a parameter. */
export const SHIFTED: ReadonlySet<string> = new Set(['[a', '[b', '[c', '[d', '[e', '[2$', '[3$', '[5$', '[6$', '[7$', '[8$', '[Z']);
export const CONTROLLED: ReadonlySet<string> = new Set(['Oa', 'Ob', 'Oc', 'Od', 'Oe', '[2^', '[3^', '[5^', '[6^', '[7^', '[8^']);

/** A key that is not a character: its name reaches the flags and nothing reaches the draft. */
export const NAMED_KEYS: ReadonlySet<string> = new Set([...Object.values(NAMES), 'backspace']);

/** The kitty protocol's codepoints for the keys that have no character. Return (13) and space (32) are
 *  characters and are handled before this table. */
export const KITTY_NAMES: Readonly<Record<number, string>> = {
  27: 'escape',
  9: 'tab',
  127: 'backspace',
  8: 'backspace',
  57358: 'capslock', 57359: 'scrolllock', 57360: 'numlock', 57361: 'printscreen', 57362: 'pause', 57363: 'menu',
  57376: 'f13', 57377: 'f14', 57378: 'f15', 57379: 'f16', 57380: 'f17', 57381: 'f18', 57382: 'f19', 57383: 'f20',
  57399: 'kp0', 57400: 'kp1', 57401: 'kp2', 57402: 'kp3', 57403: 'kp4', 57404: 'kp5', 57405: 'kp6', 57406: 'kp7', 57407: 'kp8', 57408: 'kp9',
  57414: 'kpenter', 57417: 'kpleft', 57418: 'kpright', 57419: 'kpup', 57420: 'kpdown', 57421: 'kppageup', 57422: 'kppagedown', 57423: 'kphome', 57424: 'kpend',
  57441: 'leftshift', 57442: 'leftcontrol', 57443: 'leftalt', 57444: 'leftsuper', 57447: 'rightshift', 57448: 'rightcontrol', 57449: 'rightalt', 57450: 'rightsuper',
};

/** The kitty protocol's enhanced legacy forms: `CSI 1 ; mods : event letter` and `CSI n ; mods : event ~`. */
export const KITTY_LETTERS: Readonly<Record<string, string>> = { A: 'up', B: 'down', C: 'right', D: 'left', E: 'clear', F: 'end', H: 'home', P: 'f1', Q: 'f2', R: 'f3', S: 'f4' };
export const KITTY_NUMBERS: Readonly<Record<number, string>> = { 2: 'insert', 3: 'delete', 5: 'pageup', 6: 'pagedown', 7: 'home', 8: 'end', 11: 'f1', 12: 'f2', 13: 'f3', 14: 'f4', 15: 'f5', 17: 'f6', 18: 'f7', 19: 'f8', 20: 'f9', 21: 'f10', 23: 'f11', 24: 'f12' };

/** The kitty modifier bits (the protocol sends them plus one). */
export const KITTY_SHIFT = 1;
export const KITTY_ALT = 2;
export const KITTY_CTRL = 4;
export const KITTY_SUPER = 8;
export const KITTY_META = 32;
