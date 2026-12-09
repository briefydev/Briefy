import { describe, expect, it } from 'vitest';
import { keysFrom, meaningOf, parseKeys } from './keymap-config.js';
import { burst } from './chords.js';
import { NO_KEYS } from '../evals/kit.js';

describe('remappable keys', () => {
  it('resolves the chords that mean two things by where they were pressed', () => {
    // Shift+Tab approves a card with what you typed; with no card it cycles the dial.
    expect(meaningOf('Shift+Tab', 'card')).toBe('edit-plan');
    expect(meaningOf('Shift+Tab', 'input')).toBe('layout');
    // ^G edits a hunk while reviewing, and the waiting plan everywhere else.
    expect(meaningOf('^G', 'review')).toBe('review');
    expect(meaningOf('^G', 'input')).toBe('edit-plan');
    expect(meaningOf('^Q', 'input')).toBe(null);
  });

  it('takes a config, and refuses one that clashes or names nothing — loudly, never half-applied', () => {
    expect(parseKeys('{"^G":"edit-plan","^B":"transcript"}')).toEqual({ config: { '^G': 'edit-plan', '^B': 'transcript' }, problems: [] });
    // `board` was an action until pass 4 cut `/board`, and a keys.json still binding it is told so rather than
    // silently doing nothing: the action list is the contract, and a name off it is a problem, not a no-op.
    expect(parseKeys('{"^B":"board"}').problems[0]).toContain('no action for');
    const unknown = parseKeys('{"^G":"teleport"}');
    expect(unknown.config).toEqual({});
    expect(unknown.problems[0]).toContain('no action for');
    const broken = parseKeys('{not json');
    expect(broken.config).toEqual({});
    expect(broken.problems[0]).toContain('not valid JSON');
  });

  it('rebinds the key that leaves a terminal to a ctrl chord the terminal sends as itself, or keeps ^Q and says why', () => {
    expect(keysFrom(null)).toEqual({ leave: 'q', problems: [] });
    expect(keysFrom('{"^E":"leave"}')).toEqual({ leave: 'e', problems: [] });
    expect(keysFrom('{"Ctrl+E":"leave"}')).toEqual({ leave: 'e', problems: [] });
    // ^I is Tab on the wire, and a bare letter is typing: neither can leave.
    for (const chord of ['^I', 'e']) {
      const refused = keysFrom(`{"${chord}":"leave"}`);
      expect(refused.leave).toBe('q');
      expect(refused.problems[0]).toContain(`${chord} is not, so ctrl+q leaves`);
    }
    expect(keysFrom('{not json').problems[0]).toContain('not valid JSON');
  });
});

describe('a chunk that carries a return', () => {
  const flags = NO_KEYS;

  it('splits typed text and its Enter into the two things they are', () => {
    const parts = burst('hello there\r', flags);
    expect(parts.map((p) => p.input)).toEqual(['hello there', '']);
    expect(parts.map((p) => p.key.return)).toEqual([false, true]);
  });

  it('leaves a plain keystroke and a bare Enter alone', () => {
    expect(burst('a', flags)).toHaveLength(1);
    expect(burst('\r', { ...flags, return: true })).toHaveLength(1);
  });

  it('keeps what was typed after a newline that arrived in the same chunk', () => {
    const parts = burst('\nhello', flags);
    expect(parts.map((p) => (p.key.return ? '<enter>' : p.input))).toEqual(['<enter>', 'hello']);
  });

  it('leaves a pasted block as a draft rather than firing a turn per line', () => {
    const parts = burst('one\rtwo\r', flags);
    expect(parts).toHaveLength(1);
    expect(parts[0]?.key.return).toBe(false);
    expect(parts[0]?.input).toBe('one\rtwo\r');
  });
});
