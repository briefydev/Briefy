// Task row 117: a bug in the client is said on its glass card and survived — not a raw stack and an exit — unless it
// keeps coming, when the screen closes in words. Driven at three heights: the listener, the terminal it hangs on, and
// the real client loop.
import { readFileSync } from 'node:fs';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { paths } from '../core/paths.js';
import { attempt } from '../core/result.js';
import { encode } from '../core/rpc.js';
import { unreadTotal } from '../core/schema.js';
import { readLine } from '../ui/client.js';
import { alone, applied, BUGS, cannotShow, survive, Unapplied } from './survive.js';
import { openTerminal } from './terminal.js';
import { clientLogFrom, Exited, fakeTermIo, spyExit } from './loop-fixture.js';
import { mount } from './drive-fixture.js';
import { onHost } from '../workers/jail-fixture.js';

const ALT_OFF = '\u001b[?1049l';

afterEach(() => {
  vi.restoreAllMocks();
  vi.useRealTimers();
});

// A newer daemon's event this window has no reader for was dropped into the client log alone: nothing on the screen
// said anything was missing.
describe('what a window is sent and cannot show', () => {
  it('is said with its count as the count moves, and an event replayed is not counted again', () => {
    const said: string[] = [];
    survive((text) => said.push(text));
    const before = unreadTotal();
    const newer = (seq: number): string => encode({ method: 'event', params: { type: 'task.teleported', taskId: '7', seq, at: 1 } }).trimEnd();
    const reader = { answer: (): void => undefined, event: (): void => undefined };
    for (const line of [newer(9101), newer(9101), newer(9102)]) readLine(line, reader);
    expect(said).toEqual([cannotShow(before + 1), cannotShow(before + 2)]);
    expect(cannotShow(1)).toBe('1 item this version cannot show — this window is older than its daemon; run briefy again for the new one');
  });
});

describe('a bug in the client', () => {
  it('is said as a failure and kept in the client log, and the client goes on', () => {
    const said: { text: string; note: string | undefined }[] = [];
    const heard = survive((text, _undo, o) => said.push({ text, note: o?.note }), () => 1_000);
    expect(heard(new Error('x is undefined'))).toBeNull();
    expect(said).toEqual([{ text: 'client threw: x is undefined', note: 'fail' }]);
    expect(readFileSync(paths.clientLog, 'utf8')).toMatch(/ bug Error: x is undefined\n\s+at /u);
  });

  it('closes the screen in words when it keeps coming, and never for bugs far apart', () => {
    let now = 0;
    const said: string[] = [];
    const heard = survive((text) => said.push(text), () => now);
    const words = Array.from({ length: BUGS.closing }, () => heard(new Error('again')));
    expect(words.slice(0, -1)).toEqual(Array.from({ length: BUGS.closing - 1 }, () => null));
    expect(words.at(-1)).toMatch(/^✕ Briefy closed its screen: it hit \d+ bugs in \d+ seconds\.\n {2}Your agents keep running — type `briefy` to open it again\.\n {2}The details are in .*client\.log$/u);
    const apart = survive(() => undefined, () => now);
    for (let i = 0; i < BUGS.closing * 2; i += 1) {
      now += BUGS.windowMs;
      expect(apart(new Error('rare'))).toBeNull();
    }
  });
});

describe('one event, one key, alone', () => {
  // The reviewer's case (row 117): a throw on one event dropped the rest of its frame's events, and settle with them.
  it('runs the rest when one throws, and hands the bug on, on its own turn of the loop', () => {
    const later: (() => void)[] = [];
    const ran: number[] = [];
    for (const n of [1, 2, 3]) {
      alone(
        () => {
          if (n === 2) throw new Error('two');
          ran.push(n);
        },
        (bug) => later.push(bug),
      );
    }
    expect(ran).toEqual([1, 3]);
    expect(later).toHaveLength(1);
    expect(() => later[0]?.()).toThrow('two');
  });
});

// S208: a throw in an event's handler was logged as a bare `bug`, its event unnamed — nothing said which update the
// screen had missed. It is that event's now: one `unapplied <type>` line with the stack, and the card says the type.
describe('an event its handler throws on (S208)', () => {
  it('runs the rest, and is logged once as that event, with its type and stack, and said with its type', () => {
    const later: (() => void)[] = [];
    const ran: string[] = [];
    for (const type of ['task.done', 'task.merged']) {
      applied(
        { type },
        () => {
          if (type === 'task.done') throw new Error('boom');
          ran.push(type);
        },
        (bug) => later.push(bug),
      );
    }
    expect([ran, later.length]).toEqual([['task.merged'], 1]);
    const handed = attempt(() => later[0]?.());
    const thrown = handed.ok ? null : handed.error;
    expect(thrown).toBeInstanceOf(Unapplied);
    const written = clientLogFrom();
    const said: string[] = [];
    expect(survive((text) => said.push(text), () => Date.now())(thrown)).toBeNull();
    expect(said).toEqual(['client threw: task.done: boom']);
    expect(written()).toHaveLength(1);
    expect(written()[0]).toMatch(/^\S+Z unapplied task\.done · Error: boom\n\s+at /u);
  });
});

describe('the terminal, told of a bug nothing caught', () => {
  /** The terminal's own handler, as the process would call it. */
  const handlerOf = (): ((e: Error) => void) => {
    const last = process.listeners('uncaughtException').at(-1);
    if (last === undefined) throw new Error('the terminal hung no handler');
    return (e) => {
      last(e, 'uncaughtException');
    };
  };
  /** A terminal opened on a fake tty, with the process's exit stood in for. */
  const opened = (): { readonly exit: ReturnType<typeof spyExit>; readonly io: ReturnType<typeof fakeTermIo>; readonly term: ReturnType<typeof openTerminal> } => {
    const io = fakeTermIo({ tty: true });
    return { exit: spyExit(), io, term: openTerminal(io, { alt: true, mouse: false, kitty: false }) };
  };

  it('keeps the screen while its listener carries on, and hands it back with the listener’s words when not', () => {
    const { exit, io, term } = opened();
    let words: string | null = null;
    term.onCrash(() => words);
    const crash = handlerOf();
    io.written.length = 0;
    crash(new Error('once'));
    expect(io.written.join('')).toBe('');
    expect(exit).not.toHaveBeenCalled();
    words = 'closing, in words';
    expect(() => {
      crash(new Error('again'));
    }).toThrow(Exited);
    expect(io.written.join('')).toContain(ALT_OFF);
    expect(io.written.join('').endsWith('closing, in words\n')).toBe(true);
    expect(exit).toHaveBeenCalledWith(1);
    term.close();
  });

  it('says the stack when its listener throws in turn', () => {
    const { exit, io, term } = opened();
    term.onCrash(() => {
      throw new Error('the listener broke');
    });
    expect(() => {
      handlerOf()(new Error('the bug'));
    }).toThrow(Exited);
    expect(io.written.join('')).toContain('Error: the bug');
    expect(exit).toHaveBeenCalledWith(1);
    term.close();
  });
});

describe('the client, hit by a bug', () => {
  onHost('draws it on the failure’s glass and keeps drawing', () => {
    const m = mount();
    expect(m.term.crash(new Error('cannot read x'))).toBeNull();
    const frame = m.frame().join('\n');
    expect(frame).toContain('✕  Briefy hit a bug and kept going');
    expect(frame).toContain('Cannot read x.');
    expect(frame).toMatch(/→ Details in ~.*client\.log/u);
    m.app.quit();
  });
});
