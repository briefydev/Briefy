import { writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { workedCheckout } from '../workers/fixture.js';
import { awayLines, briefOf, toldSaid } from './room-away.js';
import { turnLedger } from './room-ledger.js';

const MIN = 60_000;

describe('while you were away (rooms task row 6)', () => {
  it('says what you asked, what the last turn did while you were gone, and what the room waits on now', async () => {
    const { w } = await workedCheckout();
    const ledger = turnLedger(w);
    const lines = (since: number, reading: string): Promise<readonly string[]> => awayLines({ ledger, room: w, since, now: since + 2 * MIN, reading });
    expect(await lines(Date.now(), 'idle · your turn')).toEqual(['you asked: nothing yet', 'away 2 min: no turn yet', 'now: idle · your turn']);
    const before = Date.now() - MIN;
    await ledger.asked('add hello.txt\nwith a second line');
    expect((await lines(before, 'working · Write hello.txt'))[1]).toBe('away 2 min: turn 1 still at work');
    writeFileSync(join(w.path, 'hello.txt'), 'hi\n');
    await ledger.ended();
    expect(await lines(before, 'idle · your turn')).toEqual(['you asked: add hello.txt with a second line', 'away 2 min: turn 1 ended — +1 −0 in 1 file', 'now: idle · your turn']);
    expect((await lines(Date.now() + MIN, ''))[1]).toBe('away 2 min: no new turn');
    expect((await lines(Date.now() + MIN, ''))[2]).toBe('now: unknown');
  });

  it('counts a file written between turns, and never takes a note the CLI wrote to itself for what you asked', async () => {
    const { w } = await workedCheckout();
    const ledger = turnLedger(w);
    await ledger.asked('start a slow job in the background');
    await ledger.ended();
    const left = Date.now() + 1;
    await new Promise((resolve) => setTimeout(resolve, 5));
    // The background job writes its file while no turn runs; then the CLI tells itself the job ended.
    writeFileSync(join(w.path, 'done.txt'), 'ok\n');
    await ledger.asked('<task-notification> <task-id>b1</task-id> the job ended');
    await ledger.ended();
    const said = await awayLines({ ledger, room: w, since: left, now: left + 2 * MIN, reading: 'idle · your turn' });
    expect(said).toEqual(['you asked: start a slow job in the background', 'away 2 min: turn 2 ended — +1 −0 in 1 file', 'now: idle · your turn']);
  });
});

describe('the brief Briefy writes for a room told nothing (the baton)', () => {
  const turn = (n: number, asked: string) => ({ n, asked, at: 0, before: 'b', after: 'a', endedAt: 1, said: '', undone: null });
  it('carries your last ask on — never a note the CLI wrote to itself — and asks for the failing checks to pass', () => {
    const turns = [turn(1, 'add a dark mode toggle'), turn(2, '<task-notification> the job ended')];
    expect(briefOf(turns, '')).toBe('Carry on with what I asked: add a dark mode toggle\n\nStop when it is done.');
    expect(briefOf(turns, 'test, lint')).toBe("Carry on with what I asked: add a dark mode toggle\n\nThe repo's checks fail (test, lint) — make them pass.\n\nStop when it is done.");
    expect(briefOf([], 'test')).toBe("The repo's checks fail (test) — make them pass. Stop when they do.");
    expect(briefOf([], '')).toBe('');
  });
});

describe('what /tell says it did, as the room’s CLI takes words on a session taken up again', () => {
  it('names its session, a new conversation where the agent never learns its own, and refuses where the words would be dropped', () => {
    expect(toldSaid('4', {}, 'fix it')).toEqual({ ok: true, value: '#4 takes your words as its next prompt — its CLI opens again on its session' });
    expect(toldSaid('4', { toldOnResume: 'new session' }, 'fix it')).toEqual({ ok: true, value: '#4 takes your words as its next prompt — its CLI opens again on a new conversation: the agent never learns which is its own' });
    expect(toldSaid('4', { toldOnResume: 'dropped' }, 'fix it')).toEqual({ ok: false, error: '#4’s CLI reads no words when it opens again — ^A a takes you in: type them there'.replace('’', "'") });
    expect(toldSaid('4', { toldOnResume: 'dropped' }, '').ok).toBe(false);
  });
});
