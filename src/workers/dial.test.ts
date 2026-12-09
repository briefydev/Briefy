// §4 — Briefy's dial is the single source of truth, all the way down to the vendor's own status line.
//
// Three words for one dial and none of them authoritative: the action bar showed a client's copy of the
// profile, fetched once at attach and never moved again; the CLI's own line said `manual mode on` because
// every worker was spawned with the same pinned permission mode whatever the dial said; and a card raised by
// the hook left the sidebar row saying `working`. The owner read `▸▸ full-auto` on the bar while the daemon
// asked about a read-only `which … | head`, which full-auto never asks about.
import { describe, expect, it } from 'vitest';
import { PERMISSION_MODE, dialLine, sdkMode } from './claude-code.js';
import { DIAL_MARK, PROFILES } from '../harness/modes.js';

/** What `claude --help` lists on **2.1.263**, read off the binary on 2026-09-08 (R23: a dated vendor fact, and
 *  one this project asserts rather than assumes). A mode outside this set is rejected by the CLI outright. */
const CHOICES: ReadonlySet<string> = new Set(['acceptEdits', 'auto', 'bypassPermissions', 'manual', 'dontAsk', 'plan']);

describe('the CLI is started in the mode the developer’s dial is on', () => {
  it('names one of the CLI’s own choices for every position of the dial', () => {
    for (const profile of PROFILES) expect(CHOICES.has(PERMISSION_MODE[profile])).toBe(true);
    expect(Object.keys(PERMISSION_MODE).sort()).toEqual([...PROFILES].sort());
  });

  it('maps each position to the mode that means the same thing', () => {
    expect(PERMISSION_MODE.manual).toBe('manual');
    expect(PERMISSION_MODE['auto-edits']).toBe('acceptEdits');
    expect(PERMISSION_MODE.plan).toBe('plan');
    // `auto` was measured before it was chosen: under it the PreToolUse hook still fires and its `deny` still
    // stops the tool, so the hook is the enforcer there exactly as it is everywhere else (2026-09-08).
    expect(PERMISSION_MODE['full-auto']).toBe('auto');
    // Never the one that turns the hook off: `bypassPermissions` would be a dial Briefy could not overrule.
    expect(Object.values(PERMISSION_MODE)).not.toContain('bypassPermissions');
  });

  it('gives the headless session no mode that approves a call before Briefy’s gate sees it (P1)', () => {
    // Headless the enforcer is `canUseTool`, and any call the SDK's own mode approves never raises it. Probed live
    // on 2026-09-13: under `auto` the gate was asked for 0 of 8 shell commands, a push and a remote branch delete
    // among them; under `acceptEdits` for every command but no write or edit inside the worktree; under `default`
    // for every one. So every position but plan is `default` — Briefy's ruling decides, as the hook does on the
    // terminal — and the one that turns the hook off is never used.
    expect(sdkMode('manual')).toBe('default');
    expect(sdkMode('auto-edits')).toBe('default');
    expect(sdkMode('full-auto')).toBe('default');
    expect(sdkMode('plan')).toBe('plan');
    for (const profile of PROFILES) expect(sdkMode(profile)).not.toBe('bypassPermissions');
  });

  it('writes Briefy’s own word for the status line, mark and all', () => {
    for (const profile of PROFILES) {
      expect(dialLine(profile)).toBe(`${DIAL_MARK[profile]} ${profile} · briefy decides`);
      // It says who decides, because the CLI's own dial is the one thing this line exists to replace.
      expect(dialLine(profile)).toContain('briefy decides');
    }
  });
});
