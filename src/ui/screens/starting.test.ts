// Row 59 (the owner, 2026-10-04: "the workers are visible after 10 seconds why a delay ?"). A task between its plan
// and its worker — its spec being written, its worker being made — has a row in the crew from the first second and a
// clock that starts with that step; a queued task says what it waits on. Every case here was red on the code before.
import { describe, expect, it } from 'vitest';
import type { Stamped } from '../../core/events.js';
import { afterOf, afterRow, isStartingRow, SPEC_ROW, STARTING_ROW, stepOf } from '../../core/words.js';
import { WARMING } from '../../workers/pool.js';
import { boardRow } from '../../evals/board-fixture.js';
import { stamper, wideFrame } from '../../evals/frame-fixture.js';
import { emptyTree, reduceTree, restoreTree } from '../tree.js';
import { boardOf } from './board-model.js';
import { cockpitFrom } from './cockpit-live.js';
import type { FrameInput } from './frame.js';

const AT = 1_000;
const SECOND = 1_000;
const MINUTE = 60_000;

const created = (taskId: string): Stamped => stamper(AT)({ type: 'task.created', taskId, brief: `task ${taskId}`, compiled: null });
const said = (taskId: string, detail: string, when = AT): Stamped => stamper(when)({ type: 'task.alert', taskId, kind: 'no-start', detail });
const started = (taskId: string, when: number): Stamped => stamper(when)({ type: 'task.started', taskId, workerId: `w${taskId}`, adapter: 'raw-openai', cwd: '/w', rulesHash: '', cardHash: '', reason: '', light: false });

const frame = (events: readonly Stamped[], now: number): FrameInput => {
  const f = wideFrame();
  return { ...f, live: { ...f.live, tree: events.reduce(reduceTree, emptyTree()), now } };
};
const crew = (f: FrameInput): readonly { readonly taskId?: string; readonly state: string; readonly label: string }[] => cockpitFrom(f).sidebar.workers;

describe('a task on its way to its worker (row 59)', () => {
  it('reads every step of a start as one phase — the gate’s word, the spec, the boot — and a goal’s wait as ids', () => {
    for (const line of [STARTING_ROW, SPEC_ROW, WARMING]) expect(isStartingRow(line)).toBe(true);
    expect(isStartingRow('queued · next for a slot · this machine holds 1')).toBe(false);
    expect(stepOf(SPEC_ROW)).toBe('writing its spec');
    expect(stepOf(STARTING_ROW)).toBe('');
    expect(afterOf(afterRow(['132', '133']))).toEqual(['132', '133']);
    expect(afterOf('queued')).toEqual([]);
  });

  it('stands a row in the crew from the first second, with its step and its clock — and the worker takes it over', () => {
    const begun = AT + 2 * MINUTE;
    const writing = [created('131'), said('131', SPEC_ROW, begun)];
    expect(crew(frame(writing, begun + 6 * SECOND))).toEqual([expect.objectContaining({ taskId: '131', state: 'starting', label: 'writing its spec · 0m06s' })]);
    // One row for the task, never two: the worker that starts is the row from then on.
    const working = crew(frame([...writing, started('131', begun + 16 * SECOND)], begun + 17 * SECOND));
    expect(working).toHaveLength(1);
    expect(working[0]).toEqual(expect.objectContaining({ taskId: '131', state: 'working' }));
  });

  it('keeps its clock in sight when the row carries what the filing assumed after the step', () => {
    const line = `${SPEC_ROW} · assumed the change is committed on the task branch · existing tests still pass`;
    expect(crew(frame([created('131'), said('131', line)], AT + 6 * SECOND))).toEqual([expect.objectContaining({ label: 'writing its spec · 0m06s' })]);
    expect(boardOf(frame([created('131'), said('131', line)], AT), { focused: false }).rows[0]?.body).toBe(line);
  });

  it('keeps the row a resumed task already has, and that row says it is starting', () => {
    const events = [created('7'), started('7', AT), stamper(AT)({ type: 'task.paused', taskId: '7', why: 'by you', lift: '/resume 7' }), stamper(AT)({ type: 'task.resumed', taskId: '7' }), said('7', WARMING)];
    expect(crew(frame(events, AT + SECOND))).toEqual([expect.objectContaining({ taskId: '7', state: 'starting' })]);
  });

  it.each([
    { elapsed: 6 * SECOND, time: '0m' },
    { elapsed: MINUTE + 6 * SECOND, time: '1m' },
  ])('marks a starting task on the board with its word, minute clock ($time) and step in the detail', ({ elapsed, time }) => {
    const begun = AT + 4 * MINUTE;
    const f = frame([created('131'), said('131', SPEC_ROW, begun), created('132')], begun + elapsed);
    const rows = boardOf(f, { focused: false }).rows;
    const row = rows.find((r) => r.key === '131');
    expect(row?.section).toBe('running');
    expect(row?.mark).toEqual({ ink: 'teal', text: '○', paint: { bold: true } });
    expect(row?.word.text).toBe('starting');
    expect(row?.time?.text).toBe(time);
    expect(row?.head.map((c) => c.text).join('')).toBe(`#131 · ${time}`);
    expect(row?.body).toBe(SPEC_ROW);
    // Ranked above the rows still waiting.
    expect(rows.map((r) => r.key)).toEqual(['131', '132']);
  });

  it('says what a queued task waits on, short on the row and whole in the detail', () => {
    const rows = boardOf(frame([created('132'), created('135'), created('136'), said('132', afterRow(['131'])), said('135', afterRow(['132', '133', '134']))], AT), { focused: false }).rows;
    const word = (key: string): string | undefined => rows.find((r) => r.key === key)?.word.text;
    expect(word('132')).toBe('after 131');
    expect(word('135')).toBe('after 132+2');
    expect(word('136')).toBe('queued');
    expect(rows.find((r) => r.key === '135')?.body).toBe('after #132, #133, #134');
  });

  it('starts the clock with the first step, never at the filing, and the later steps keep it', () => {
    const first = AT + 5 * MINUTE;
    const tree = [created('132'), said('132', afterRow(['131']), AT + MINUTE), said('132', STARTING_ROW, first), said('132', SPEC_ROW, first + SECOND)].reduce(reduceTree, emptyTree());
    expect(tree.tasks['132']?.startedAt).toBe(first);
  });

  it('restores the same clock for a client that attaches while the task is starting', () => {
    const row = { ...boardRow(0, 'running'), id: '9', state: 'queued', workerId: null, at: 100, updatedAt: 5_000 };
    expect(restoreTree([{ ...row, lastAction: SPEC_ROW }]).tasks['9']?.startedAt).toBe(5_000);
    expect(restoreTree([{ ...row, lastAction: afterRow(['8']) }]).tasks['9']?.startedAt).toBe(100);
  });
});
