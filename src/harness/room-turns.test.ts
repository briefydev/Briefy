// A room's turn ledger end to end (rooms P2, task row 6): the stand-in CLI in a real room, a turn that writes a file
// the way an agent's edit lands — after the prompt's hook, which waits for the checkout to be kept — then `/turns`,
// a turn's own diff, `/undo`, and `/again` opening a second room where the turn began, the prompt its first.
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it, vi } from 'vitest';
import * as roomFixture from '../workers/room-fixture.js';
import { gitSync, headSha, screenText, until } from '../workers/fixture.js';
import { ok } from '../core/result.js';
import { reviewChanges } from './branch-diff.js';
import { ownWorkIn } from '../memory/store-goals.js';
import { asPersonFor } from '../memory/work-origin.js';
import { BACK } from './room-done.js';
import { AWAY_MS } from './room-away.js';
import { PUT } from './room-checks.js';
import { turnControls } from './room-turns.js';
import { turnRef } from './room-ledger.js';
import type { RoomOpen } from './rooms-api.js';
import { CLI, opened, roomsOn, typed, WAIT_MS, type Held } from './rooms-fixture.js';
import { onHost } from '../workers/jail-fixture.js';

/** A branch's tip by its name, or git's refusal: what a read by that name meets. */
const tipOf = (repo: string, name: string): string => {
  try { return gitSync(repo, ['rev-parse', '--verify', '--quiet', `refs/heads/${name}`]).trim(); } catch (e) { return `no tip: ${String(e)}`; }
};
const descends = (repo: string, from: string, tip: string): boolean => {
  try { gitSync(repo, ['merge-base', '--is-ancestor', from, tip]); return true; } catch { return false; }
};
const filesIn = (repo: string, commit: string): readonly string[] => gitSync(repo, ['ls-tree', '--name-only', commit]).trim().split('\n');

/** How often the test reads the stand-in's screen while it waits for the draft's echo. */
const ECHO_POLL_MS = 25;

/** A turn typed into the room, waited on until its CLI says it ended — the row no longer working: its checks may take
 *  the row at once, faster than a read of it on Linux, where the jail starts in a moment. */
const turn = async (h: Held, id: string, line: string): Promise<void> => {
  typed(h, id, `${line}\r`);
  if (!(await until(() => h.rooms.said(id)?.claimed === `did: ${line}` && !h.row(id).lastAction.startsWith('working'), WAIT_MS))) throw new Error(`turn "${line}" never ended`);
};

const text = (r: { readonly ok: true; readonly value: string } | { readonly ok: false; readonly error: string }): string => (r.ok ? r.value : `refused: ${r.error}`);

/** A room open, numbered past `rooms.test.ts`'s — a room's worker id is its task's, and both files share the run's
 *  home: two `room-1`s at once would share one terminal fifo — and the commands on its turns. */
const roomHere = async (answer = BACK, how?: RoomOpen): Promise<{ readonly h: Held; readonly id: string; readonly c: ReturnType<typeof turnControls> }> => {
  const h = await roomsOn(answer);
  h.store.ensureTask('40', 'a task filed before the rooms', 'implement');
  return { h, id: await opened(h, how), c: turnControls(h.rooms, 'no pool') };
};

describe('a room’s turns', () => {
  it('keeps the first turn when its CLI prompts before the pool returns its lease', async () => {
    const standInDoor = roomFixture.standInDoor;
    const turns: Promise<void>[] = [];
    const door = vi.spyOn(roomFixture, 'standInDoor').mockImplementation((dir, capability) => ({
      ...standInDoor(dir, capability),
      open: (o, r) => {
        if (r.first === undefined) throw new Error('the fast CLI needs its opening prompt');
        turns.push(Promise.resolve(r.told({ kind: 'asked', prompt: r.first })).then(() => {
          writeFileSync(join(o.cwd, 'initial.txt'), 'first\n');
          return r.told({ kind: 'reading', state: 'idle', line: 'your turn' });
        }).then(() => undefined));
        return { id: o.workerId, capability, send: async function* () { await Promise.resolve(); }, close: () => Promise.resolve(), interrupt: () => Promise.resolve() };
      },
    }));
    let h: Held | undefined;
    try {
      h = await roomsOn(BACK);
      const opened = await h.rooms.open(CLI, { first: 'write initial.txt first' });
      if (!opened.ok) throw new Error(opened.error);
      await Promise.all(turns);
      const controls = turnControls(h.rooms, 'no pool');
      expect(text(await controls.turns(opened.value, ''))).toMatch(/ 1 {2}write initial\.txt first — \+1 −0 in 1 file/u);
      expect(text(await controls.turns(opened.value, '1'))).toContain('+first');
    } finally {
      await h?.close();
      door.mockRestore();
    }
  });

  onHost('are kept before the turn touches a file, listed with what each changed, read as a diff, and undone', async () => {
    const { h, id, c } = await roomHere();
    await turn(h, id, 'write notes.txt first draft');
    await turn(h, id, 'only a question');
    await turn(h, id, '<task-notification> <task-id>b1</task-id> done');
    const listed = text(await c.turns('', ''));
    expect(listed).toContain(`#${id}'s turns · ${h.row(id).branch ?? ''}`);
    // A note the CLI wrote to itself when a background task of its own ended is said as that, never as your prompt.
    expect(listed).toMatch(/ 3 {2}\(its own note: a background task ended\) — changed nothing/u);
    expect(listed).toMatch(/ 1 {2}write notes\.txt first draft — \+1 −0 in 1 file · \d\d:\d\d\n 2 {2}only a question — changed nothing/u);
    expect(text(await c.turns(id, '1'))).toContain('+first draft');
    // What its CLI said at each turn's end opens the turn's diff, each line marked: a phone shows no screen of the room.
    expect(text(await c.turns(id, '1'))).toContain(`turn 1 — write notes.txt first draft\nit said:\n> did: write notes.txt first draft\n`);
    expect(text(await c.turns(id, '2'))).toBe(`#${id} · turn 2 — only a question\nit said:\n> did: only a question\nit changed no file`);
    const choices = await c.turnChoices?.(id);
    expect(choices?.ok).toBe(true);
    if (choices?.ok) expect(choices.value.find((choice) => choice.value === '1')?.label).toContain('write notes.txt first draft');
    expect(text(await c.turns(id, '7'))).toBe(`refused: #${id} has no turn 7 — /turns ${id} lists them`);
    expect(text(await c.turns(id, 'two'))).toBe('refused: turn two? a turn is named by its number — /turns lists them');
    const worktree = h.row(id).worktree ?? '';
    expect(readFileSync(join(worktree, 'notes.txt'), 'utf8')).toBe('first draft\n');
    // The question changed nothing, so a bare /undo passes it over and takes back the edit.
    expect(text(await c.undo('', ''))).toMatch(new RegExp(`^#${id} back to before turn 1 · 1 file back as it was`, 'u'));
    expect(existsSync(join(worktree, 'notes.txt'))).toBe(false);
    expect(text(await c.turns('', ''))).toContain('in 1 file · ');
    expect(text(await c.undo('', ''))).toBe(`refused: #${id}: no turn of its own has changed a file yet — nothing to undo`);
    await h.close();
  });

  // What it said past 6,000 characters was dropped with nothing said, on a phone that shows no screen of the room.
  onHost('shows how much of a long answer a turn opens with, and where the rest of it is', async () => {
    const { h, id, c } = await roomHere();
    const long = `tell me ${'more '.repeat(1300)}`.trim();
    await turn(h, id, long);
    const shown = text(await c.turns(id, '1'));
    expect(shown).toMatch(new RegExp(`\\n> \\[\\d+ of ${String(`did: ${long}`.length)} characters shown; the rest is in #${id}'s room, where it said it\\]\\n`, 'u'));
    await h.close();
  });

  onHost('says what happened while you were away when you come back to the room after a minute or more', async () => {
    const { h, id, c } = await roomHere();
    const said: string[][] = [];
    h.bus.subscribe((e) => {
      if (e.type === 'room.away' && e.taskId === id) said.push([...e.lines]);
    });
    await turn(h, id, 'write notes.txt draft');
    // The turn's end is kept a moment after the room says it rests: the ledger's own list waits for it.
    await c.turns(id, '');
    h.rooms.left(id);
    h.rooms.attach(id);
    // Back at once: nothing to say. Back a minute later: the three lines, the reading the row had then.
    const left = Date.now();
    h.rooms.left(id);
    const reading = h.row(id).lastAction;
    const clock = vi.spyOn(Date, 'now').mockReturnValue(left + AWAY_MS + 1);
    h.rooms.attach(id);
    clock.mockRestore();
    expect(await until(() => said.length > 0, WAIT_MS)).toBe(true);
    expect(said).toEqual([['you asked: write notes.txt draft', 'away 1 min: no new turn', `now: ${reading}`]]);
    await h.close();
  });

  onHost('run the repo’s checks when a turn that changed a file ends — a failure is a card whose draft goes into the prompt, never sent', async () => {
    const { h, id } = await roomHere(PUT);
    await turn(h, id, 'write other.txt x');
    expect(await until(() => h.row(id).lastAction.startsWith(`a draft is in #${id}'s prompt`), WAIT_MS)).toBe(true);
    expect(h.cards.map((c) => c.text.split('\n')[0])).toContain(`#${id}'s checks failed after turn 1`);
    // The ask typed as a line of yours, the evidence pasted under it; the stand-in's screen wraps at its width. The
    // row speaks when the draft is written; wait for both the ask and evidence to finish echoing on the screen.
    const ask = "> The repo's checks failed after your last turn (hello) — fix it so they pass.";
    const evidence = 'What they said: hello: $ test -f hello.txt exited 1, saying nothing';
    let shown = '';
    const echoed = async (): Promise<boolean> => {
      const screen = h.rooms.screen(id);
      shown = screen.ok ? await screenText(screen.value) : '';
      return shown.includes(ask) && shown.includes(evidence);
    };
    const deadline = Date.now() + WAIT_MS;
    while (!(await echoed()) && Date.now() < deadline) await new Promise((resolve) => setTimeout(resolve, ECHO_POLL_MS));
    expect(shown).toContain(ask);
    expect(shown).toContain(evidence);
    // In the prompt, not sent: the stand-in's last turn is still the one before.
    expect(h.rooms.said(id)?.claimed).toBe('did: write other.txt x');
    await h.close();
  });

  onHost('say ✓ on the row when the checks pass after a turn', async () => {
    const { h, id } = await roomHere();
    await turn(h, id, 'write hello.txt hi');
    expect(await until(() => h.row(id).lastAction === 'idle · your turn · checks ✓', WAIT_MS)).toBe(true);
    expect(h.cards).toEqual([]);
    await h.close();
  });

  onHost('take your words as the next prompt when told at rest — the CLI opened again on its session', async () => {
    const { h, id, c } = await roomHere();
    await turn(h, id, 'write a.txt one');
    const session = h.row(id).room;
    expect(text(h.rooms.tell(id, 'write told.txt yes'))).toBe(`#${id} takes your words as its next prompt — its CLI opens again on its session`);
    expect(await until(() => h.rooms.said(id)?.claimed === 'did: write told.txt yes', WAIT_MS)).toBe(true);
    expect(readFileSync(join(h.row(id).worktree ?? '', 'told.txt'), 'utf8')).toBe('yes\n');
    expect(h.row(id).room).toBe(session);
    // With no words, Briefy's brief: your last ask, carried on.
    await until(() => h.row(id).lastAction.startsWith('idle'), WAIT_MS);
    h.rooms.tell(id, '');
    expect(await until(() => (h.rooms.said(id)?.claimed ?? '').startsWith('did: Carry on with what I asked: write told.txt yes'), WAIT_MS)).toBe(true);
    expect(text(await c.turns(id, ''))).toContain(' 3  Carry on with what I asked: write told.txt yes');
    await h.close();
  });

  onHost('tries a turn again in an agent of the person’s only while the one it comes from is theirs', async () => {
    const asPerson = asPersonFor('here'), { h, id, c } = await roomHere(BACK, { asPerson }), own = ownWorkIn(() => h.store, () => undefined);
    await turn(h, id, 'write a.txt one');
    const again = async (): Promise<string> => /^agent #(\d+) runs/u.exec(text(await c.again(CLI, id, '1', asPerson)))?.[1] ?? '';
    const before = await again();
    // Turn 1 again carries no turn before it: it begins where the room it tries again began, whose tree its start holds.
    expect(h.row(before).base).toBe(h.row(id).base);
    expect([id, before].map(own.traced)).toEqual([true, true]);
    own.heard('phone')(id, () => ok('told'));
    const after = await again();
    expect([h.row(after).origin?.kind, own.traced(after), own.traced(before)]).toEqual(['room', false, true]);
    await h.close();
  });

  // Throwaway: the read made as `/again` returns, repeated, with every ref it rests on kept for each round.
  onHost('reads an /again room as it opens, round after round, and keeps what each read rested on', async () => {
    const { h, id, c } = await roomHere();
    const start = headSha(h.repo);
    await turn(h, id, 'write a.txt one');
    await turn(h, id, 'write b.txt two');
    const safe = (f: () => string): string => { try { return f().trim(); } catch (e) { return `refused: ${String(e).split('\n')[0] ?? ''}`; } };
    const rounds: Record<string, unknown>[] = [];
    for (let n = 1; n <= 15; n += 1) {
      const again = text(await c.again(CLI, id, '2'));
      const other = /^agent #(\d+) runs/u.exec(again)?.[1] ?? '';
      const name = h.row(other).branch ?? '', there = h.row(other).worktree ?? '';
      const before = safe(() => gitSync(h.repo, ['rev-parse', turnRef(h.row(id).branch ?? '', 2, 'before')]));
      const ends = (): Record<string, string> => ({ repoTip: tipOf(h.repo, name), checkoutTip: safe(() => gitSync(there, ['rev-parse', '--verify', '--quiet', `refs/heads/${name}`])) });
      const ahead = ends();
      const read = await reviewChanges(h.store, h.repo, other);
      const behind = ends();
      const startCommit = safe(() => headSha(there));
      rounds.push({
        n, again, other, M: start, base: h.row(other).base, before, beforeNames: safe(() => filesIn(h.repo, before).join(' ')), beforeParent: safe(() => gitSync(h.repo, ['rev-parse', `${before}^`])),
        startCommit, startNames: safe(() => filesIn(h.repo, startCommit).join(' ')), name, nameAfter: h.row(other).branch, ahead, behind,
        files: read.ok ? read.value.map((f) => f.file) : `error: ${read.error}`,
      });
    }
    const missing = rounds.filter((r) => !Array.isArray(r['files']) || !r['files'].includes('a.txt'));
    expect(missing.length === 0 ? `all ${String(rounds.length)} rounds read a.txt` : JSON.stringify(missing, null, 1)).toBe(`all ${String(rounds.length)} rounds read a.txt`);
    await h.close();
  }, 180_000);

  onHost('tries a turn again in another CLI: a room whose branch starts where the turn began and whose CLI starts on its prompt', async () => {
    const { h, id, c } = await roomHere();
    const start = headSha(h.repo);
    await turn(h, id, 'write a.txt one');
    await turn(h, id, 'write b.txt two');
    const again = text(await c.again(CLI, id, '2'));
    const other = /^agent #(\d+) runs/u.exec(again)?.[1] ?? '';
    // Read at once, while its CLI's first prompt may be naming the room; asserted last, after each step it rests on.
    const earlyName = h.row(other).branch ?? '', earlyRead = await reviewChanges(h.store, h.repo, other);
    const early = { branch: earlyName, tip: tipOf(h.repo, earlyName), files: earlyRead.ok ? earlyRead.value.map((f) => f.file) : earlyRead.error };
    expect(again).toBe(`agent #${other} runs #${id}'s turn 2 in ${CLI}, on its turns before it, which land with it — ^A a on its row takes you in · /turns ${id} 2 and /turns ${other} 1 compare the two`);
    // Turn 1 lands with it, so what it lands begins where the room it tries again began, and lands where that one does:
    // its review, /diff, its checks and its card's line count all read turn 1 as its change.
    expect([h.row(other).base, h.row(other).landsOn]).toEqual([h.row(id).base, h.row(id).landsOn]);
    // 1. The room it tries again began on the repo's commit, which holds no turn of it.
    expect(h.row(id).base, 'step 1: the first room’s base').toBe(start);
    expect(filesIn(h.repo, start), 'step 1: its tree').not.toContain('a.txt');
    // Its CLI took the prompt from its command line and ran it as its own first turn, on turn 1's work.
    // …and ended it, as `turn` waits: its diff is read when the turn ends, and read before that it changed nothing (CI).
    expect(await until(() => h.rooms.said(other)?.claimed === 'did: write b.txt two' && !h.row(other).lastAction.startsWith('working'), WAIT_MS)).toBe(true);
    expect(h.row(other).brief).toBe('write b.txt two');
    const there = h.row(other).worktree ?? '';
    // 2. Its checkout started on turn 1's work: a commit of its own, not the base its change is read from.
    const from = headSha(there);
    expect(filesIn(h.repo, from), 'step 2: the tree it started from').toContain('a.txt');
    expect(from, 'step 2: its start is not its base').not.toBe(h.row(other).base);
    // 3. Its branch, by the name on its row once its first prompt named it, stands on that start.
    const tip = tipOf(h.repo, h.row(other).branch ?? '');
    expect({ tip, descends: tip === from || descends(h.repo, from, tip) }, 'step 3: its branch descends from its start').toEqual({ tip, descends: true });
    // 4. Read where its review and its card read it, at its turn's end: turn 1 is its change. Its own b.txt is not committed,
    // and the read goes by the branch, so it is not in this list.
    const read = await reviewChanges(h.store, h.repo, other);
    expect(read.ok && read.value.map((f) => f.file), 'step 4: its change at its turn’s end').toContain('a.txt');
    expect(await until(() => existsSync(join(there, 'b.txt')), WAIT_MS)).toBe(true);
    expect(readFileSync(join(there, 'a.txt'), 'utf8')).toBe('one\n');
    expect(text(await c.turns(other, ''))).toMatch(/ 1 {2}write b\.txt two — \+1 −0 in 1 file/u);
    expect(text(await c.again('', id, ''))).toBe('refused: again in which CLI? /again <cli> [task] [n]');
    // 5. The read made as it opened, by the name its row had then.
    expect({ ...early, a: Array.isArray(early.files) && early.files.includes('a.txt') }, 'step 5: the read as it opened').toEqual({ ...early, tip: from, a: true });
    await h.close();
  });
});
