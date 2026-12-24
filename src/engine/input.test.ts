// UITodo WP-B4: the decoder hands the keymap the shapes it was built against — `key-report.ts`'s byte tables
// and E61's chords, now without a renderer in between — and knows the four things that are not keys.
import { describe, expect, it } from 'vitest';
import { createDecoder, keyOf, type Input } from './input.js';
import { NO_KEYS } from '../evals/kit.js';

const ESC = '\u001b';
const DEL = '\u007f';
/** The decoder's own name for a key, derived from the flags the case states, so a case says what it is about
 *  and nothing else. `named` is what the PTY passthrough sends for a key with no character (`key-bytes.ts`). */
const NAMED: Readonly<Record<string, string>> = { upArrow: 'up', downArrow: 'down', leftArrow: 'left', rightArrow: 'right', pageUp: 'pageup', pageDown: 'pagedown', home: 'home', end: 'end', return: 'return', tab: 'tab', backspace: 'backspace', escape: 'escape', delete: 'delete' };
const nameOf = (input: string, over: Partial<typeof NO_KEYS>): string => Object.entries(over).filter(([, on]) => on).map(([flag]) => NAMED[flag]).find((n) => n !== undefined) ?? input.toLowerCase();
const key = (input: string, over: Partial<typeof NO_KEYS> = {}, named?: string): Input => ({ kind: 'key', input, named: named ?? nameOf(input, over), key: { ...NO_KEYS, ...over } });

describe('the input decoder', () => {
  it('reads the plain keys the way the keymap expects them', () => {
    expect(keyOf('a')).toEqual(key('a'));
    expect(keyOf('A')).toEqual(key('A', { shift: true }));
    expect(keyOf('\r')).toEqual(key('\r', { return: true }));
    expect(keyOf('\n')).toEqual(key('\n', {}, 'enter'));
    expect(keyOf('\t')).toEqual(key('', { tab: true }));
    expect(keyOf(DEL)).toEqual(key('', { backspace: true }));
    expect(keyOf(ESC)).toEqual(key('', { escape: true }));
    expect(keyOf('')).toEqual(key('c', { ctrl: true }));
    expect(keyOf('')).toEqual(key('t', { ctrl: true }));
    expect(keyOf(`${ESC}b`)).toEqual(key('b', { meta: true }));
    expect(keyOf(' ')).toEqual(key(' ', {}, 'space'));
  });

  it('reads the arrows, the editing keys and their modifiers, in every terminal dialect', () => {
    expect(keyOf(`${ESC}[A`)).toEqual(key('', { upArrow: true }));
    expect(keyOf(`${ESC}OB`)).toEqual(key('', { downArrow: true }));
    expect(keyOf(`${ESC}[1;5C`)).toEqual(key('', { rightArrow: true, ctrl: true }));
    expect(keyOf(`${ESC}[1;3D`)).toEqual(key('', { leftArrow: true, meta: true }));
    expect(keyOf(`${ESC}[Z`)).toEqual(key('', { tab: true, shift: true }));
    expect(keyOf(`${ESC}[3~`)).toEqual(key('', { delete: true }));
    expect(keyOf(`${ESC}[5~`)).toEqual(key('', { pageUp: true }));
    expect(keyOf(`${ESC}[F`)).toEqual(key('', { end: true }));
    expect(keyOf(`${ESC}[1;5F`)).toEqual(key('', { end: true, ctrl: true }));
    expect(keyOf(`${ESC}[H`)).toEqual(key('', { home: true }));
  });

  it('decodes the kitty keyboard protocol to the same shapes', () => {
    expect(keyOf(`${ESC}[99;5u`)).toEqual(key('c', { ctrl: true }));
    expect(keyOf(`${ESC}[9;2u`)).toEqual(key('', { tab: true, shift: true }));
    expect(keyOf(`${ESC}[13u`)).toEqual(key('\r', { return: true }));
    expect(keyOf(`${ESC}[13;2u`)).toEqual(key('\r', { return: true, shift: true }));
    expect(keyOf(`${ESC}[27u`)).toEqual(key('', { escape: true }));
    expect(keyOf(`${ESC}[127u`)).toEqual(key('', { backspace: true }));
    expect(keyOf(`${ESC}[97;3u`)).toEqual(key('a', { meta: true }));
    expect(keyOf(`${ESC}[1;1:1A`)).toEqual(key('', { upArrow: true }));
    expect(keyOf(`${ESC}[57441u`)).toEqual(key('', {}, 'leftshift'));
    // A release is not a keypress.
    expect(keyOf(`${ESC}[97;1:3u`)).toEqual(key(''));
    expect(keyOf(`${ESC}[97;1:1u`)).toEqual(key('a'));
    expect(keyOf(`${ESC}[97;1:2u`)).toEqual({ ...key('a'), repeat: true });
  });

  it('splits a chunk into its keys, keeps a paste whole, and tells a mouse report, a focus change and a reply from a key', () => {
    const d = createDecoder();
    expect(d.feed(`ab${ESC}[A${DEL}${DEL}`)).toEqual([key('ab', {}, ''), key('', { upArrow: true }), key('', { backspace: true }), key('', { backspace: true })]);
    expect(d.feed(`${ESC}[200~one\ntwo${ESC}[201~x`)).toEqual([{ kind: 'paste', text: 'one\ntwo' }, key('x')]);
    expect(d.feed(`${ESC}[<0;40;5M`)).toEqual([{ kind: 'mouse', report: '[<0;40;5M' }]);
    expect(d.feed(`${ESC}[I${ESC}[O`)).toEqual([{ kind: 'focus', focused: true }, { kind: 'focus', focused: false }]);
    expect(d.feed(`${ESC}[?0u`)).toEqual([{ kind: 'reply', text: `${ESC}[?0u` }]);
    // A chord's control byte is its own key, whatever follows it in the read: `^A a` typed fast arms the prefix.
    expect(d.feed('\u0001a')).toEqual([key('a', { ctrl: true }), key('a')]);
    // Repeated Undo must be two edits even when the terminal sends both in one read.
    expect(d.feed('\u001f\u001f')).toEqual([key('\u001f', {}, '\u001f'), key('\u001f', {}, '\u001f')]);
    // …and a paste's own line ends and tabs stay in the text they came with.
    expect(d.feed('a\tb')).toEqual([key('a\tb', {}, '')]);
    expect(d.feed(`${ESC}[?2026;2$y`)).toEqual([{ kind: 'reply', text: `${ESC}[?2026;2$y` }]);
    // The two answers about pictures (T18 row 9): DA1 with its `c`, and the kitty graphics APC to ST.
    expect(d.feed(`${ESC}[?62;4;22c`)).toEqual([{ kind: 'reply', text: `${ESC}[?62;4;22c` }]);
    expect(d.feed(`${ESC}[6;16;8t`)).toEqual([{ kind: 'reply', text: `${ESC}[6;16;8t` }]);
    expect(d.feed(`${ESC}_Gi=31;OK${ESC}\\y`)).toEqual([{ kind: 'reply', text: `${ESC}_Gi=31;OK${ESC}\\` }, key('y')]);
    // The pointer protocol's answer (T20): an OSC, ended by ST or BEL, is a reply — never a meta chord and a
    // word typed into the draft — and one that ends in the next chunk is held for it.
    expect(d.feed(`${ESC}]22;default${ESC}\\x`)).toEqual([{ kind: 'reply', text: `${ESC}]22;default${ESC}\\` }, key('x')]);
    expect(d.feed(`${ESC}]22;poin`)).toEqual([]);
    expect(d.pending()).toBe(true);
    expect(d.feed(`ter\u0007`)).toEqual([{ kind: 'reply', text: `${ESC}]22;pointer\u0007` }]);
  });

  it('holds a half-finished sequence across chunks, and gives up a lone escape on flush', () => {
    const d = createDecoder();
    expect(d.feed(`${ESC}[`)).toEqual([]);
    expect(d.pending()).toBe(true);
    expect(d.feed('A')).toEqual([key('', { upArrow: true })]);
    expect(d.pending()).toBe(false);
    expect(d.feed(ESC)).toEqual([]);
    expect(d.flush()).toEqual([key('', { escape: true })]);
    expect(d.flush()).toEqual([]);
    // A paste that has started is never flushed as keys.
    expect(d.feed(`${ESC}[200~half`)).toEqual([]);
    expect(d.pending()).toBe(false);
    expect(d.feed(` done${ESC}[201~`)).toEqual([{ kind: 'paste', text: 'half done' }]);
  });

  it('reads a paste that comes in many pieces whole, its end cut anywhere between two of them', () => {
    const end = `${ESC}[201~`;
    for (let cut = 1; cut < end.length; cut += 1) {
      const d = createDecoder();
      for (const piece of [`${ESC}[200~one `, 'two ', `three${end.slice(0, cut)}`]) expect(d.feed(piece)).toEqual([]);
      expect(d.pendingPaste()).toBe(true);
      expect(d.feed(`${end.slice(cut)}x`)).toEqual([{ kind: 'paste', text: 'one two three' }, key('x')]);
      expect(d.pendingPaste()).toBe(false);
    }
  });

  // The third walk: Esc, and the pointer moving at once — `ESC` then `ESC [<35;104;37M` — typed `[<35;104;37M`.
  const ESC_KEY = key('', { escape: true });
  const MOUSE_MOVE: Input = { kind: 'mouse', report: '[<35;104;37M' };
  const FOLLOWERS: readonly (readonly [string, readonly Input[]])[] = [
    [`${ESC}[<35;104;37M`, [MOUSE_MOVE]],
    [`${ESC}[I`, [{ kind: 'focus', focused: true }]],
    [`${ESC}[200~pasted${ESC}[201~`, [{ kind: 'paste', text: 'pasted' }]],
    [`${ESC}[27u`, [ESC_KEY]],
    [`${ESC}[97;5u`, [key('a', { ctrl: true })]],
    [`${ESC}[?0u`, [{ kind: 'reply', text: `${ESC}[?0u` }]],
    [`${ESC}[99;99X`, [key('', {}, '')]],
  ];
  it('reads Esc followed at once by a sequence as the Esc key and then that sequence, in one read and in two', () => {
    for (const [follower, after] of FOLLOWERS) {
      expect(createDecoder().feed(`${ESC}${follower}`)).toEqual([ESC_KEY, ...after]);
      const d = createDecoder();
      expect(d.feed(ESC)).toEqual([]);
      expect(d.feed(follower)).toEqual([ESC_KEY, ...after]);
    }
    // Two reads that cut the doubled escape off from the report's body, before and after the wait gives up.
    const late = createDecoder();
    expect(late.feed(`${ESC}${ESC}`)).toEqual([]);
    expect(late.feed('[<35;104;37M')).toEqual([ESC_KEY, MOUSE_MOVE]);
    const cut = createDecoder();
    expect(cut.feed(`${ESC}${ESC}[<35;10`)).toEqual([]);
    expect(cut.flush()).toEqual([ESC_KEY, key('', {}, '')]);
  });

  it('keeps a lone Esc, Esc Esc, and the Alt keys a terminal sends with an escape in front', () => {
    expect(createDecoder().feed(`${ESC}${ESC}[A`)).toEqual([key('', { upArrow: true, meta: true })]);
    expect(createDecoder().feed(`${ESC}b`)).toEqual([key('b', { meta: true })]);
    const split = createDecoder();
    expect(split.feed(ESC)).toEqual([]);
    expect(split.feed('b')).toEqual([key('b', { meta: true })]);
    const twice = createDecoder();
    expect(twice.feed(`${ESC}${ESC}`)).toEqual([]);
    expect(twice.flush()).toEqual([keyOf(`${ESC}${ESC}`)]);
  });
});


it('preserves the Mac Command modifier without turning it into Option or plain text', () => {
  expect(keyOf(`${ESC}[99;9u`)).toMatchObject({ input: 'c', key: { super: true, meta: false, ctrl: false } });
  expect(keyOf(`${ESC}[99;10u`)).toMatchObject({ input: 'c', key: { super: true, shift: true } });
  expect(keyOf(`${ESC}[99;9:3u`).input).toBe('');
  expect(keyOf(`${ESC}[99;3u`).key).toMatchObject({ meta: true });
});
