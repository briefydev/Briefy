// The doctor's terminal row (T21): the three questions the client asks on its way in, asked of a fake terminal
// that answers some, all or none of them — and read back as a line a person can act on.
import { describe, expect, it } from 'vitest';
import { answersLine, answersOf, probeTerminal, type Answers } from './terminal-probe.js';
import { fakeTermIo, type FakeIo } from './loop-fixture.js';
import { ASK_KITTY, ASK_POINTER, ASK_SYNC } from './terminal.js';

const ESC = String.fromCharCode(27);
const BEL = String.fromCharCode(7);
const SYNC_KNOWN = `${ESC}[?2026;2$y`;
const SYNC_UNKNOWN = `${ESC}[?2026;0$y`;
const KITTY_FLAGS = `${ESC}[?1u`;
const POINTER_DEFAULT = `${ESC}]22;default${ESC}\\`;
const POINTER_BEL = `${ESC}]22;arrow${BEL}`;
const ALL: Answers = { sync: '2', kitty: '1', pointer: 'default' };
const NONE: Answers = { sync: null, kitty: null, pointer: null };
const WAIT_MS = 40;

/** A terminal on the other end that answers each question on its own tick, one chunk per answer. */
const answering = (o: { readonly tty: boolean; readonly answer: string }): FakeIo => {
  const io = fakeTermIo({ tty: o.tty });
  const write = io.stdout.write;
  const stdout = { ...io.stdout, write: (bytes: string): number => {
    write(bytes);
    if (o.answer !== '') setTimeout(() => { io.send(o.answer); }, 1);
    return 1;
  } };
  return { ...io, stdout };
};

describe('the answers read out of the replies', () => {
  it('finds each of the three among whatever else came back, with either OSC terminator', () => {
    expect(answersOf([SYNC_KNOWN, `${ESC}[?1;2u`, KITTY_FLAGS, POINTER_DEFAULT])).toEqual(ALL);
    expect(answersOf([POINTER_BEL])).toEqual({ sync: null, kitty: null, pointer: 'arrow' });
    expect(answersOf([])).toEqual(NONE);
  });
});

describe('the line', () => {
  it('says what each answer means for the client', () => {
    expect(answersLine(ALL, { pointer: false })).toBe('DEC 2026: answered 2 (frames are kept back until whole) · kitty keyboard: answered flags 1 · OSC 22 pointer: answered "default" (shapes are sent)');
    expect(answersLine({ sync: '0', kitty: null, pointer: null }, { pointer: true })).toBe('DEC 2026: answered 0 (not known: frames are drawn as they arrive, so a fast scroll can tear) · kitty keyboard: no answer · OSC 22 pointer: no answer, but named by the environment (shapes are sent)');
    expect(answersLine(NONE, { pointer: false })).toBe('DEC 2026: no answer (frames are drawn as they arrive, so a fast scroll can tear) · kitty keyboard: no answer · OSC 22 pointer: no answer (no shapes are sent)');
  });
});

describe('the probe', () => {
  it('asks the three questions in raw mode, reads the answers, and leaves raw mode', async () => {
    const io = answering({ tty: true, answer: `${SYNC_KNOWN}${KITTY_FLAGS}${POINTER_DEFAULT}` });
    const answers = await probeTerminal(io, { waitMs: WAIT_MS });
    expect(io.written).toEqual([`${ASK_SYNC}${ASK_KITTY}${ASK_POINTER}`]);
    expect(answers).toEqual(ALL);
    expect(io.raw).toEqual([true, false]);
  });

  it('gives up after the wait on a terminal that answers only some, and reports what it got', async () => {
    const io = answering({ tty: true, answer: SYNC_UNKNOWN });
    expect(await probeTerminal(io, { waitMs: WAIT_MS })).toEqual({ sync: '0', kitty: null, pointer: null });
  });

  it('asks nothing of a pipe', async () => {
    const io = answering({ tty: false, answer: '' });
    expect(await probeTerminal(io, { waitMs: WAIT_MS })).toBeNull();
    expect(io.written).toEqual([]);
    expect(io.raw).toEqual([]);
  });
});
