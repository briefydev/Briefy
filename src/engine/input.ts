// The input decoder (UITodo WP-B4): stdin's bytes → the `{input, key}` the keymap already reads, plus the four
// things that are not keys — a bracketed paste, a mouse report, a focus change, a terminal's reply to a query.
// The key semantics are the ones the editor and the keymap were built against under the previous renderer
// (E61 chord parity): `\r` is `return` with the input `'\r'`; `\n` is the input `'\n'` with no flag; a control
// letter arrives as the letter with `ctrl`; `ESC x` is `x` with `meta`; an arrow is a flag with an empty input;
// a single uppercase letter sets `shift`. The kitty keyboard protocol (`CSI … u`) is decoded to the same shapes,
// so a chord means one thing whether or not the terminal speaks it.
//
// Chunk-based on purpose: a terminal hands a keypress over as one chunk, a paste as one chunk, and a lone `ESC`
// as a chunk of its own — so the parse never needs a clock, except for the one case the caller times: an
// escape that opened a sequence the terminal never finished (`flush`).
import type { KeyFlags } from '../ui/keymap.js';
import { CONTROLLED, KITTY_ALT, KITTY_CTRL, KITTY_LETTERS, KITTY_META, KITTY_NAMES, KITTY_NUMBERS, KITTY_SHIFT, KITTY_SUPER, NAMED_KEYS, NAMES, SHIFTED } from './input-table.js';

export type Input =
  | { readonly kind: 'key'; readonly input: string; readonly key: KeyFlags; /** The decoder's own name for the key, where it had one (`up`, `f7`, `tab`): what an F-key or a shifted arrow is, once its character is gone. */ readonly named: string }
  | { readonly kind: 'paste'; readonly text: string }
  /** An SGR mouse report, the escape stripped — the two forms the pointer already parses. */
  | { readonly kind: 'mouse'; readonly report: string }
  | { readonly kind: 'focus'; readonly focused: boolean }
  /** A terminal answering a query: the kitty flags (`CSI ? n u`), a DEC mode report (`CSI ? n ; m $ y`). */
  | { readonly kind: 'reply'; readonly text: string };

const ESC = '\u001b';
const DEL = '\u007f';
const PASTE_START = `${ESC}[200~`;
const PASTE_END = `${ESC}[201~`;
const FOCUS_IN = `${ESC}[I`;
const FOCUS_OUT = `${ESC}[O`;
const MOUSE = /^\u001b\[<\d+;\d+;\d+[Mm]$/u;
/** A terminal's answer to a CSI query: the kitty keyboard's `u`, DECRQM's `$y`, and DA1's `c` (T18 row 9: a
 *  terminal that draws sixel says so there). */
const REPLY = /^\u001b\[(?:\?[\d;:]*(?:u|\$y|c)|6;\d+;\d+t)$/u;
/** A terminal's answer to the kitty graphics query (T18 row 9): APC `_G`, terminated by ST, never typed. */
const APC_REPLY = /^\u001b_G[^\u001b]*\u001b\\$/u;
/** A terminal's answer to an OSC query — the pointer-shape protocol's `OSC 22 ; name ST` (T20). Terminated by
 *  BEL or ST, and never typed by a person. */
const OSC_REPLY = /^\u001b\]\d+;[^\u0007\u001b]*(?:\u0007|\u001b\\)$/u;
const BEL = '\u0007';
const KITTY = /^\u001b\[(\d+)(?:;(\d+)(?::(\d+))?(?:;([\d:]+))?)?u$/u;
const KITTY_SPECIAL = /^\u001b\[(\d+);(\d+):(\d+)([A-Za-z~])$/u;
const META_LETTER = /^\u001b([a-zA-Z0-9])$/u;
const FN_KEY = /^(?:\u001b+)(O|N|\[|\[\[)(?:(\d+)(?:;(\d+))?([~^$])|(?:1;)?(\d+)?([a-zA-Z]))/u;
const CSI_PARAM_FIRST = 0x30;
const CSI_PARAM_LAST = 0x3f;
const CSI_INTERMEDIATE_FIRST = 0x20;
const CSI_FINAL_FIRST = 0x40;
const CSI_FINAL_LAST = 0x7e;
const OPEN_BRACKET = 0x5b;
const SPACE = 32;
const RETURN = 13;
const CTRL_LAST = 26;
const CTRL_Z = '\u001a';
const LETTER_A = 'a'.charCodeAt(0);
const MODIFIER_CTRL = 4;
const MODIFIER_META = 10;
const MODIFIER_SHIFT = 1;
const SURROGATE_FIRST = 0xd800;
const SURROGATE_LAST = 0xdfff;
const CODEPOINT_MAX = 0x10ffff;
const ASTRAL = 0xffff;
/** `ESC ESC …`: the second escape is the meta key. */
const DOUBLED = 2;
/** The kitty event-type field: 1 press, 2 repeat, 3 release. */
const KITTY_RELEASE = 3;

/** What a sequence parsed to: a name the flags read, the modifiers, and — for a character — the text. */
type Parsed = { readonly name: string; readonly ctrl: boolean; readonly super: boolean; readonly meta: boolean; readonly shift: boolean; readonly kitty: boolean; readonly printable: boolean; readonly text: string };

const parsedOf = (o: Partial<Parsed>): Parsed => ({ name: '', ctrl: false, super: false, meta: false, shift: false, kitty: false, printable: false, text: '', ...o });

/** The single bytes with a name of their own, and each one's meta form after an escape. */
const EXACT: Readonly<Record<string, Parsed>> = {
  '\r': parsedOf({ name: 'return' }),
  [`${ESC}\r`]: parsedOf({ name: 'return', meta: true }),
  '\n': parsedOf({ name: 'enter' }),
  '\t': parsedOf({ name: 'tab' }),
  '\b': parsedOf({ name: 'backspace' }),
  [`${ESC}\b`]: parsedOf({ name: 'backspace', meta: true }),
  [DEL]: parsedOf({ name: 'backspace' }),
  [`${ESC}${DEL}`]: parsedOf({ name: 'backspace', meta: true }),
  [ESC]: parsedOf({ name: 'escape' }),
  [`${ESC}${ESC}`]: parsedOf({ name: 'escape', meta: true }),
  ' ': parsedOf({ name: 'space' }),
  [`${ESC} `]: parsedOf({ name: 'space', meta: true }),
};

const validPoint = (cp: number): boolean => cp >= 0 && cp <= CODEPOINT_MAX && !(cp >= SURROGATE_FIRST && cp <= SURROGATE_LAST);
const charOf = (cp: number): string => (validPoint(cp) ? String.fromCodePoint(cp) : '?');

const kittyMods = (mods: number): Pick<Parsed, 'ctrl' | 'meta' | 'shift' | 'super'> => ({ super: (mods & KITTY_SUPER) !== 0, ctrl: (mods & KITTY_CTRL) !== 0, shift: (mods & KITTY_SHIFT) !== 0, meta: (mods & (KITTY_META | KITTY_ALT)) !== 0 });

/** A kitty codepoint's name and text: a character prints itself, a named key prints nothing. */
const kittyName = (cp: number, text: string): Pick<Parsed, 'name' | 'printable' | 'text'> => {
  if (cp === SPACE || cp === RETURN) return { name: cp === SPACE ? 'space' : 'return', printable: true, text: text === '' ? charOf(cp) : text };
  const named = KITTY_NAMES[cp];
  if (named !== undefined) return { name: named, printable: false, text: '' };
  if (cp >= 1 && cp <= CTRL_LAST) return { name: String.fromCharCode(cp + LETTER_A - 1), printable: false, text: '' };
  return { name: charOf(cp).toLowerCase(), printable: true, text: text === '' ? charOf(cp) : text };
};

/** `CSI codepoint ; modifiers [: event] [; text] u` — the kitty protocol's own form for every key. */
const kittyKey = (s: string): Parsed | null => {
  const m = KITTY.exec(s);
  if (!m) return null;
  const cp = Number(m[1]);
  if (!validPoint(cp)) return parsedOf({ kitty: true });
  // A release (event type 3) is not a keypress: only a terminal asked for event types sends one, and it would
  // otherwise fire every key twice (R20 review).
  if (m[3] === String(KITTY_RELEASE)) return parsedOf({ kitty: true });
  const mods = m[2] === undefined ? 0 : Math.max(0, Number(m[2]) - 1);
  const text = m[4] === undefined ? '' : m[4].split(':').map((n) => charOf(Number(n))).join('');
  return parsedOf({ ...kittyName(cp, text), ...kittyMods(mods), kitty: true });
};

/** `CSI 1 ; mods : event letter` and `CSI n ; mods : event ~` — the legacy keys with the kitty event field. */
const kittySpecial = (s: string): Parsed | null => {
  const m = KITTY_SPECIAL.exec(s);
  if (!m) return null;
  const name = m[4] === '~' ? KITTY_NUMBERS[Number(m[1])] : KITTY_LETTERS[m[4] ?? ''];
  return name === undefined ? null : parsedOf({ name, ...kittyMods(Math.max(0, Number(m[2]) - 1)), kitty: true });
};

/** One character, the way a terminal without the protocol sends it. */
const plainKey = (s: string): Parsed | null => {
  const exact = EXACT[s];
  if (exact !== undefined) return exact;
  if (s.length !== 1) return null;
  if (s <= CTRL_Z) return parsedOf({ name: String.fromCharCode(s.charCodeAt(0) + LETTER_A - 1), ctrl: true });
  if (s >= 'A' && s <= 'Z') return parsedOf({ name: s.toLowerCase(), shift: true });
  return parsedOf({ name: s >= '0' && s <= '9' ? 'number' : s });
};

/** The modifier parameter of a function-key sequence, plus the dialects that put it in the final byte. */
const modsOf = (code: string, modifier: number, o: { readonly doubled: boolean }): Pick<Parsed, 'ctrl' | 'meta' | 'shift'> => ({
  ctrl: (modifier & MODIFIER_CTRL) !== 0 || CONTROLLED.has(code),
  meta: o.doubled || (modifier & MODIFIER_META) !== 0,
  shift: (modifier & MODIFIER_SHIFT) !== 0 || SHIFTED.has(code),
});

/** `ESC [ …` and `ESC O …`: a named key with its modifier parameter; `ESC x`: the letter with meta. */
const fnKey = (s: string): Parsed => {
  const meta = META_LETTER.exec(s);
  if (meta) return parsedOf({ name: (meta[1] ?? '').toLowerCase(), meta: true, shift: /^[A-Z]$/u.test(meta[1] ?? '') });
  const m = FN_KEY.exec(s);
  if (!m) return parsedOf({ name: '' });
  const code = [m[1], m[2], m[4], m[6]].filter((p) => p !== undefined).join('');
  return parsedOf({ name: NAMES[code] ?? '', ...modsOf(code, Number(m[3] ?? m[5] ?? 1) - 1, { doubled: s.startsWith(`${ESC}${ESC}`) }) });
};

const parse = (s: string): Parsed => kittyKey(s) ?? kittySpecial(s) ?? plainKey(s) ?? fnKey(s);

const flagsOf = (p: Parsed): KeyFlags => ({
  upArrow: p.name === 'up',
  downArrow: p.name === 'down',
  leftArrow: p.name === 'left',
  rightArrow: p.name === 'right',
  pageDown: p.name === 'pagedown',
  pageUp: p.name === 'pageup',
  home: p.name === 'home',
  end: p.name === 'end',
  return: p.name === 'return',
  escape: p.name === 'escape',
  ctrl: p.ctrl,
  shift: p.shift,
  tab: p.name === 'tab',
  backspace: p.name === 'backspace',
  delete: p.name === 'delete',
  meta: p.meta,
  ...(p.super ? { super: true } : {}),
});

/** A whole control sequence — CSI, SS3, OSC, APC, with or without a doubled escape — not a meta character. */
const CONTROL_BODY = /^\u001b+[[O\]_]./u;
const typesNothing = (p: Parsed, s: string): boolean => NAMED_KEYS.has(p.name) || (p.name === '' && CONTROL_BODY.test(s));

/** The draft's share of a key: the text for a character, the letter for a control chord, nothing for a named key —
 *  and nothing for a control sequence that names no key: its body is a terminal's bytes, never typed text (the
 *  third walk: `[<35;104;37M`, a mouse report's tail, landed in the composer). */
const inputOf = (p: Parsed, s: string): string => {
  if (p.kitty) return p.printable ? (p.text === '' ? p.name : p.text) : p.ctrl && p.name.length === 1 ? p.name : '';
  if (typesNothing(p, s)) return '';
  const raw = p.ctrl ? p.name : s;
  return raw.startsWith(ESC) ? raw.slice(1) : raw;
};

/** One sequence → the shape the keymap reads. */
export const keyOf = (s: string): Extract<Input, { kind: 'key' }> => {
  const p = parse(s);
  const input = inputOf(p, s);
  const key = flagsOf(p);
  return { kind: 'key', input, named: p.name, key: input.length === 1 && /[A-Z]/u.test(input) ? { ...key, shift: true } : key };
};

const classify = (s: string): Input => {
  if (s === FOCUS_IN) return { kind: 'focus', focused: true };
  if (s === FOCUS_OUT) return { kind: 'focus', focused: false };
  if (MOUSE.test(s)) return { kind: 'mouse', report: s.slice(1) };
  if (REPLY.test(s) || OSC_REPLY.test(s) || APC_REPLY.test(s)) return { kind: 'reply', text: s };
  return keyOf(s);
};

type Cut = { readonly sequence: string; readonly next: number } | 'pending' | null;

const csiAt = (input: string, start: number, prefix: number): Cut => {
  const payload = start + prefix + 1;
  for (let i = payload; i < input.length; i += 1) {
    const byte = input.charCodeAt(i);
    if ((byte >= CSI_PARAM_FIRST && byte <= CSI_PARAM_LAST) || (byte >= CSI_INTERMEDIATE_FIRST && byte < CSI_PARAM_FIRST)) continue;
    if (byte === OPEN_BRACKET && i === payload) continue;
    return byte >= CSI_FINAL_FIRST && byte <= CSI_FINAL_LAST ? { sequence: input.slice(start, i + 1), next: i + 1 } : null;
  }
  return 'pending';
};

const ss3At = (input: string, start: number, prefix: number): Cut => {
  const next = start + prefix + DOUBLED;
  if (next > input.length) return 'pending';
  const final = input.charCodeAt(next - 1);
  return final >= CSI_FINAL_FIRST && final <= CSI_FINAL_LAST ? { sequence: input.slice(start, next), next } : null;
};

/** An OSC runs to a BEL or an ST (`ESC \\`), whatever is between — a shape's name, a colour. The chunk may end
 *  before the terminator does; then it is pending, like a half CSI. */
const oscAt = (input: string, start: number, prefix: number): Cut => {
  for (let i = start + prefix + 1; i < input.length; i += 1) {
    if (input[i] === BEL) return { sequence: input.slice(start, i + 1), next: i + 1 };
    if (input[i] === ESC) return input[i + 1] === '\\' ? { sequence: input.slice(start, i + DOUBLED), next: i + DOUBLED } : input[i + 1] === undefined ? 'pending' : null;
  }
  return 'pending';
};

const controlAt = (input: string, start: number, prefix: number): Cut => {
  const kind = input[start + prefix];
  if (kind === undefined) return 'pending';
  // An APC (`ESC _`) runs to ST as an OSC does: the kitty graphics reply is one (T18 row 9).
  return kind === '[' ? csiAt(input, start, prefix) : kind === 'O' ? ss3At(input, start, prefix) : kind === ']' || kind === '_' ? oscAt(input, start, prefix) : null;
};

/** A legacy key that a terminal sends with Alt as one more escape in front (`ESC ESC [A`, rxvt and an ESC+ setting):
 *  that pair is one press. Nothing else takes the prefix — a mouse report, a paste's start, a focus change, a reply, a
 *  kitty key (it carries its own modifiers), a sequence that names no key — so after a doubled escape each of those
 *  is the Esc key and then that sequence, read again on its own. */
const takesMeta = (s: string): boolean => classify(s).kind === 'key' && kittyKey(s) === null && kittySpecial(s) === null && fnKey(s).name !== '';

/** The escape sequence starting at `at`, or where the chunk ran out before the sequence did. */
const escapeAt = (input: string, at: number): Cut => {
  if (at === input.length - 1) return 'pending';
  if (input[at + 1] === ESC) {
    if (at + DOUBLED >= input.length) return 'pending';
    const inner = controlAt(input, at + 1, 1);
    if (inner === 'pending') return 'pending';
    if (inner === null) return { sequence: input.slice(at, at + DOUBLED), next: at + DOUBLED };
    return takesMeta(inner.sequence) ? { sequence: input.slice(at, inner.next), next: inner.next } : { sequence: ESC, next: at + 1 };
  }
  const control = controlAt(input, at, 1);
  if (control !== null) return control;
  const cp = input.codePointAt(at + 1) ?? 0;
  const next = at + 1 + (cp > ASTRAL ? DOUBLED : 1);
  return { sequence: input.slice(at, next), next };
};

type Event = string | { readonly paste: string };

/** A byte that is a key of its own wherever it sits: a backspace, and a chord's control byte. `\r`, `\n` and `\t`
 *  are not — they can legitimately sit inside a paste. */
const CHORD_FIRST = 0x01;
const CHORD_LAST = 0x1a;
const IN_A_PASTE: ReadonlySet<string> = new Set(['\t', '\n', '\r']);
const alone = (ch: string): boolean => ch === DEL || ch === '\u001f' || (ch.charCodeAt(0) >= CHORD_FIRST && ch.charCodeAt(0) <= CHORD_LAST && !IN_A_PASTE.has(ch));

/** Backspaces held down arrive as one chunk of `\x7f` bytes; each is its own key — and so is a chord's control
 *  byte in a run with what follows it: `^A a` typed fast is one read, and the prefix went into the composer as text
 *  with its suffix, never arming (rooms task row 4, the other CLI's drive). */
const splitRun = (text: string, out: Event[]): void => {
  let from = 0;
  for (const [i, ch] of Array.from(text).entries()) {
    if (!alone(ch)) continue;
    if (i > from) out.push(text.slice(from, i));
    out.push(ch);
    from = i + 1;
  }
  if (from < text.length) out.push(text.slice(from));
};

type Split = { readonly events: readonly Event[]; readonly pending: string };

const split = (input: string): Split => {
  const events: Event[] = [];
  let i = 0;
  while (i < input.length) {
    const at = input.indexOf(ESC, i);
    if (at < 0) {
      splitRun(input.slice(i), events);
      return { events, pending: '' };
    }
    if (at > i) splitRun(input.slice(i, at), events);
    const cut = escapeAt(input, at);
    if (cut === 'pending') return { events, pending: input.slice(at) };
    if (cut === null) {
      i = at + 1;
      continue;
    }
    if (cut.sequence === PASTE_START) {
      const end = input.indexOf(PASTE_END, cut.next);
      if (end < 0) return { events, pending: input.slice(at) };
      events.push({ paste: input.slice(cut.next, end) });
      i = end + PASTE_END.length;
      continue;
    }
    events.push(cut.sequence);
    i = cut.next;
  }
  return { events, pending: '' };
};

export type Decoder = {
  readonly feed: (chunk: string) => readonly Input[];
  /** An escape opened a sequence the terminal has not finished: the caller decides how long to wait. */
  readonly pending: () => boolean;
  /** The half-sequence, given up on: a lone escape is the Esc key. */
  readonly flush: () => readonly Input[];
  /** A bracketed paste opened and never closed. Every byte after the start marker is held for it — the
   *  developer's own ^C and ^D included — so the client goes deaf and no key on the board brings it back: only
   *  kill(1), or an end marker nobody is going to type (measured 2026-09-04, R27). A paste can arrive in many
   *  chunks, so this waits far longer than a half escape does; the caller decides how long. */
  readonly pendingPaste: () => boolean;
  /** Given up on: the bytes are read again as what they are, so the ^C typed to escape finally acts. */
  readonly flushPaste: () => readonly Input[];
};

export const createDecoder = (): Decoder => {
  let held = '';
  const toInputs = (events: readonly Event[]): readonly Input[] => events.map((e) => (typeof e === 'string' ? classify(e) : { kind: 'paste', text: e.paste }));
  return {
    feed: (chunk) => {
      // A lone escape left by the last read, and a read that opens a sequence of its own: two writes, so the Esc
      // key and then that sequence — never one Alt chord made of the two.
      const esc = held === ESC && chunk.startsWith(ESC) ? [classify(ESC)] : [];
      const r = split((esc.length > 0 ? '' : held) + chunk);
      held = r.pending;
      return [...esc, ...toInputs(r.events)];
    },
    pending: () => held.startsWith(ESC) && !held.startsWith(PASTE_START) && held !== `${ESC}[200`,
    flush: () => {
      if (!held.startsWith(ESC)) return [];
      const was = held;
      held = '';
      // A doubled escape that opened a sequence never finished: the Esc key, then the half sequence (typed as nothing).
      return was.length > DOUBLED && was[1] === ESC ? [classify(ESC), classify(was.slice(1))] : [classify(was)];
    },
    pendingPaste: () => held.startsWith(PASTE_START) || held === `${ESC}[200`,
    flushPaste: () => {
      const was = held.startsWith(PASTE_START) ? held.slice(PASTE_START.length) : '';
      held = '';
      const r = split(was);
      held = r.pending;
      return toInputs(r.events);
    },
  };
};

/** The decoder wired to a clock, so an unfinished sequence gives up on its own: a half escape in milliseconds,
 *  a bracketed paste that never closed in seconds. Without the second one every byte after the start marker was
 *  held for a paste that would never end — the developer's ^C and ^D with them — and the client was deaf until
 *  kill(1) (measured 2026-09-04, R27). Here rather than in the loop because decoding is this file's business. */
export type Stream = { readonly feed: (bytes: string) => void; readonly stop: () => void };

export const decodeStream = (o: { readonly onInput: (i: Input) => void; readonly onSettle: () => void; readonly escapeMs: number; readonly pasteMs: number }): Stream => {
  const decoder = createDecoder();
  const waits: ReturnType<typeof setTimeout>[] = [];
  const takeLater = (take: () => readonly Input[]): void => {
    for (const i of take()) o.onInput(i);
    o.onSettle();
  };
  const giveUp = (w: { readonly after: number; readonly open: boolean; readonly take: () => readonly Input[] }): void => {
    if (!w.open) return;
    waits.push(
      setTimeout(() => {
        takeLater(w.take);
      }, w.after),
    );
  };
  const stop = (): void => {
    for (const t of waits.splice(0)) clearTimeout(t);
  };
  return {
    stop,
    feed: (bytes) => {
      for (const i of decoder.feed(bytes)) o.onInput(i);
      stop();
      giveUp({ after: o.escapeMs, open: decoder.pending(), take: decoder.flush });
      giveUp({ after: o.pasteMs, open: decoder.pendingPaste(), take: decoder.flushPaste });
      o.onSettle();
    },
  };
};
