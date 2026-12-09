// A crash in the daemon or the room holder is said once and ends the process on purpose, so it is started again: the
// relay's throw after the store closed (2026-10-20, -21) left bun's unstamped words, and the holder's said nothing.
import { describe, expect, it } from 'vitest';
import { CRASHED, guardCrashes } from './crash.js';

type Listener = (e: unknown) => void;
const guarded = (say: (line: string) => void): { readonly crash: (road: string, e: unknown) => void; readonly roads: () => readonly string[]; readonly exits: readonly number[] } => {
  const listeners = new Map<string, Listener>();
  const exits: number[] = [];
  guardCrashes('the daemon', say, { on: (road, listener) => { listeners.set(road, listener); }, exit: (code) => { exits.push(code); } });
  return { crash: (road, e) => { listeners.get(road)?.(e); }, roads: () => [...listeners.keys()], exits };
};

describe('the crash guard', () => {
  it('says a crash once, by either road, with its stack, and ends the process with CRASHED each time', () => {
    const said: string[] = [];
    const g = guarded((line) => { said.push(line); });
    g.crash('uncaughtException', new Error('database is not open'));
    g.crash('unhandledRejection', 'a bare string');
    expect(g.roads()).toEqual(['uncaughtException', 'unhandledRejection']);
    expect(said).toHaveLength(1);
    expect(said[0]).toMatch(/^the daemon crashed, exiting with 70 to be started again: Error: database is not open\n\s+at /u);
    expect(g.exits).toEqual([CRASHED, CRASHED]);
  });

  it('ends the process even when the log cannot be written', () => {
    const g = guarded(() => { throw new Error('ENOSPC'); });
    g.crash('uncaughtException', new Error('boom'));
    expect(g.exits).toEqual([CRASHED]);
  });
});
