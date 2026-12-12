// Task row 118: an error's exact fix is the composer's suggestion — drawn dim in the empty composer, Tab takes it into
// the line and Enter sends that line (the owner, 2026-11-12: Enter alone never sends a guess) — and a failure with no
// exact fix leaves the composer as it was. Driven on the real client loop.
import { describe, expect, it } from 'vitest';
import { emitted, mount, type Mounted } from './drive-fixture.js';
import { stampedSchema, type Stamped } from '../core/events.js';
import { failedEvent } from '../providers/stream.js';
import { NO_REPORT_ERROR } from '../workers/report.js';

let seq = 0;
/** An event as the daemon's own schema reads it (R9: parsed, never cast). */
const ev = (e: Record<string, unknown>): Stamped => stampedSchema.parse({ seq: (seq += 1), at: seq, repo: '', ...e });
/** `made`: the error as its maker said it — its words, and the fault where it knows one (`core/fault.ts`). */
const failedTurn = (m: Mounted, input: string, made: string | { readonly message: string; readonly fault?: unknown }): void => {
  const turnId = `t${String(seq)}`;
  emitted(m, ev({ type: 'turn.started', turnId, kind: 'chat', input }), ev({ type: 'turn.error', turnId, ...(typeof made === 'string' ? { message: made } : made) }));
};
/** The composer's row: the last the prompt glyph opens — your sent lines above it wear the glyph too. */
const composer = (m: Mounted): string => m.frame().findLast((r) => r.includes('❯ ')) ?? '';
/** What reached the daemon as a line. */
const lines = (m: Mounted): readonly unknown[] => m.fake.asked.filter((a) => a.method === 'turn.run').map((a) => a.params);
/** Enter alone on the empty composer. */
const sent = (m: Mounted): readonly unknown[] => {
  m.term.feed('\r');
  m.app.flush();
  return lines(m);
};
/** Tab takes the suggestion into the line, then Enter sends the line. */
const taken = (m: Mounted): readonly unknown[] => {
  m.term.feed('\t');
  m.app.flush();
  return sent(m);
};

describe('an error’s fix in the composer', () => {
  it('offers the line again where the model ran out of time: Enter alone sends nothing, Tab then Enter sends it', () => {
    const m = mount();
    // The chat's provider caught its clock's end (`providers/stream.ts failedEvent`) and said it as its fault.
    const timedOut = failedEvent('codex-thread: The operation was aborted due to timeout', new DOMException('The operation was aborted due to timeout', 'TimeoutError'));
    failedTurn(m, 'add a dark mode toggle', { message: timedOut.message, fault: timedOut.fault });
    expect(composer(m)).toContain('add a dark mode toggle');
    expect(sent(m)).toEqual([]);
    expect(taken(m)).toEqual([{ input: 'add a dark mode toggle' }]);
    m.app.quit();
  });

  it('offers a shell fix as the exact command after `!`', () => {
    const m = mount();
    failedTurn(m, 'set up the project', 'this folder is not a git repo — `git init` here, or start briefy inside one');
    expect(composer(m)).toContain('!git init');
    expect(sent(m)).toEqual([]);
    expect(taken(m)).toEqual([{ input: '!git init' }]);
    m.app.quit();
  });

  it('offers a failed task’s command, and takes it back once the task moves', () => {
    const m = mount();
    emitted(m, ev({ type: 'task.failed', taskId: '3', message: NO_REPORT_ERROR.message, fault: NO_REPORT_ERROR.fault }));
    expect(composer(m)).toContain('/resume 3');
    emitted(m, ev({ type: 'task.resumed', taskId: '3' }));
    expect(composer(m)).not.toContain('/resume 3');
    m.app.quit();
  });

  // Words that came with no fault are said as they came: the clock's words alone offer nothing to send again.
  it('offers nothing for words that came with no fault, and nothing where nothing exact is known', () => {
    const bare = mount();
    failedTurn(bare, 'add a dark mode toggle', 'codex-thread: The operation was aborted due to timeout');
    expect(composer(bare)).not.toContain('add a dark mode toggle');
    bare.app.quit();
    const m = mount();
    failedTurn(m, '/pr 3', "push failed: 'origin' does not appear to be a git repository");
    expect(composer(m)).not.toContain('git remote');
    expect(composer(m)).toContain('Ask Briefy');
    expect(sent(m)).toEqual([]);
    m.app.quit();
  });
});
