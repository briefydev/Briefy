// Terminal notifications (pain 5/7): a bell or a desktop notice when a session needs you or finishes while you
// are elsewhere; the tab title counts what waits. Plain escape sequences, the ones every modern terminal reads.
const BEL = '\u0007';
const OSC = '\u001b]';

export type Notifier = {
  readonly bell: () => void;
  /** OSC 9 (iTerm2, Ghostty, Kitty, WezTerm): a desktop notification with this text. */
  readonly desktop: (text: string) => void;
  readonly title: (text: string) => void;
  /** OSC 133 boundaries for the linear screen-reader conversation only. A fresh-prompt mark can scroll an
   *  alternate screen even with its cursor hidden, invalidating the painter's previous grid. */
  readonly turn: (mark: TurnMark) => void;
};

/** `prompt` before the composer is ready (A), `output` when an answer starts (C), `end` when it is done (D). */
export type TurnMark = 'prompt' | 'output' | 'end';

const MARKS: Readonly<Record<TurnMark, string>> = { prompt: '133;A', output: '133;C', end: '133;D;0' };

const clean = (text: string): string => text.replace(/[\u0007\u001b]/gu, '');

export const notify = (write: (s: string) => void, o: { readonly reader: boolean } = { reader: false }): Notifier => ({
  bell: () => {
    write(BEL);
  },
  desktop: (text) => {
    write(`${OSC}9;${clean(text)}${BEL}`);
  },
  title: (text) => {
    write(`${OSC}0;${clean(text)}${BEL}`);
  },
  turn: (mark) => {
    if (o.reader) write(`${OSC}${MARKS[mark]}${BEL}`);
  },
});

export const FOCUS_IN = '\u001b[I';
export const FOCUS_OUT = '\u001b[O';

/** Ink strips the escape before handing input to `useInput`, so a focus report arrives as `[I` — comparing the
 *  full sequence never matched, and every focus change typed into the draft instead (R20 review). */
export const focusReport = (input: string, report: string): boolean => input === report || input === report.slice(1);

/** A terminal's answer to the kitty keyboard query (`CSI ? flags u`) when it lands after Ink stopped waiting for
 *  it: Ghostty answered after Ink's 200 ms and `[?0u` was typed into the draft, so the `/` after it opened no
 *  menu (R27, the owner). Ink strips the escape, so the bare form is the one that arrives. */
export const KITTY_REPLY = /^\u001b?\[\?\d+(?:;\d+)*u$/u;
