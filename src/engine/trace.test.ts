// The input trace (T21): what the writer puts down is what the reader gets back, byte for byte and stamp for
// stamp — the owner's gesture survives the round trip, or the replay is replaying something else.
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { paths } from '../core/paths.js';
import { createInputTrace, traceFileOf } from './trace.js';
import { parseTrace } from './trace-fixture.js';

const ESC = String.fromCharCode(27);
const WHEEL = `${ESC}[<64;61;31M`;
const SYNC_ANSWER = `${ESC}[?2026;2$y`;
const ENV = { TERM_PROGRAM: 'ghostty', TERM: 'xterm-ghostty' };
const SIZE = { cols: 132, rows: 44 };
const SIZES = { sidebar: 30, dock: 16, tree: { dir: 'beside' as const, at: 0.4, a: { pane: 'p1' }, b: { pane: 'p2' } } };
const NS_PER_MS = 1_000_000;

const homes: string[] = [];
const scratch = (): string => {
  const dir = mkdtempSync(join(tmpdir(), 'briefy-trace-'));
  homes.push(dir);
  return join(dir, 'input.trace');
};
afterEach(() => {
  for (const h of homes.splice(0)) rmSync(h, { recursive: true, force: true });
});

/** A trace into a scratch file, on a clock the test moves in milliseconds, with one input already down. */
const stand = (): { readonly file: string; readonly trace: ReturnType<typeof createInputTrace>; readonly at: (ms: number) => void } => {
  const file = scratch();
  let clock = 0n;
  const trace = createInputTrace(file, { env: ENV, size: SIZE, sizes: SIZES, now: () => clock, at: new Date('2026-09-17T10:00:00.000Z') });
  trace.input('a');
  return { file, trace, at: (ms) => { clock = BigInt(Math.round(ms * NS_PER_MS)); } };
};

describe('the trace file the environment names', () => {
  it('is the home’s own on 1/true/on, the path itself when absolute, and nothing otherwise', () => {
    expect(traceFileOf({ BRIEFY_TRACE_INPUT: '1' })).toBe(paths.inputTrace);
    expect(traceFileOf({ BRIEFY_TRACE_INPUT: 'on' })).toBe(paths.inputTrace);
    expect(traceFileOf({ BRIEFY_TRACE_INPUT: '/tmp/x/own.trace' })).toBe('/tmp/x/own.trace');
    expect(traceFileOf({ BRIEFY_TRACE_INPUT: 'yes please' })).toBeNull();
    expect(traceFileOf({})).toBeNull();
  });
});

describe('the round trip', () => {
  it('keeps every input chunk, every frame’s three numbers and every reply with their stamps, in order', () => {
    const { file, trace, at } = stand();
    at(1);
    trace.reply(SYNC_ANSWER);
    at(2);
    trace.input(WHEEL);
    at(3.5);
    trace.painted({ plan: 0.4, paint: 1.25, write: 0.05 });
    at(10);
    trace.resized({ cols: 164, rows: 42 });
    at(20);
    trace.input(`${WHEEL}${WHEEL}`);
    at(21);
    trace.input('q');
    trace.stop();
    const text = readFileSync(file, 'utf8');
    expect(text.startsWith('# briefy input trace at=2026-09-17T10:00:00.000Z program="ghostty" term="xterm-ghostty" size=132x44 sizes=')).toBe(true);
    expect(text).toContain('\ns 10000 164x42\n');
    expect(text.trimEnd().endsWith('# end at=21000 inputs=4 frames=1')).toBe(true);
    const read = parseTrace(text);
    expect(read?.header).toEqual({ at: '2026-09-17T10:00:00.000Z', program: 'ghostty', term: 'xterm-ghostty', size: SIZE, sizes: SIZES });
    expect(read?.inputs).toEqual([{ at: 0, bytes: 'a' }, { at: 2000, bytes: WHEEL }, { at: 20000, bytes: `${WHEEL}${WHEEL}` }, { at: 21000, bytes: 'q' }]);
    expect(read?.frames).toEqual([{ at: 3500, plan: 0.4, paint: 1.25, write: 0.05 }]);
    expect(read?.replies).toEqual([{ at: 1000, text: SYNC_ANSWER }]);
    // The window grew ten milliseconds in: the stand replays what follows at the new size (the owner's first
    // trace had no such line, and was replayed at a size most of its gesture fell outside of).
    expect(read?.resizes).toEqual([{ at: 10000, size: { cols: 164, rows: 42 } }]);
  });

  it('takes nothing after stop, and stop twice writes one end line', () => {
    const { file, trace, at } = stand();
    trace.stop();
    at(5);
    trace.input('b');
    trace.painted({ plan: 1, paint: 1, write: 1 });
    trace.stop();
    const read = parseTrace(readFileSync(file, 'utf8'));
    expect(read?.inputs.map((i) => i.bytes)).toEqual(['a']);
    expect(read?.frames).toEqual([]);
    expect(readFileSync(file, 'utf8').split('# end')).toHaveLength(2);
  });

  it('skips a line cut short by a dying client and keeps everything before it', () => {
    const { file, trace, at } = stand();
    at(1);
    trace.input(WHEEL);
    trace.stop();
    const whole = readFileSync(file, 'utf8');
    // Cut inside the wheel's own line, as a client killed between two flushes leaves it: no closing quote.
    const cut = whole.slice(0, whole.indexOf('[<64'));
    const read = parseTrace(cut);
    expect(read?.inputs.map((i) => i.bytes)).toEqual(['a']);
  });

  it('reads nothing from a file that is not a trace', () => {
    expect(parseTrace('')).toBeNull();
    expect(parseTrace('i 1 "x"\n')).toBeNull();
    expect(parseTrace('# briefy input trace at=x program="a" term="b" size=1x1 sizes={"dock":"no"} for=60s\n')).toBeNull();
  });
});
