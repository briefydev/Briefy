// Task row 122: an agent's switch, drawn in its box while it runs — the step off the agent's row, the time it has taken,
// and a bar that moves on through each step and never past it.
import { describe, expect, it } from 'vitest';
import { switchSteps } from './switch-steps.js';

const ROOM = 42;
/** The rows as text, and how many of the bar's cells are lit. */
const drawn = (line: string, o: { readonly sinceStep: number; readonly sinceEnter: number; readonly still?: boolean }): { readonly said: string; readonly lit: number } => {
  const now = 100_000;
  const [said = [], bar = []] = switchSteps({ line, stepped: { asked: now - o.sinceEnter, line, at: now - o.sinceStep }, to: 'Codex', now, still: o.still ?? true, room: ROOM });
  return { said: said.map((c) => c.text).join(''), lit: bar[1]?.text.length ?? 0 };
};

describe('an agent’s switch as its box draws it (task row 122)', () => {
  it('says the CLI is checked before the daemon’s first step, then each step with the time taken', () => {
    expect(drawn('idle · the old CLI', { sinceStep: 0, sinceEnter: 200 }).said).toBe(' ✳ checking Codex  0.2s');
    expect(drawn('switching · 2/3 · carrying the chat over', { sinceStep: 0, sinceEnter: 1500 }).said).toBe(' ✳ carrying the chat over  1.5s');
  });

  it('fills the bar by the steps done, and moves on through a step without ever finishing it', () => {
    const cells = ROOM - 2;
    expect(drawn('switching · 1/3 · closing Gemini', { sinceStep: 0, sinceEnter: 0 }).lit).toBe(cells / 4);
    expect(drawn('switching · 2/3 · carrying the chat over', { sinceStep: 0, sinceEnter: 0 }).lit).toBe(cells / 2);
    const late = drawn('switching · 3/3 · starting Codex', { sinceStep: 60_000, sinceEnter: 60_000 }).lit;
    expect(late).toBeGreaterThan((cells * 3) / 4);
    expect(late).toBeLessThan(cells);
  });
});
