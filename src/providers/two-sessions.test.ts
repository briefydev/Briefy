// The chat's two sessions, on stand-in ones: which of them a turn runs on, what starts and ends a process, and what
// each session is told, kept by and opened on. Counted by the sessions opened and closed, never by time.
import { describe, expect, it } from 'vitest';
import type { Stamped } from '../core/events.js';
import { ok } from '../core/result.js';
import { takesMode } from './claude-controls.js';
import { savedThreads } from './codex-saved.js';
import { twoSeats, openedOn, savedOf, type Seat } from './two-sessions.js';
import { EMPTY_USAGE, type ChatRequest, type Launch, type OpenedOn, type Provider, type StreamEvent } from './types.js';

const row = (id: string, of: object = {}, by = 'claude'): Stamped => ({ type: 'front.saved', by, id, ...of, seq: 1, at: 1 });
type Opened = { readonly launch: Launch; readonly on: OpenedOn; readonly mine: () => boolean };
const DONE: StreamEvent = { type: 'done', usage: EMPTY_USAGE, finish: 'stop', providerTtftMs: 0 };

/** What the CLI answers where it does not take a mode, and the one note its person reads of it. */
const OFF = 'Auto mode is turned off by your settings';
const NOTE = `This turn runs in Briefy’s sandbox: Claude Code did not take its auto mode (${OFF}). On auto-edits or manual you decide each step, and your own lines’ commands run as you.`;
/** A chat on two stand-in sessions: `takes` answers each permission mode, `kept` what became of a conversation taken up. */
const chat = (o: { readonly on?: OpenedOn; readonly takes?: (mode: string, asked: number) => boolean; readonly kept?: (on: OpenedOn) => 'held' | 'gone' } = {}) => {
  const opened: Opened[] = [], closed: Launch[] = [], ran: string[] = [], steered: string[] = [], modes: string[] = [], rows: Stamped[] = [];
  let turn = 't0', n = 0, during: () => void = () => undefined;
  const open = (launch: Launch, on: OpenedOn, mine: () => boolean): Seat => {
    opened.push({ launch, on, mine });
    let named: Parameters<NonNullable<Provider['saved']>['named']>[0] = () => undefined;
    const id = on.resume ?? `${launch}-${String(opened.length)}`;
    return {
      permits: (mode) => { modes.push(mode); return Promise.resolve((o.takes ?? (() => true))(mode, modes.length) ? null : OFF); },
      provider: {
        id: 'claude-session', toolMode: 'managed', keepsHistory: true,
        steer: (text) => { steered.push(`${launch}: ${text}`); return Promise.resolve(true); },
        saved: { named: (listener) => { named = listener; }, ...(on.resume === null ? {} : { kept: () => Promise.resolve((o.kept ?? (() => 'held'))(on)) }) },
        // eslint-disable-next-line @typescript-eslint/require-await
        async *stream() { ran.push(launch); named(id); during(); yield DONE; },
        close: () => { closed.push(launch); return Promise.resolve(); },
      },
    };
  };
  const provider = twoSeats({ open, mode: () => 'auto', turn: () => turn }, o.on ?? { resume: null });
  provider.saved?.named((id, _totals, of) => { rows.push(row(id, of)); });
  /** The turn's stream on what it `sat` as, to its end: the notes it was given. */
  const read = async (sat: object, signal?: AbortSignal): Promise<readonly string[]> => {
    const notes: string[] = [];
    for await (const e of provider.stream({ messages: [], tools: [], ...sat } as unknown as ChatRequest, signal)) if (e.type === 'unmodeled') notes.push(e.text);
    return notes;
  };
  /** One turn: `mine`, a line of the person's own. The notes it was given. */
  const line = async (whose: 'mine' | 'theirs', then: () => void = () => undefined): Promise<readonly string[]> => {
    turn = `t${String(n += 1)}`;
    during = then;
    return read(await provider.sits?.({ mine: whose === 'mine' }, new AbortController().signal) ?? {});
  };
  return { provider, line, read, opened, closed, ran, steered, modes, rows };
};

describe('the chat’s two sessions', () => {
  it('runs a line in the sandbox and opens no other session, where it is not the person’s own', async () => {
    const c = chat();
    await c.line('theirs');
    await c.line('theirs');
    expect([c.opened.map((s) => s.launch), c.ran, c.modes]).toEqual([['sandbox'], ['sandbox', 'sandbox'], []]);
  });

  it('starts no process and ends none for another sender’s line, before or after the person’s own', async () => {
    const c = chat();
    for (const whose of ['mine', 'theirs', 'mine', 'theirs', 'mine'] as const) await c.line(whose);
    expect(c.ran).toEqual(['yours', 'sandbox', 'yours', 'sandbox', 'yours']);
    expect([c.opened.map((s) => s.launch), c.closed]).toEqual([['sandbox', 'yours'], []]);
    await c.provider.close();
    expect([...c.closed].sort()).toEqual(['sandbox', 'yours']);
  });

  it('opens the person’s session once, ahead of their first line, only where it is told they are here', async () => {
    const c = chat();
    expect(c.opened.map((s) => s.launch)).toEqual(['sandbox']);
    c.provider.expects?.();
    c.provider.expects?.();
    await c.line('mine');
    expect([c.opened.map((s) => s.launch), c.ran]).toEqual([['sandbox', 'yours'], ['yours']]);
  });

  it('closes the person’s own session where it is unseated, leaves the other, and opens it again on what it saved', async () => {
    const c = chat();
    await c.line('mine');
    await c.provider.unseats?.();
    expect([c.closed, c.provider.seat?.()]).toEqual([['yours'], 'sandbox']);
    await c.line('theirs');
    await c.line('mine');
    expect([c.ran, c.opened.map((s) => [s.launch, s.on.resume])]).toEqual([['yours', 'sandbox', 'yours'], [['sandbox', null], ['yours', null], ['yours', 'yours-2']]]);
  });

  it('opens the person’s session no second time for a turn stopped as it was unseated, before it streamed', async () => {
    const c = chat(), stop = new AbortController(), sat = await c.provider.sits?.({ mine: true }, stop.signal);
    stop.abort('set to the sandbox');
    await c.provider.unseats?.();
    await c.read(sat ?? {}, stop.signal);
    expect([c.opened.map((s) => s.launch), c.closed, c.ran.includes('yours')]).toEqual([['sandbox', 'yours'], ['yours'], false]);
  });

  it('opens no second one either where it was unseated as it found its conversation gone, until the next line', async () => {
    const c = chat({ on: { resume: null, yours: { resume: 'lost' } }, kept: () => 'gone' });
    c.provider.expects?.();
    await c.provider.unseats?.();
    await new Promise((settled) => { setImmediate(settled); });
    expect(c.opened.map((s) => s.on.resume)).toEqual([null, 'lost']);
    await c.line('mine');
    expect([c.opened.map((s) => s.on.resume), c.ran]).toEqual([[null, 'lost', 'lost', null], ['yours']]);
  });

  it('runs in the sandbox with one note, in the CLI’s own words, where it does not take auto mode, until it does again', async () => {
    let there = false;
    const c = chat({ takes: () => there });
    expect([await c.line('mine'), await c.line('mine'), c.ran]).toEqual([[NOTE], [], ['sandbox', 'sandbox']]);
    there = true;
    expect([await c.line('mine'), c.ran.at(-1)]).toEqual([[], 'yours']);
    there = false;
    expect([await c.line('mine'), c.ran.at(-1)]).toEqual([[NOTE], 'sandbox']);
  });

  it('starts the person’s session again once where it ended, and runs in the sandbox, saying why, where that fails too', async () => {
    const ended = (upTo: number) => (_mode: string, asked: number): boolean => { if (asked <= upTo) throw new Error('the CLI ended'); return true; };
    const once = chat({ takes: ended(1) }), twice = chat({ takes: ended(2) });
    expect([await once.line('mine'), once.ran, once.opened.length]).toEqual([[], ['yours'], 3]);
    expect([await twice.line('mine'), twice.ran]).toEqual([['This turn runs in Briefy’s sandbox: the CLI ended'], ['sandbox']]);
    await twice.line('mine');
    expect(twice.ran).toEqual(['sandbox', 'yours']);
  });

  it('opens each session on its own conversation after a restart, whichever answered last', async () => {
    for (const order of [['theirs', 'mine'], ['mine', 'theirs']] as const) {
      const before = chat();
      for (const whose of order) await before.line(whose);
      const after = chat({ on: openedOn(before.rows.at(-1), 'claude') });
      await after.line('mine');
      expect(after.opened.map((s) => [s.launch, s.on.resume])).toEqual([['sandbox', 'sandbox-1'], ['yours', 'yours-2']]);
    }
  });

  it('takes a conversation saved before there were two as the sandbox’s, and none of another CLI’s', () => {
    expect(openedOn(row('old'), 'claude')).toEqual({ resume: 'old', totals: undefined });
    expect([openedOn(row('old', {}, 'codex'), 'claude'), openedOn(undefined, 'claude')]).toEqual([{ resume: null }, { resume: null }]);
  });

  it('takes a Codex thread only with the launch it was saved under', () => {
    const both = row('mine', { launch: 'yours', other: { id: 'theirs' } }, 'codex');
    expect(openedOn(both, 'codex')).toMatchObject({ resume: 'theirs', yours: { resume: 'mine' } });
    expect(openedOn(row('theirs', { launch: 'sandbox' }, 'codex'), 'codex')).toEqual({ resume: 'theirs', totals: undefined });
    expect([openedOn(row('old', {}, 'codex'), 'codex'), openedOn(row('old', { launch: 'yours' }), 'codex')]).toEqual([{ resume: null }, { resume: null }]);
    expect([savedOf(both, 'codex'), savedOf(row('old'), 'codex')]).toEqual([['theirs', 'mine'], []]);
    // Another CLI's conversation, saved later: the chat comes back to its Codex threads, so neither is archived.
    const store = { recent: () => ok([both, row('c1', {}, 'cursor')]), repoKeys: () => ok([]) };
    expect([...savedThreads(store, () => [{ seq: 0 }])]).toEqual(['theirs', 'mine']);
  });

  it('opens the person’s session on none where the CLI no longer has its conversation, and says it holds nothing', async () => {
    const c = chat({ on: { resume: null, yours: { resume: 'lost' } }, kept: () => 'gone' });
    expect(await c.provider.sits?.({ mine: true }, new AbortController().signal)).toEqual({ launch: 'yours', holds: false });
    expect(c.opened.map((s) => s.on.resume)).toEqual([null, 'lost', null]);
  });

  it('names the conversation a session last had beside the other’s, after its CLI said it lacks it, until it names a new one', async () => {
    const box = chat({ on: { resume: 'kept' } });
    await box.provider.saved?.anew?.({ blank: true });
    await box.line('mine');
    const yours = chat({ on: { resume: null, yours: { resume: 'lost' } }, kept: () => 'gone' });
    await yours.provider.sits?.({ mine: true }, new AbortController().signal);
    await yours.line('theirs');
    expect([box.rows.at(-1), yours.rows.at(-1)]).toMatchObject([{ launch: 'yours', other: { id: 'kept' } }, { id: 'sandbox-1', other: { id: 'lost' } }]);
  });

  it('opens only the sandbox’s session again where that one failed', async () => {
    const c = chat();
    await c.line('mine');
    await c.provider.saved?.anew?.({ blank: true });
    expect([c.opened.map((s) => s.launch), c.closed]).toEqual([['sandbox', 'yours', 'sandbox'], ['sandbox']]);
  });

  it('takes a call of one session as a turn’s only while that turn is its own', async () => {
    const c = chat(), whose: boolean[][] = [];
    const look = (): void => { whose.push(c.opened.map((s) => s.mine())); };
    await c.line('mine', look);
    await c.line('theirs', look);
    await c.line('mine', look);
    expect(whose).toEqual([[false, true], [true, false], [false, true]]);
  });

  it('steers the session whose turn runs', async () => {
    const c = chat();
    for (const whose of ['mine', 'theirs'] as const) await c.line(whose, () => { void c.provider.steer?.('and a test'); });
    expect(c.steered).toEqual(['yours: and a test', 'sandbox: and a test']);
  });

  it('takes no line between two turns, nor for one that has not begun', async () => {
    const c = chat();
    await c.line('mine');
    const between = await c.provider.steer?.('and a test');
    const sat = c.provider.sits?.({ mine: true }, new AbortController().signal);
    expect([between, await c.provider.steer?.('and a test'), await c.provider.unsteer?.('and a test'), c.steered]).toEqual([false, false, false, []]);
    await sat;
  });

  it('settles where a turn runs once, and says that of it for as long as it runs', async () => {
    const c = chat({ takes: (_mode, asked) => asked === 1 }), seats: unknown[] = [];
    await c.line('mine', () => { seats.push(c.provider.seat?.()); });
    expect([c.modes, c.ran, seats, c.provider.seat?.()]).toEqual([['auto'], ['yours'], ['yours'], 'yours']);
    await c.line('mine', () => { seats.push(c.provider.seat?.()); });
    expect([c.ran, seats]).toEqual([['yours', 'sandbox'], ['yours', 'sandbox']]);
  });
});

describe('the mode put to an open CLI', () => {
  it('is taken by its own answer alone, and where it is not, why is in its own words', async () => {
    const asked = (answer: () => Promise<Record<string, unknown>>, alive = true): Promise<string | null> => takesMode({ alive, control: answer }, 'manual');
    expect(await asked(() => Promise.resolve({ mode: 'default' }))).toBeNull();
    expect(await asked(() => Promise.resolve({ mode: 'plan' }))).toBe('it is in plan mode');
    expect(await asked(() => Promise.reject(new Error(OFF)))).toBe(OFF);
    await expect(asked(() => Promise.reject(new Error('it ended')), false)).rejects.toThrow('it ended');
  });
});
