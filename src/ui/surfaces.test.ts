// The rendering table (pass 4 §2). The point of the table is that it is total over what the pass keeps: a
// command with no surface answers with a paragraph in the middle of a conversation, which is the defect.
import { describe, expect, it } from 'vitest';
import { argOf, askOf, commandOf, SURFACE, surfaceOf, undoOf, type Surface } from './surfaces.js';
import { COMMANDS } from '../core/commands.js';

/** The 24 the audit keeps in the `/` menu (wave 7 took `/plan`: the chat lists a goal's pieces), plus the two the client answers itself. Written out rather than
 *  derived, because this list is the *decision* — deriving it from the registry would only say that the
 *  registry agrees with itself, and the registry is not cut until step 3. */
const KEPT: readonly string[] = [
  '/diff', '/merge', '/pr', '/report', '/drop',
  '/resume', '/tell', '/pause', '/kill', '/trace',
  '/why', '/memory', '/forget',
  '/review', '/model', '/mode',
  '/checks', '/repo', '/init',
  '/status', '/budget', '/help',
];

/** Three of the kept commands are a **read** bare and only become news when they are given something to act on
 *  (`STILL_TEXT`), so the line they are judged by is the line a person would actually type to make them happen.
 *  `/status` has no such line yet and is checked on its own below. */
const LINE: Readonly<Record<string, string>> = { '/repo': '/repo archive old', '/budget': '/budget 5' };

describe('every command the pass keeps has a surface', () => {
  /** The rows whose surface does not exist yet and which therefore still answer in the conversation. Written
   *  out, so each is a decision somebody made and not a gap nobody noticed — and every one has a §26 row. */
  const UNBUILT: readonly string[] = ['/status', '/trace', '/review'];
  /** Answered in the conversation on purpose: `/checks` as a dialog was hidden under a card and showed nothing (live
   *  drive, 2026-12-11); the daemon's note names the declaration and what it declares. */
  const IN_CHAT: readonly string[] = ['/checks'];

  it.each(KEPT.filter((name) => !UNBUILT.includes(name) && !IN_CHAT.includes(name)))('%s is not answered with a paragraph', (name) => {
    expect(surfaceOf(LINE[name] ?? name)).not.toBe('text');
  });

  it.each(IN_CHAT)('%s is answered in the conversation, bare or not', (name) => {
    expect([surfaceOf(name), surfaceOf(`${name} write`)]).toEqual(['text', 'text']);
  });

  it('leaves a read in the conversation until it has a surface of its own', () => {
    // The audit's decision stands — the table still says toast — but what is *wired* is the answer, not the
    // name, and these two answer with a read until they are given a move to make (§2: "`/repo` on a move").
    expect(SURFACE['/repo']).toBe('toast');
    expect(surfaceOf('/repo')).toBe('text');
    expect(surfaceOf('/repo archive old')).toBe('toast');
    expect(surfaceOf('/budget')).toBe('text');
    expect(surfaceOf('/budget 5')).toBe('toast');
    // A kept memory opens its modal; a task's number is answered in words.
    expect(['/why m3', '/why never push', '/why 3', '/why #3'].map(surfaceOf)).toEqual(['modal', 'modal', 'text', 'text']);
    // `/status` is a read whichever way it is typed: it carries the fleet and the six limits behind it (P14) and
    // now `/board`'s and `/cost`'s answers too, so a toast of it is not a toast. `/trace` and `/review` name a
    // pane §2 asks for and **nobody built** — quieting their text on the strength of the table would answer the
    // command with nothing at all. Each keeps the conversation until its surface exists (§26).
    for (const name of UNBUILT) expect(surfaceOf(`${name} 3`), name).toBe('text');
    // …and the table still records the decision, so what is missing is the wiring and not the intent.
    expect([SURFACE['/trace'], SURFACE['/review'], SURFACE['/status']]).toEqual(['pane', 'pane', 'toast']);
  });

  it('names only commands that exist in the registry', () => {
    const known = new Set(COMMANDS.map((c) => c.name));
    for (const name of Object.keys(SURFACE)) expect(known.has(name), name).toBe(true);
  });

  it('spends each surface on what it is for', () => {
    const kinds = (want: Surface): readonly string[] => Object.entries(SURFACE).filter(([, s]) => s === want).map(([n]) => n).sort();
    // What you read for a while, what you read once and act on, what happened, what needs your word.
    expect(kinds('pane')).toEqual(['/diff', '/review', '/trace']);
    expect(kinds('modal')).toEqual(['/help', '/memory', '/mode', '/model', '/report', '/why']);
    expect(kinds('card')).toEqual(['/init']);
  });
});

describe('reading a typed line', () => {
  it('takes the command and its argument apart', () => {
    expect(commandOf('/report 3')).toBe('/report');
    expect(argOf('/report 3')).toBe('3');
    expect(argOf('/memory')).toBe('');
    expect(argOf('  /memory rule  ')).toBe('rule');
  });

  it('is not fooled by a path or a line that merely starts with a slash', () => {
    expect(commandOf('/usr/bin/env')).toBe('');
    expect(surfaceOf('/usr/bin/env')).toBe('text');
    expect(commandOf('what merged')).toBe('');
  });

  it('says in the corner what happened, and only what happened', () => {
    for (const line of ['/merge 3', '/pr 3', '/pause 3', '/resume 3', '/kill all', '/drop 3', '/tell 3 again', '/forget 9']) {
      expect(surfaceOf(line), line).toBe('toast');
    }
  });

  it('names what ^Z takes back, and nothing it would not', () => {
    // The daemon's undo reads the event tail, so the label is honest however the merge was reached — and a
    // label offered where `^Z` would do nothing is the dead end the pass exists to remove.
    expect(undoOf('/merge 3')).toBe('the merge');
    expect(undoOf('/pause 3')).toBe('');
    expect(undoOf('hello')).toBe('');
  });

  it('asks for exactly the two surfaces a command fetches', () => {
    expect(askOf('/report 3')).toEqual({ kind: 'report', arg: '3' });
    expect(askOf('/memory rule')).toEqual({ kind: 'memory', arg: 'rule' });
    // `/checks` is a line the chat answers, bare or not: as a dialog a card hid it and it showed nothing (live
    // drive, 2026-12-11), and `/checks write` must reach the daemon (M1).
    expect(askOf('/checks')).toBeNull();
    expect(askOf('/checks write')).toBeNull();
    expect(askOf('/checks ci')).toBeNull();
    // The other modals already hold state of their own, so they are opened where that state lives.
    expect(askOf('/model')).toBeNull();
    expect(askOf('/merge 3')).toBeNull();
  });
});
