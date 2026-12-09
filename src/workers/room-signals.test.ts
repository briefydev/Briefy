// The signal ladder (rooms P1b, task row 4): hooks, then the title, then bells and progress, then stillness.
import { describe, expect, it } from 'vitest';
import type { Hook } from './hooks.js';
import { firstReading, heardHook, heardSigns, readingLine, stillness, STILL_MS, type Reading, type Titles } from './room-signals.js';

const TITLES: Titles = { working: /^[◐-◓] /u, idle: /^✳ /u };
const at = 1000;
const T = { transcript_path: '' } as const;
const hook = (h: Hook): Hook => h;
const signs = (title: string, bells = 0, progress = 0): { readonly title: string; readonly bells: number; readonly progress: number } => ({ title, bells, progress });
const walk = (steps: readonly ((r: Reading) => Reading)[]): Reading => steps.reduce((r, step) => step(r), firstReading(at));

describe('a room’s reading', () => {
  it('follows the hooks: your prompt, a call, a question, the stop', () => {
    const r = walk([
      (x) => heardHook(x, hook({ ...T, hook_event_name: 'SessionStart', source: 'startup' }), at),
      (x) => heardHook(x, hook({ ...T, hook_event_name: 'UserPromptSubmit', prompt: 'add a\ntest   for login' }), at),
    ]);
    expect(readingLine(r)).toBe('working · add a test for login');
    const asked = heardHook(r, hook({ ...T, hook_event_name: 'PermissionRequest', tool_name: 'Bash', tool_input: { command: 'npm install left-pad' } }), at);
    expect(asked.state).toBe('needs you');
    expect(asked.line).toContain('allow Bash');
    // The title keeps spinning while the dialog is up: only a hook takes "needs you" away.
    expect(heardSigns(asked, signs('◐ Working'), TITLES, at).state).toBe('needs you');
    const ran = heardHook(asked, hook({ ...T, hook_event_name: 'PostToolUse', tool_name: 'Bash', tool_input: { command: 'npm install left-pad' } }), at);
    expect(ran.state).toBe('working');
    expect(readingLine(heardHook(ran, hook({ ...T, hook_event_name: 'Stop' }), at))).toBe('idle · your turn');
    expect(readingLine(heardHook(ran, hook({ ...T, hook_event_name: 'StopFailure', error_details: 'overloaded' }), at))).toBe('idle · stopped: overloaded');
  });

  it('reads the title for the one gap the hooks leave: Esc ends a turn and no stop hook fires', () => {
    const working = heardHook(firstReading(at), hook({ ...T, hook_event_name: 'UserPromptSubmit', prompt: 'go' }), at);
    const escaped = heardSigns(working, signs('✳ Claude Code'), TITLES, at + 1);
    expect(readingLine(escaped)).toBe('idle · your turn');
    expect(heardSigns(escaped, signs('◑ Claude Code'), TITLES, at + 2).state).toBe('working');
  });

  it('reads a bell and the progress bar only where no hook has spoken', () => {
    const rang = heardSigns(firstReading(at), signs('', 1), null, at);
    expect(readingLine(rang)).toBe('needs you · it rang');
    expect(heardSigns(firstReading(at), signs('', 0, 3), null, at).state).toBe('working');
    const hooked = heardHook(firstReading(at), hook({ ...T, hook_event_name: 'Stop' }), at);
    expect(heardSigns(hooked, signs('', 4, 1), null, at).state).toBe('idle');
  });

  it('believes a title that says a question waits, and lets the title put that one down again', () => {
    const titles: Titles = { ...TITLES, blocked: /Action Required/u };
    const asked = heardSigns(heardHook(firstReading(at), hook({ ...T, hook_event_name: 'UserPromptSubmit', prompt: 'go' }), at), signs('[ ! ] Action Required'), titles, at);
    expect(readingLine(asked)).toBe('needs you · asks you something');
    expect(heardSigns(asked, signs('\u25D0 working'), titles, at).state).toBe('working');
    expect(readingLine(heardHook(asked, hook({ ...T, hook_event_name: 'Interrupt' }), at))).toBe('idle · interrupted — your turn');
  });

  it('reads only a question off the title of a CLI whose hooks end every turn, once one has spoken', () => {
    const titles: Titles = { ...TITLES, blocked: /Action Required/u, hooksEndTurns: true };
    const stopped = heardHook(firstReading(at), hook({ ...T, hook_event_name: 'Stop' }), at);
    expect(heardSigns(stopped, signs('\u25D0 naming the thread'), titles, at).state).toBe('idle');
    expect(heardSigns(stopped, signs('[ ! ] Action Required'), titles, at).state).toBe('needs you');
    expect(heardSigns(firstReading(at), signs('\u2733 ready'), titles, at).state).toBe('idle');
  });

  it('reads a spinner before the session’s first word as its start, not as work', () => {
    const loading = heardSigns(firstReading(at), signs('\u25D0 loading'), TITLES, at);
    expect(readingLine(loading)).toBe('starting');
    expect(readingLine(heardSigns(loading, signs('\u2733 ready'), TITLES, at))).toBe('idle · your turn');
  });

  it('says unknown rather than working once nothing has spoken for a while — and never guesses idle', () => {
    const working = heardHook(firstReading(at), hook({ ...T, hook_event_name: 'PreToolUse', tool_name: 'Bash', tool_input: { command: 'sleep 999' } }), at);
    expect(stillness(working, at + STILL_MS - 1).state).toBe('working');
    expect(readingLine(stillness(working, at + STILL_MS))).toBe('unknown · quiet — no signal says why');
    const idle = heardHook(working, hook({ ...T, hook_event_name: 'Stop' }), at);
    expect(stillness(idle, at + STILL_MS * 3).state).toBe('idle');
  });
});
