// The model writing a call (task row 100): its input read while it streams, the call named as its row will be, and said
// again only when what it says moves — the pieces of an edit as the session CLI sent them (2.1.294, 2026-10-08).
import type Anthropic from '@anthropic-ai/sdk';
import { describe, expect, it } from 'vitest';
import { changeLines, deltaIn, linesIn, ownNaming, writing, wrote, writingStep, type Writing } from './calling.js';
import { scanned, UNREAD, type Fields } from './partial-json.js';
import { writtenAs } from './claude-calls.js';
import type { StreamEvent } from './types.js';
import { weighed } from '../harness/speed-fixture.js';

type Event = Anthropic.Beta.BetaRawMessageStreamEvent;
/** The fields of an input as far as it has come, read whole: what reading it on, piece by piece, must agree with. */
const fieldsOf = (json: string): Fields => {
  const { whole, open } = scanned(json, UNREAD);
  return { whole, open };
};
const start = (index: number, id: string, name: string): Event => ({ type: 'content_block_start', index, content_block: { type: 'tool_use', id, name, input: {} } });
const piece = (index: number, partial: string): Event => ({ type: 'content_block_delta', index, delta: { type: 'input_json_delta', partial_json: partial } });
const stop = (index: number): Event => ({ type: 'content_block_stop', index });

/** Every `calling` a run of events says, in order, and the call still being written at its end. */
const said = (events: readonly Event[], cwd = '/repo'): { readonly out: readonly StreamEvent[]; readonly writing: Writing | null } => {
  let writing: Writing | null = null;
  const out: StreamEvent[] = [];
  for (const e of events) {
    const step = writingStep(e, writing, { naming: writtenAs, cwd });
    ({ writing } = step);
    if (step.out !== null) out.push(step.out);
  }
  return { out, writing };
};

describe('fieldsOf', () => {
  it('reads the fields that are whole and the one still being written', () => {
    expect(fieldsOf('')).toEqual({ whole: {}, open: null });
    expect(fieldsOf('{"file_path": "/private/t')).toEqual({ whole: {}, open: { key: 'file_path', value: '/private/t', breaks: 0, broken: false } });
    expect(fieldsOf('{"file_path": "/repo/notes.md", "old_string": "- second entry\\n", "new_string": "- a\\n- b')).toEqual({
      whole: { file_path: '/repo/notes.md', old_string: '- second entry\n' },
      open: { key: 'new_string', value: '- a\n- b', breaks: 1, broken: false },
    });
  });

  it('reads escapes, and waits for one cut in half', () => {
    expect(fieldsOf('{"a": "say \\"hi\\" \\u00e9\\t."}').whole).toEqual({ a: 'say "hi" é\t.' });
    expect(fieldsOf('{"a": "x\\').open).toMatchObject({ key: 'a', value: 'x' });
    expect(fieldsOf('{"a": "x\\u00').open).toMatchObject({ key: 'a', value: 'x' });
  });

  it('passes over numbers, flags, lists and objects, quotes and braces inside them too', () => {
    expect(fieldsOf('{"replace_all": false, "n": 12, "list": ["a\\"]", "}"], "o": {"k": "{"}, "path": "a.ts"}').whole).toEqual({ path: 'a.ts' });
    // A value not yet whole holds what follows it back: nothing is read past it.
    expect(fieldsOf('{"list": ["a", "b"').whole).toEqual({});
    expect(fieldsOf('{"key"').whole).toEqual({});
  });

  it('reads on from where the last piece stopped, and reads the same as the whole at every piece (the row 100 review)', () => {
    const json = '{"n": [1, {"k": "}\\""}], "file_path": "/repo/a b.md", "old_string": "x\\u00e9\\n", "new_string": "one\\ntwo \\"q\\"\\nthree\\n", "flag": true}';
    for (const size of [1, 2, 3, 5, 8, 13]) {
      let scan = UNREAD;
      for (let at = size; at < json.length + size; at += size) {
        const sofar = json.slice(0, Math.min(at, json.length));
        scan = scanned(sofar, scan);
        const whole = fieldsOf(sofar);
        expect({ whole: scan.whole, open: scan.open }).toEqual(whole);
      }
      expect(scan.whole).toEqual({ file_path: '/repo/a b.md', old_string: 'xé\n', new_string: 'one\ntwo "q"\nthree\n' });
    }
  });

  it('counts an open field’s lines as it grows, an escape cut in half included', () => {
    let json = '';
    let scan = UNREAD;
    const lines: number[] = [];
    for (const piece of ['{"new": "', 'a', '\\', 'nb', '\\n', '', 'c\\n\\n', 'd']) {
      json += piece;
      scan = scanned(json, scan);
      lines.push(changeLines(scan, 'new'));
      expect(changeLines(scan, 'new')).toBe(linesIn(fieldsOf(json).open?.value ?? ''));
    }
    expect(lines).toEqual([0, 1, 1, 2, 2, 2, 4, 5]);
  });
});

describe('the lines of a change', () => {
  it('counts a diff’s own lines: headers only before the first hunk, a removed `-- note` and an added `++i` counted', () => {
    expect(deltaIn(['--- note', '+++i;', ' kept'])).toEqual({ added: 1, removed: 1 });
    expect(deltaIn(['--- a/x', '+++ b/x', '@@ -1,2 +1,2 @@', '--- yaml', '+---', ' same'])).toEqual({ added: 1, removed: 1 });
    expect(deltaIn(['@@ -5,3 +5,3 @@', ' - first entry', '-- second entry', '+- second entry, edited', ' '])).toEqual({ added: 1, removed: 1 });
  });

  it('counts lines as a person does: a closing newline ends the last one', () => {
    expect([linesIn(''), linesIn('a'), linesIn('a\n'), linesIn('a\nb'), linesIn('a\nb\n')]).toEqual([0, 1, 1, 2, 2]);
    expect(changeLines(fieldsOf('{"new": "a\\nb\\nc'), 'new')).toBe(3);
    expect(changeLines(fieldsOf('{"new": "a\\nb", "path": "x'), 'new')).toBe(2);
    expect(changeLines(fieldsOf('{"new": "a'), undefined)).toBe(0);
  });
});

describe('writingStep', () => {
  it('says an edit from its first byte, names its file once the path is whole, and counts the lines it writes', () => {
    const { out, writing } = said([
      start(0, 'u1', 'Edit'),
      piece(0, '{"file_path": "/repo/no'),
      piece(0, 'tes.md", "old_string": "- second'),
      piece(0, ' entry\\n", "new_string": "- second entry\\n- one'),
      piece(0, ' more'),
      piece(0, '\\n- two'),
      piece(0, '"}'),
      stop(0),
    ]);
    expect(out).toEqual([
      { type: 'calling', id: 'u1', name: 'edit', input: {}, lines: 0 },
      { type: 'calling', id: 'u1', name: 'edit', input: { path: 'notes.md' }, lines: 0 },
      { type: 'calling', id: 'u1', name: 'edit', input: { path: 'notes.md' }, lines: 2 },
      { type: 'calling', id: 'u1', name: 'edit', input: { path: 'notes.md' }, lines: 3 },
    ]);
    expect(writing).toBeNull();
  });

  it('names Briefy’s own tools without the server’s prefix, and a call nobody draws not at all', () => {
    expect(said([start(1, 'm1', 'mcp__briefy__browser'), piece(1, '{"do": "find posts on X", "url": "https://x.com"}')]).out).toEqual([
      { type: 'calling', id: 'm1', name: 'browser', input: {}, lines: 0 },
      { type: 'calling', id: 'm1', name: 'browser', input: { do: 'find posts on X', url: 'https://x.com' }, lines: 0 },
    ]);
    expect(said([start(0, 'u2', 'ToolSearch'), piece(0, '{"query": "docs"}')]).out).toEqual([]);
    expect(said([start(0, 'u3', 'Grep'), piece(0, '{"pattern": "X 10-0'), piece(0, '8"}')]).out.map((e) => (e.type === 'calling' ? e.input : null))).toEqual([{}, { pattern: 'X 10-08' }]);
  });

  it('reads only the block it opened: a text block beside it is not its input', () => {
    const text: Event = { type: 'content_block_delta', index: 1, delta: { type: 'text_delta', text: '{"file_path": "x"}' } };
    expect(said([start(0, 'u1', 'Read'), text, stop(1)]).writing).toMatchObject({ id: 'u1', json: '' });
  });

  it('says a long write at its count’s steps and reads it once (the row 100 review: 2,501 events, 3 s of CPU)', () => {
    const body = Array.from({ length: 2600 }, (_, n) => `line ${String(n)} of a long file, written by the model`).join('\\n');
    const json = `{"file_path": "/repo/big.txt", "content": "${body}"}`;
    let w: Writing | null = writing(0, 'u9', 'Write');
    const events: StreamEvent[] = [];
    const chunks = Array.from({ length: Math.ceil(json.length / 20) }, (_, i) => json.slice(i * 20, i * 20 + 20));
    // Read once is a few passes a character, weighed in reads (rule 3); read again at each piece, the square of it.
    const reads = weighed(() => {
      for (const chunk of chunks) {
        if (w === null) break;
        const step: ReturnType<typeof wrote> = wrote(w, chunk, { naming: writtenAs, cwd: '/repo' });
        w = step.writing;
        if (step.out !== null) events.push(step.out);
      }
    });
    expect(reads).toBeLessThan(10 * json.length);
    expect(json.length).toBeGreaterThan(100_000);
    const counts = events.map((e) => (e.type === 'calling' ? e.lines : -1));
    expect(events.length).toBeLessThan(50);
    expect(counts.at(-1)).toBe(2600);
    expect(counts).toContain(9);
    expect(counts.filter((n) => n >= 100 && n % 100 !== 0)).toEqual([]);
  });

  // The owner, 2026-10-23: past a hundred lines the steps are a hundred apart, and a write at six lines a second sat on
  // `100 lines` for seventeen seconds. With a clock, a count that moved is said again once a second has passed.
  it('says a count that moved again once a second has passed, step or no step — and never one that did not move', () => {
    const body = Array.from({ length: 150 }, (_, n) => `line ${String(n)}`).join('\\n');
    const json = `{"file_path": "/repo/big.txt", "content": "${body}`;
    const at = (ms: number, w: Writing, piece: string): ReturnType<typeof wrote> => wrote(w, piece, { naming: writtenAs, cwd: '/repo', now: ms });
    const opened = at(0, writing(0, 'u7', 'Write'), json.slice(0, json.indexOf('line 120')));
    expect(opened.out?.lines).toBe(120);
    const soon = at(500, opened.writing ?? writing(0, 'u7', 'Write'), json.slice(json.indexOf('line 120'), json.indexOf('line 125')));
    expect(soon.out).toBeNull();
    const late = at(1500, soon.writing ?? writing(0, 'u7', 'Write'), json.slice(json.indexOf('line 125'), json.indexOf('line 130')));
    expect(late.out?.lines).toBe(130);
    expect(at(3000, late.writing ?? writing(0, 'u7', 'Write'), '').out).toBeNull();
  });

  it('carries no field longer than a call’s words need', () => {
    const old = 'x'.repeat(1000);
    const said = wrote(writing(0, 'c1', 'edit_file'), `{"path": "a.md", "old": "${old}", "new": "y`, { naming: ownNaming, cwd: '' }).out;
    expect(said?.input['old']?.length).toBe(200);
    expect(said?.input['path']).toBe('a.md');
  });

  it('counts the lines of Briefy’s own edit on a path whose tools are Briefy’s', () => {
    expect(ownNaming('edit_file', fieldsOf('{"path": "a.md", "old": "", "new": "one\\ntwo'), '')).toEqual({ name: 'edit_file', input: { path: 'a.md', old: '' }, lines: 2 });
  });
});
