// Shell mode you can see (task row 85; the owner, 2026-10-07: "so that people understand that they are running shell
// commands"): a `!` line turns the composer's two rules, its prompt and the `!` to the shell ink — read off the whole
// frame, the way it reaches the glass — and never while a secret card has the line.
import { describe, expect, it } from 'vitest';
import { wideFrame } from '../evals/frame-fixture.js';
import { secretTakes, typingShell } from './card-model.js';
import { cockpitFrom } from './screens/cockpit-live.js';
import { cockpitScreen } from './screens/cockpit.js';
import type { FrameInput } from './screens/frame.js';
import type { Question } from './state.js';
import { inkOf } from './theme.js';

const SECRET: Question = { questionId: 's1', text: 'the token for the room', options: [], kind: 'question', secret: true };
/** The bar on the card's first row, nothing taken, nothing hidden: how every card arrives. */
const AT_REST = { answering: null, choice: 0, cardHidden: null };

describe('shell mode', () => {
  it('is a `!` line, and never one a secret card has', () => {
    expect(typingShell('!ls -la', AT_REST, null)).toBe(true);
    expect(typingShell('ls -la', AT_REST, null)).toBe(false);
    expect(secretTakes(AT_REST, SECRET)).toBe(true);
    expect(typingShell('!pa55', AT_REST, SECRET)).toBe(false);
    // A hidden card takes nothing: the line is yours again, and a `!` one is a shell line.
    expect(typingShell('!ls', { ...AT_REST, cardHidden: 's1' }, SECRET)).toBe(true);
  });
});

/** The inks of the composer as the frame draws it: the rule over the line and the one under it, the prompt, the `!`
 *  (one cell with the prompt where the two share an ink: the frame joins a run), and the command typed after it. */
type Inks = { readonly rules: readonly (string | undefined)[]; readonly prompt: string | undefined; readonly bang: string | undefined; readonly typed: string | undefined };
const composerInks = (f: FrameInput): Inks => {
  const { rows, composerRow } = cockpitScreen(cockpitFrom(f));
  // A shell-coloured side joins the prompt's paint run. Use the row the screen reports, not a run boundary.
  expect(composerRow).toBeTypeOf('number');
  const at = composerRow ?? -1;
  // The two rules are the glass's edges (`composer-glass.ts`): its lit top edge over the line, its foot under it.
  const rule = (i: number): string | undefined => rows[i]?.cells.find((c) => /^[╭╰]─{8,}[╮╯]$/u.test(c.text))?.ink;
  const line = rows[at]?.cells ?? [];
  const inkOn = (word: string): string | undefined => line.find((c) => c.text.includes(word))?.ink;
  return { rules: [rule(at - 1), rule(at + 1)], prompt: inkOn('❯'), bang: inkOn('!'), typed: inkOn('caffeinate') ?? inkOn('•') };
};

const typed = (text: string, question: Question | null = null): FrameInput => wideFrame({ question, editor: { ...wideFrame().editor, text, cursor: text.length } });

describe('the composer in shell mode', () => {
  it('wears the shell ink on its rules, its prompt and the `!` while a `!` line is typed', () => {
    const shell = inkOf('shell');
    expect(composerInks(typed('!caffeinate -t 3600'))).toEqual({ rules: [shell, shell], prompt: shell, bang: shell, typed: inkOf('text') });
  });

  /** The composer's own inks: the glass's lit edge and its foot a step off the body (`track`, 2026-10-14), the accent on its
   *  prompt, no `!` in another colour. */
  const OWN: Inks = { rules: ['sheen', 'track'], prompt: inkOf('accent'), bang: undefined, typed: inkOf('text') };

  it('keeps its own inks for any other line', () => {
    expect(composerInks(typed('caffeinate the session for an hour'))).toEqual(OWN);
  });

  it('says nothing of a secret that starts with `!`: the composer keeps its own inks and draws none of it (task row 125)', () => {
    // The key card stands in the tray on the composer, so the row over the line is the tray's body, not the lit edge
    // (2026-10-14); the foot keeps its own ink, never the shell's.
    expect(composerInks(typed('!pa55', SECRET))).toEqual({ ...OWN, rules: [undefined, 'track'], typed: undefined });
  });
});
