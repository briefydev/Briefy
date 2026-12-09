// T61 — the one card that covers a worker's **whole session**, not one call.
//
// The drive (2026-09-21) answered it three times in thirty minutes under `auto-edits`: on the build, on the
// review — worded "read-only shell · irreversible", which is a sentence that contradicts itself twice — and
// again on a folder briefy had never seen, because "yes, and remember this" was keyed on the repo. The worktree
// *is* the sandbox, so asking leave to write inside it contradicts both the dial and the jail.
//
// Three rows, three describes: the dial grants it and says so once; below the dial it is asked once per
// machine; and the words are one table, where a reach that only reads is never irreversible.
import { describe, expect, it } from 'vitest';
import { denialOf, type PermissionRequest, type WorkerRef } from '../workers/adapter.js';
import { EVERY_DIAL, EVERY_MODE, shellReq, WRITE_REQUEST } from './fixture.js';
import { machineGate } from './gate-fixture.js';
import { rulingUnder } from './modes.js';
import { describeSession, sessionReachOf } from '../workers/describe.js';

/** The two cards an adapter raises, with no vendor in either: the gate reads the reach, never the tool's name. */
const EDITS = describeSession('this worker', { tool: 'session', cwd: '/w/slot-1', readOnly: false });
const READS = describeSession('this worker', { tool: 'session', cwd: '/w/slot-1', readOnly: true });

/** The three filings that read and report: asked for less than a build task, on the same session. */
const FILED_TO_READ = ['investigate', 'browse', 'run'] as const;

const refOf = (workerId: string, taskId: string, mode: WorkerRef['mode'] = 'implement'): WorkerRef => ({ workerId, taskId, mode });

describe('the dial grants a session whose reach is the worktree', () => {
  // Row 1. The table in full, because the fix is a *ruling* and a ruling is only as good as its table: what the
  // dial grants, what it still asks, and the two it refuses outright.
  it('is allowed by auto-edits and full-auto for the task that was filed to change the repo', () => {
    const said = EVERY_DIAL.map((dial) => `${dial}: ${rulingUnder(dial, 'implement', EDITS).verdict}`);
    // `plan` writes nothing at all while a plan is being made (§12 phase 3), and it says so rather than asking.
    expect(said).toEqual(['manual: ask', 'auto-edits: allow', 'full-auto: allow', 'plan: deny']);
  });

  it('is a read in every mode when the session may only look, so a reviewer is never asked for one', () => {
    const said = EVERY_MODE.map((mode) => rulingUnder('auto-edits', mode, READS).verdict);
    expect(said).toEqual(['allow', 'allow', 'allow', 'allow', 'allow']);
  });

  // A review may not change the code it judges, whatever the dial (A3) — so an *editing* session is refused it
  // rather than carded. A task filed to read is granted the session a build task is (the owner, 2026-11-25): it is the
  // same session in the same checkout and the same jail, and the card held every planner at its first turn.
  it('is refused to a review and granted to a task filed for less, as a build task’s is', () => {
    const said = EVERY_MODE.map((mode) => `${mode}: ${rulingUnder('auto-edits', mode, EDITS).verdict}`);
    expect(said).toEqual(['implement: allow', 'investigate: allow', 'review: deny', 'browse: allow', 'run: allow']);
  });

  // Only auto-edits moved, and only for the three filings it used to ask: one row a dial, one word a mode.
  it('moves no other dial: manual asks once, full-auto grants, plan writes nothing, a review is refused on each', () => {
    const table = EVERY_DIAL.map((dial) => `${dial}: ${EVERY_MODE.map((mode) => rulingUnder(dial, mode, EDITS).verdict).join(' ')}`);
    expect(table).toEqual(['manual: ask ask deny ask ask', 'auto-edits: allow allow deny allow allow', 'full-auto: allow allow deny allow allow', 'plan: deny deny deny deny deny']);
  });

  // The grant is the session's alone. A CLI ruled one call at a time is ruled as it was: what git can take back runs
  // and keeps its filing mark, what it cannot still asks, and a run task still may not commit.
  it('rules a single call of a task filed for less as it did: only what it cannot undo asks', () => {
    const commit = shellReq('git commit -am probe');
    const said = FILED_TO_READ.map((mode) => [rulingUnder('auto-edits', mode, WRITE_REQUEST), rulingUnder('auto-edits', mode, commit)].map((r) => `${r.verdict}${r.scope ? ' filed' : ''}`).join(', '));
    expect(said).toEqual(['allow filed, ask filed', 'allow filed, ask filed', 'allow filed, deny']);
  });

  // A card that did go up is refused, so an allow can only be the dial's and a regression is a red line, not a wait.
  it.each(FILED_TO_READ)('raises no card for a task filed %s, and says the grant once', async (mode) => {
    const r = machineGate('auto-edits', 'deny');
    expect(await r.ask('/a', refOf('w1', '1', mode), EDITS)).toBe('allow');
    expect(await r.ask('/a', refOf('w1', '1', mode), EDITS)).toBe('allow');
    expect(r.cards()).toEqual([]);
    expect(r.granted()).toEqual(['this worker may edit files and run commands for the whole session · granted by auto-edits, not asked']);
  });

  it('still refuses a review the editing session at the gate, with no card to answer yes on', async () => {
    const r = machineGate('auto-edits', 'allow');
    expect(denialOf(await r.ask('/a', refOf('w1', '1', 'review'), EDITS))).toBe('a review task may not change the code it judges — report the finding instead');
    expect([r.cards(), r.granted()]).toEqual([[], []]);
  });

  it('raises no card at all in two repos, and says so once per session', async () => {
    const r = machineGate('auto-edits');
    expect(await r.ask('/a', refOf('w1', '1'), EDITS)).toBe('allow');
    expect(await r.ask('/a', refOf('w1', '1'), EDITS)).toBe('allow');
    expect(await r.ask('/b', refOf('w2', '2'), EDITS)).toBe('allow');
    expect(r.cards()).toEqual([]);
    // Said, not asked: the blanket nobody was asked for is the one thing that must still reach the room.
    expect(r.granted()).toEqual([
      'this worker may edit files and run commands for the whole session · granted by auto-edits, not asked',
      'this worker may edit files and run commands for the whole session · granted by auto-edits, not asked',
    ]);
    // The task's next session is the same blanket in the same words: said once for the task (2026-12-08).
    expect(await r.ask('/a', refOf('w3', '1'), EDITS)).toBe('allow');
    expect(r.granted()).toHaveLength(2);
  });
});

describe('below the dial it is asked once per machine', () => {
  // Row 2. The target was already the *kind* of reach rather than this worker's path; the repo was what made the
  // third folder ask again.
  it('an “always” given in one repo answers the same card in the next', async () => {
    const r = machineGate('manual', 'always');
    expect(await r.ask('/a', refOf('w1', '1'), EDITS)).toBe('always');
    expect(await r.ask('/b', refOf('w2', '2'), EDITS)).toBe('allow');
    expect(r.cards().map((c) => `${c.tool}: ${c.what}`)).toEqual(['session: this worker may edit files and run commands for the whole session']);
  });

  it('is listed and revocable from every repo, being the machine’s and not one repo’s', async () => {
    const r = machineGate('manual', 'always');
    await r.ask('/a', refOf('w1', '1'), EDITS);
    const rows = r.store.grants('/b');
    expect(rows.ok && rows.value.map((g) => `${g.tool} ${g.target}`)).toEqual(['session files and shell in the worktree']);
    const id = rows.ok ? (rows.value[0]?.id ?? 0) : 0;
    expect(r.store.revokeGrant(id, 2)).toEqual({ ok: true, value: true });
  });

  it('widens nothing else: a grant given in one repo still answers only that repo’s other cards', async () => {
    const r = machineGate('manual', 'always');
    const write: PermissionRequest = { tool: 'Write', input: { file_path: 'src/a.ts' }, what: 'Write src/a.ts', blastRadius: 'one file in the worktree', reversible: true };
    expect(await r.ask('/a', refOf('w1', '1'), write)).toBe('always');
    expect(await r.ask('/b', refOf('w2', '2'), write)).toBe('always');
    // Two cards, because an ordinary "always" is still one repo's (M14.0) — the second repo asked again.
    expect(r.cards()).toHaveLength(2);
  });
});

describe('the words are one table', () => {
  // Row 3. "may edit files and run commands … — read-only shell · irreversible" was three contradictions in one
  // line, because the sentence and the reach were written in two places.
  it('a reach that only reads is never irreversible, and never claims to edit', () => {
    expect(READS).toEqual({ tool: 'session', input: { cwd: '/w/slot-1' }, what: 'this worker may run read-only commands for the whole session', blastRadius: 'read-only shell in the worktree', reversible: true });
  });

  it('an editing session stays irreversible: it covers every command the session runs, a push among them', () => {
    expect([EDITS.what, EDITS.blastRadius, EDITS.reversible]).toEqual(['this worker may edit files and run commands for the whole session', 'files and shell in the worktree', false]);
  });

  it('is read off the reach, so the ruling, the grant and the card all read the one word', () => {
    expect([sessionReachOf(EDITS), sessionReachOf(READS), sessionReachOf({ blastRadius: 'one file in the worktree' })]).toEqual(['edits', 'reads', null]);
  });
});
