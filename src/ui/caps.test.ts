import { describe, expect, it } from 'vitest';
import { capsOf, type Depth, type Env } from './caps.js';
import { c, row } from './paint/model.js';
import { paintRow } from './paint/paint.js';

const tty = { tty: true };

describe('caps', () => {
  // F-e39 ledger: src/evals/e39/run.ts TERMINALS, e39-01/§12 phase 0 (638dad3f4, 2026-08-28).
  // Original checks -> kept "e39-01 / §12 phase 0 / %s" in src/ui/caps.test.ts:
  // "Ghostty: truecolor colour", "Ghostty: mouse on" -> Ghostty; "iTerm2: truecolor colour", "iTerm2: mouse on" -> iTerm2;
  // "Terminal.app: 256 colour", "Terminal.app: mouse on" -> Terminal.app; "tmux: 256 colour", "tmux: mouse on" -> tmux;
  // "a pipe: mono colour", "a pipe: mouse off" -> a pipe; "NO_COLOR: mono colour", "NO_COLOR: mouse on" -> NO_COLOR.
  // Fixture: original envs, tty false only for a pipe. Remove duplicate capsOf depth/mouse judges only.
  // NO_COLOR suppresses colour, never the pointer (R23 correction in the recording's original commit).
  it.each<[string, Env, Depth, boolean]>([
    ['Ghostty', { TERM: 'xterm-256color', TERM_PROGRAM: 'ghostty', COLORTERM: 'truecolor' }, 'truecolor', true],
    ['iTerm2', { TERM: 'xterm-256color', TERM_PROGRAM: 'iTerm.app', COLORTERM: 'truecolor' }, 'truecolor', true],
    ['Terminal.app', { TERM: 'xterm-256color', TERM_PROGRAM: 'Apple_Terminal' }, '256', true],
    ['tmux', { TERM: 'tmux-256color', TERM_PROGRAM: 'tmux' }, '256', true],
    ['a pipe', { TERM: 'xterm-256color', COLORTERM: 'truecolor' }, 'mono', false],
    ['NO_COLOR', { TERM: 'xterm-256color', TERM_PROGRAM: 'ghostty', COLORTERM: 'truecolor', NO_COLOR: '1' }, 'mono', true],
  ])('e39-01 / §12 phase 0 / %s', (name, env, depth, mouse) => {
    expect(capsOf(env, { tty: name !== 'a pipe' })).toMatchObject({ depth, mouse });
  });

  it('reads the depth off the environment, and never guesses richer than it was told', () => {
    expect(capsOf({ COLORTERM: 'truecolor', TERM: 'xterm-256color' }, tty).depth).toBe('truecolor');
    expect(capsOf({ TERM: 'xterm-256color' }, tty).depth).toBe('256');
    expect(capsOf({ TERM: 'xterm' }, tty).depth).toBe('16');
    expect(capsOf({ TERM: 'dumb' }, tty).depth).toBe('mono');
    // NO_COLOR is honoured whatever else the terminal claims, and a pipe is not a terminal.
    expect(capsOf({ NO_COLOR: '1', COLORTERM: 'truecolor' }, tty).depth).toBe('mono');
    expect(capsOf({ COLORTERM: 'truecolor' }, { tty: false }).depth).toBe('mono');
  });

  it.each<Env>([
    { TERM: 'xterm-ghostty' },
    { TERM: 'xterm-ghostty', COLORTERM: '' },
    { TERM: 'xterm-256color', TERM_PROGRAM: 'ghostty' },
  ])('keeps Ghostty colours and graphics without COLORTERM: %j', (env) => {
    const caps = capsOf(env, tty);
    expect(caps).toMatchObject({ depth: 'truecolor', images: 'kitty', mouse: true, pointer: true, progress: true });
    // The regression removed every surface background, including the selected row.
    const selected = paintRow(row('focus', [c('accent', 'Selected agent')]), { ...caps, theme: 'clay' });
    expect(selected[0]).toMatchObject({ color: '#d97757', bg: '#33201a' });
  });

  it('keeps ordinary terminals within their advertised colours and graphics', () => {
    expect(capsOf({ TERM: 'xterm-256color', TERM_PROGRAM: 'Apple_Terminal' }, tty)).toMatchObject({ depth: '256', images: 'none', pointer: false, progress: false });
    for (const TERM of ['tmux-256color', 'screen-256color']) {
      expect(capsOf({ TERM, TERM_PROGRAM: 'ghostty' }, tty).depth).toBe('256');
      expect(capsOf({ TERM, TERM_PROGRAM: 'ghostty', COLORTERM: 'truecolor' }, tty).depth).toBe('truecolor');
    }
    expect(capsOf({ TERM: 'screen', TERM_PROGRAM: 'ghostty' }, tty).depth).toBe('16');
  });

  it('knows it is inside tmux or screen by their own variables, whatever TERM was renamed to', () => {
    for (const env of [{ TERM: 'tmux-256color' }, { TERM: 'screen' }, { TERM: 'xterm-256color', TMUX: '/tmp/tmux-501/default,1,0' }, { TERM: 'xterm-256color', STY: '1234.pts-0.host' }]) {
      expect(capsOf(env, tty).multiplexed).toBe(true);
    }
    for (const env of [{ TERM: 'xterm-ghostty', TERM_PROGRAM: 'ghostty' }, { TERM: 'xterm-256color', TMUX: '' }]) {
      expect(capsOf(env, tty).multiplexed).toBeUndefined();
    }
  });

  it('honours colour and graphics restrictions even when Ghostty is known', () => {
    const env = { TERM: 'xterm-ghostty', TERM_PROGRAM: 'ghostty' };
    expect(capsOf({ ...env, NO_COLOR: '1' }, tty).depth).toBe('mono');
    expect(capsOf({ ...env, NO_COLOR: '' }, tty).depth).toBe('truecolor');
    expect(capsOf({ ...env, TERM: 'dumb' }, tty).depth).toBe('mono');
    // tmux passes neither protocol on, whatever terminal it runs in.
    expect(capsOf({ ...env, TMUX: '/tmp/tmux-501/default,1,0' }, tty).images).toBe('none');
    expect(capsOf(env, { tty: false })).toMatchObject({ depth: 'mono', images: 'none' });
    expect(capsOf({ ...env, BRIEFY_CAPS: 'depth=256,images=none' }, tty)).toMatchObject({ depth: '256', images: 'none' });
  });

  it('turns the mouse and links on only where the terminal is known to pass them through', () => {
    expect(capsOf({ TERM: 'xterm-256color', TERM_PROGRAM: 'ghostty' }, tty).mouse).toBe(true);
    expect(capsOf({ TERM: 'vt100' }, tty).mouse).toBe(false);
  });

  it('seeds the pointer shape for the one terminal that takes OSC 22 without answering the probe: Ghostty', () => {
    expect(capsOf({ TERM: 'xterm-ghostty', TERM_PROGRAM: 'ghostty' }, tty).pointer).toBe(true);
    // kitty and foot answer the probe `engine/terminal.ts` sends, and earn the shapes that way (`paint.ts`).
    expect(capsOf({ TERM: 'xterm-kitty' }, tty).pointer).toBe(false);
    expect(capsOf({ TERM: 'foot-extra' }, tty).pointer).toBe(false);
    expect(capsOf({ TERM: 'xterm-256color', TERM_PROGRAM: 'iTerm.app' }, tty).pointer).toBe(false);
    expect(capsOf({ TERM: 'xterm-ghostty' }, { tty: false }).pointer).toBe(false);
    expect(capsOf({ TERM: 'xterm-ghostty', BRIEFY_CAPS: 'pointer=0' }, tty).pointer).toBe(false);
  });

  it('lets BRIEFY_CAPS drive every tier, which is how the matrix runs without four terminals', () => {
    const forced = capsOf({ COLORTERM: 'truecolor', TERM: 'xterm-256color', BRIEFY_CAPS: 'depth=16,mouse=0' }, tty);
    expect(forced.depth).toBe('16');
    expect(forced.mouse).toBe(false);
    // An unknown value is ignored rather than obeyed: a typo must not turn the screen off.
    expect(capsOf({ TERM: 'xterm-256color', BRIEFY_CAPS: 'depth=sepia' }, tty).depth).toBe('256');
  });
});
