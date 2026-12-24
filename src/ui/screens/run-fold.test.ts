// A command you refused is on the record in the chat without taking it over: its first lines, how long it is, and
// the press that opens them — in the room, and inside the card of the task that asked.
import { describe, expect, it } from 'vitest';
import type { Stamped } from '../../core/events.js';
import { transcriptRows, type TranscriptOptions } from '../conversation.js';
import { LOOK, stamper } from '../screen-fixture.js';
import { initial, reduce, type Screen } from '../state.js';

const ev = stamper();
const SCRIPT = ['for f in src/*.ts; do', ...Array.from({ length: 30 }, (_, i) => `  echo step ${String(i + 1)}`), 'done'].join('\n');
const asked = (what: string): Stamped => ev({ type: 'permission.request', requestId: 'r1', taskId: '4', workerId: 'w4', tool: 'Bash', what: `run: ${what}`, blastRadius: 'the worktree', reversible: false, input: {} });
const REFUSED = ev({ type: 'question.answered', questionId: 'r1', answer: 'deny' });
const BY_RULE = ev({ type: 'permission.decision', requestId: 'r1', decision: 'deny' });
const FILED = ev({ type: 'task.created', taskId: '4', brief: 'sort the files', compiled: { task: 'sort the files', constraints: [], doneWhen: [], mode: 'implement' } });
const STARTED = ev({ type: 'task.started', taskId: '4', workerId: 'w4', adapter: 'dry-run', cwd: '/w', rulesHash: '', cardHash: '', reason: '', light: false });

const screenOf = (events: readonly Stamped[]): Screen => events.reduce(reduce, initial('x'));
const drawn = (s: Screen, o: Omit<TranscriptOptions, 'look'> = {}, width = 90) => transcriptRows(s, width, [], { ...LOOK, ...o });
const textOf = (rows: ReturnType<typeof drawn>): readonly string[] => rows.map((r) => r.cells.map((cell) => cell.text).join('').replace(/^│ | *│$/gu, '').trimEnd()).filter((t) => t.trim() !== '');
const OPEN = { folds: { 'front:run:denied:r1': true } };

describe.each<readonly [string, readonly Stamped[]]>([['in the room', []], ['in its task’s card', [FILED, STARTED]]])('a long refused command %s', (_where, before) => {
  const s = screenOf([...before, asked(SCRIPT), REFUSED]);

  it('shows its first lines as written, says how long it is, and who refused it', () => {
    const rows = textOf(drawn(s));
    const at = rows.findIndex((r) => r.includes('for f in src/*.ts; do'));
    expect(rows.slice(at + 1, at + 4).map((r) => r.trim())).toEqual(['echo step 1', 'echo step 2', 'all 32 lines ▸']);
    expect(rows[at + 4]).toContain('refused by you');
    expect(rows.join('\n')).not.toContain('echo step 3');
  });

  it('opens whole at a press on that row, and shuts again', () => {
    const fold = drawn(s).find((r) => r.hit?.kind === 'call' && r.hit.id === 'run:denied:r1');
    expect(fold?.hit).toMatchObject({ open: false });
    const open = drawn(s, OPEN);
    const said = textOf(open).join('\n');
    for (const line of SCRIPT.split('\n')) expect(said).toContain(line.trim());
    expect(said).toContain('fewer ▾');
    expect(open.find((r) => r.hit?.kind === 'call' && r.hit.id === 'run:denied:r1')?.hit).toMatchObject({ open: true });
  });

  it('is drawn whole where there is no press: the transcript and a screen reader', () => {
    const said = textOf(drawn(s, { open: true })).join('\n');
    expect(said).toContain('echo step 30');
    expect(said).not.toContain('lines ▸');
  });
});

it('folds a command a rule refused the same way, and one long line by the rows it takes', () => {
  expect(textOf(drawn(screenOf([asked(SCRIPT), BY_RULE]))).join('\n')).toContain('all 32 lines ▸');
  const rows = textOf(drawn(screenOf([asked(`echo ${'word '.repeat(200)}`), REFUSED])));
  expect(rows).toHaveLength(5);
  expect(rows[3]).toBe('  the whole line ▸');
});

it.each<readonly [readonly Stamped[]]>([[[]], [[FILED, STARTED]]])('says one number for a command at every width, however its lines wrap', (before) => {
  const long = Array.from({ length: 6 }, (_, i) => `echo ${'word '.repeat(18)}${String(i)}`).join('\n');
  const s = screenOf([...before, asked(long), REFUSED]);
  const folds = [150, 120, 80, 50].map((width) => textOf(drawn(s, {}, width)).map((r) => r.trim()).filter((r) => r.endsWith('▸')));
  expect(folds).toEqual([150, 120, 80, 50].map(() => ['all 6 lines ▸']));
});

it('leaves a short command as it was: one row and who refused it', () => {
  expect(textOf(drawn(screenOf([asked('rm -rf build'), REFUSED])))).toEqual([expect.stringMatching(/denied · rm -rf build$/u), expect.stringMatching(/refused by you$/u)]);
});
