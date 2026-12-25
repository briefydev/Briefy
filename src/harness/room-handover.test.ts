import { describe, expect, it } from 'vitest';
import { writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { gitSync, headSha, workedCheckout } from '../workers/fixture.js';
import { CUT_OFF } from '../core/cut-off.js';
import { ok, type Result } from '../core/result.js';
import { RULES_FILES } from '../workers/rules-files.js';
import { batonOf, chatOf, handOver } from './room-handover.js';
import { nowBase, turnLedger, type Turn } from './room-ledger.js';
import type { Carried, Carry, Ledgered, Rooms } from './rooms-api.js';

type HandOverRooms = Pick<Rooms, 'ledger' | 'said' | 'carry'>;

const OWN = RULES_FILES[0];

/** A turn as the ledger keeps it: asked, ended, and what its CLI said at its end. */
const turn = (n: number, asked: string, said = ''): Turn => ({ n, asked, at: 0, before: `b${String(n)}`, after: `a${String(n)}`, endedAt: 1, said, undone: null });

/** Rooms whose carry is recorded and answered `how`. */
const carrying = (l: Ledgered, how: Carried = 'said'): { readonly rooms: HandOverRooms; readonly carried: Carry[] } => {
  const carried: Carry[] = [];
  return {
    carried,
    rooms: {
      ledger: () => ok(l),
      said: () => ({ asked: [], claimed: 'wrote a.txt' }),
      carry: (_id, to): Promise<Result<Carried, string>> => {
        carried.push(to);
        return Promise.resolve(ok(how));
      },
    },
  };
};

describe('an agent switched to another model or CLI (task rows 50, 113)', () => {
  it('reads the checkout as it is now — committed or not — on its HEAD, without what Briefy put there', async () => {
    const { w } = await workedCheckout();
    const head = headSha(w.path);
    expect(await nowBase(w, [OWN])).toEqual(ok(head));
    writeFileSync(join(w.path, 'a.txt'), 'new\n');
    writeFileSync(join(w.path, OWN), 'briefy rules\n');
    const base = await nowBase(w, [OWN]);
    if (!base.ok) throw new Error(base.error);
    expect(gitSync(w.path, ['rev-parse', `${base.value}^`])).toBe(head);
    expect(gitSync(w.path, ['diff', '--name-only', head, base.value])).toBe('a.txt');
    // The checkout itself is untouched: still on its HEAD, the file still uncommitted.
    expect([headSha(w.path), gitSync(w.path, ['status', '--porcelain', 'a.txt'])]).toEqual([head, '?? a.txt']);
  });

  it('hands the next CLI every ask with the answer it got, what changed, and your line', () => {
    const baton = batonOf({
      from: 'Codex',
      turns: [turn(1, 'add a login page', 'added login.tsx and a test'), turn(2, 'make it dark')],
      claimed: 'started on the dark theme',
      changed: '+40 −2 in 3 files',
      files: ['login.tsx', 'login.test.tsx'],
      since: 'abc123',
      note: 'finish the dark mode',
    });
    expect(baton).toContain('taking over this work from Codex, in the checkout it worked in');
    expect(baton).toContain('`git status` and `git diff abc123` show it');
    expect(baton).toContain('each with the answer it got:\n1. add a login page\n   → added login.tsx and a test\n2. make it dark');
    // Its last turn kept no answer of its own: what the CLI said last is said apart.
    expect(baton).toContain('What Codex said it did last: started on the dark theme');
    expect(baton).toContain('+40 −2 in 3 files — login.tsx, login.test.tsx');
    expect(baton).toContain('From the developer now: finish the dark mode');
  });

  it('says a hand-over before it as one, never as your ask, and leaves the oldest answers out first to fit its cap', () => {
    const long = 'x'.repeat(290);
    const turns = [turn(1, 'You are taking over this work from Codex, in the checkout…', 'carried on'), ...Array.from({ length: 20 }, (_, i) => turn(i + 2, `ask ${String(i + 2)}`, `${long} ${String(i + 2)}`))];
    const baton = batonOf({ from: 'Gemini', turns, claimed: '', changed: 'nothing yet', files: [], since: '', note: '' });
    expect(baton).toContain('1. (the hand-over before this one)');
    expect(baton.length).toBeLessThanOrEqual(6000);
    expect(baton).toContain(`→ ${long} 21`);
    expect(baton).not.toContain(`→ ${long} 2\n`);
    expect(baton).toContain('2. ask 2\n3. ask 3');
    expect(baton).toContain('Read the work first, then carry on from where it stopped.');
  });

  // Asks alone past the cap were cut off mid-line with nothing said, and the next CLI took the list for whole.
  it('leaves the oldest asks out of a hand-over too long for its cap, says how many, inside the cap, and never ends inside an emoji', () => {
    const turns = Array.from({ length: 40 }, (_, i) => turn(i + 1, `ask ${String(i + 1)} ${'😀'.repeat(100)}`, 'done'));
    const baton = batonOf({ from: 'Gemini', turns, claimed: '', changed: '3 files', files: [], since: '', note: 'finish it' });
    expect(baton.length).toBeLessThanOrEqual(6000);
    // The oldest asks go, counted; the newest, what changed and your line stay.
    expect(baton).toMatch(/\n\(the first \d+ did not fit a hand-over: ask the developer for them\)\n/u);
    expect(baton).toContain('40. ask 40');
    expect(baton).not.toContain('\n1. ask 1 ');
    expect(baton).toContain('What changed so far: 3 files');
    expect(baton).toContain('From the developer now: finish it');
    expect(baton.isWellFormed()).toBe(true);
  });

  it('carries the same agent on in another CLI — no new agent, no close — on the hand-over, at the model and effort chosen', async () => {
    const { w } = await workedCheckout();
    const ledger = turnLedger(w);
    await ledger.asked('add a.txt');
    writeFileSync(join(w.path, 'a.txt'), 'a\n');
    await ledger.ended(() => 'wrote a.txt');
    const { rooms, carried } = carrying({ id: '3', ledger, state: 'idle', room: w, adapter: 'codex' });
    const r = await handOver(rooms, '3', { adapter: 'raw-openai', model: 'gpt-5.5', effort: 'high', note: 'go on' });
    expect(r).toEqual(ok('#3 now on raw-openai · gpt-5.5 · high · told what was asked, answered and changed so far'));
    const [to] = carried;
    if (to?.handed === undefined) throw new Error('nothing handed');
    const { handed } = to;
    expect([to.adapter, to.model, to.effort, to.line, to.first]).toEqual(['raw-openai', 'gpt-5.5', 'high', 'switching · 1/3 · closing Codex', 'go on']);
    // Task row 122, each way a CLI takes it: the chat itself, where the work stands beside it, unseen…
    expect(handed.chat).toEqual([{ asked: 'add a.txt', said: 'wrote a.txt' }]);
    expect(handed.word).toContain('This chat began in Codex and goes on here, in the checkout it worked in');
    expect(handed.word).toContain('— a.txt');
    expect(handed.word).not.toContain('1. add a.txt');
    expect(handed.word).toContain('Its turns are this session’s history');
    // …the whole hand-over unseen, your line never in it — it is the CLI's first words…
    expect(handed.unseen).toContain('This chat began in Codex and goes on here');
    expect(handed.unseen).toContain('1. add a.txt\n   → wrote a.txt');
    expect(handed.unseen).not.toContain('go on\n');
    expect(handed.unseen).not.toContain('From the developer now');
    // …or typed as the first words, your line in it, as before.
    expect(handed.typed).toContain('You are taking over this work from Codex');
    expect(handed.typed).toContain('1. add a.txt\n   → wrote a.txt');
    expect(handed.typed).toContain('From the developer now: go on');
  });

  it('carries your asks whole with their answers — never a hand-over typed before, nor the CLI’s own words — the newest that fit', () => {
    const big = 'y'.repeat(70_000);
    const turns = [turn(1, 'You are taking over this work from Codex, in the checkout…', 'carried on'), turn(2, 'small', 'ok'), turn(3, 'first ask', big), turn(4, 'second ask', big), turn(5, 'third ask', big), turn(6, 'fourth ask', 'done')];
    // Never a gap: the small ask before the one that did not fit stays out with it.
    expect(chatOf(turns).map((t) => t.asked)).toEqual(['second ask', 'third ask', 'fourth ask']);
    expect(chatOf([turn(1, 'a', 'b')])).toEqual([{ asked: 'a', said: 'b' }]);
  });

  it('keeps the same CLI on its own session at the model chosen, told only your line, and says how a pasted hand-over waits', async () => {
    const { w } = await workedCheckout();
    const same = carrying({ id: '3', ledger: turnLedger(w), state: 'closed', room: w, adapter: 'codex' });
    expect(await handOver(same.rooms, '3', { adapter: 'codex', model: 'gpt-6-luna', note: 'faster now' })).toEqual(ok('#3 now on Codex · gpt-6-luna · same session'));
    expect(same.carried).toEqual([{ model: 'gpt-6-luna', first: 'faster now', line: 'switching · 1/3 · closing Codex' }]);
    const pasted = carrying({ id: '3', ledger: turnLedger(w), state: 'idle', room: w, adapter: 'codex' }, 'drafted');
    expect(await handOver(pasted.rooms, '3', { adapter: 'raw-openai' })).toEqual(ok('#3 now on raw-openai · its first words are in its prompt: Enter sends them'));
    const chat = carrying({ id: '3', ledger: turnLedger(w), state: 'idle', room: w, adapter: 'codex' }, 'chat');
    expect(await handOver(chat.rooms, '3', { adapter: 'raw-openai' })).toEqual(ok('#3 now on raw-openai · same chat'));
  });

  it('hands on what may still refuse the switch', async () => {
    const { w } = await workedCheckout();
    const { rooms, carried } = carrying({ id: '3', ledger: turnLedger(w), state: 'idle', room: w, adapter: 'codex' });
    const off = (): string => CUT_OFF;
    await handOver(rooms, '3', { adapter: 'raw-openai' }, off);
    expect(carried.map((to) => to.off)).toEqual([off]);
  });

  it('refuses a room at work, and the same CLI with nothing chosen — carrying nothing', async () => {
    const { w } = await workedCheckout();
    const at = (state: Ledgered['state']): ReturnType<typeof carrying> => carrying({ id: '3', ledger: turnLedger(w), state, room: w, adapter: 'codex' });
    const idle = at('idle');
    expect(await handOver(idle.rooms, '3', { adapter: 'codex', effort: '' })).toEqual({ ok: false, error: '#3 is on Codex already — pick another model, effort or CLI' });
    const working = at('working');
    expect(await handOver(working.rooms, '3', { adapter: 'raw-openai' })).toEqual({ ok: false, error: '#3 is working — one driver at a time: switch it once its turn has ended' });
    expect([idle.carried, working.carried]).toEqual([[], []]);
  });
});
