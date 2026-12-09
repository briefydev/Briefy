// A tool row is a target (slice #2): the row that has a change or a result under it says which call it is,
// and the rows of an open change say which file they are — read off the rows that were drawn (E35).
import { describe, expect, it } from 'vitest';
import { callRows } from './chat.js';
import { editOf } from './edit-diff.js';
import { c } from '../paint/model.js';

const base = { verb: 'bash', subject: [c('t2', 'npm test')], fact: { kind: 'exit', code: 0 } as const };

describe('what a call row stands for', () => {
  it('a call with a result drawn under it wears its id open; folded away, it wears it shut', () => {
    const rows = callRows({ ...base, id: 't1', result: [c('t4', 'ok')] });
    expect(rows[0]?.hit).toEqual({ kind: 'call', id: 't1', open: true });
    expect(rows[1]?.hit).toBeUndefined();
    expect(callRows({ ...base, id: 't1', folded: true })[0]?.hit).toEqual({ kind: 'call', id: 't1', open: false });
  });

  it('an open edit wears its id open, and every row of its change names the file', () => {
    const change = editOf('Edit', { file_path: 'src/a.ts', old_string: 'a', new_string: 'b' });
    if (change === null) throw new Error('no edit');
    const rows = callRows({ ...base, verb: 'edit', id: 'e1', fact: { kind: 'delta', added: 1, removed: 1 }, edit: { change, open: true } });
    expect(rows[0]?.hit).toEqual({ kind: 'call', id: 'e1', open: true });
    expect(rows.slice(1).map((r) => r.hit)).toEqual([{ kind: 'file', file: 'src/a.ts' }, { kind: 'file', file: 'src/a.ts' }]);
  });

  it('a call with nothing under it, or no id, is not a target', () => {
    expect(callRows({ ...base, id: 't1' })[0]?.hit).toBeUndefined();
    expect(callRows({ ...base, result: [c('t4', 'ok')] })[0]?.hit).toBeUndefined();
  });
});
