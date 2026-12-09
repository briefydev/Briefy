// The `+` form's rows on a CLI (the owner, 2026-10-01: "choose the model, effort, type what he wants to start with",
// then "this modal needs to be improved a lot"; task row 64: `‹ default · opus-5 · sonnet-5 ›`): its model and its
// effort — and on the switch form the CLI — one line each, the chosen one filled, the row the keys are on lit, a long
// row scrolled to its choice — and a press read off the layout drawn.
import { describe, expect, it } from 'vitest';
import { keyContext } from '../../evals/kit.js';
import { rowTexts, wideFrame } from '../../evals/frame-fixture.js';
import type { Cell } from '../paint/model.js';
import type { NewPick } from '../new-form.js';
import { pressFor } from '../pointer-dialog.js';
import { cockpitScreen } from './cockpit.js';
import { cockpitFrom } from './cockpit-live.js';
import { modalHit, wideIn } from './cockpit-dialog.js';
import { pickAt, pickRows } from './room-form.js';

const MODELS = [{ model: 'gpt-6-astra', efforts: ['low', 'high'] }, { model: 'gpt-5.5', efforts: [] }];
const PICK: NewPick = { on: 'codex', offers: [{ id: 'gemini', models: [] }, { id: 'codex', models: MODELS }], model: 0, effort: 0 };
const SWITCH: NewPick = { ...PICK, switching: { taskId: '7', from: 'codex', room: true } };
const COLS = 100;
const NARROW = 40;
const text = (rows: readonly (readonly Cell[])[]): readonly string[] => rows.map((row) => row.map((cell) => cell.text).join('').trimEnd());
/** The chips that are filled: the choice made. */
const chosen = (rows: readonly (readonly Cell[])[]): readonly string[] => rows.flatMap((row) => row.filter((cell) => cell.surface !== undefined).map((cell) => cell.text.trim()));

describe('the model and effort rows', () => {
  it('show the chosen CLI’s models — its own default first — and say where an effort comes from', () => {
    const rows = pickRows(PICK, wideIn(COLS));
    expect(text(rows)).toEqual([' model   ‹ default · gpt-6-astra · gpt-5.5 ›', ' effort  ‹ default › set by the CLI · pick a model to choose']);
    expect(chosen(rows)).toEqual(['default', 'default']);
  });

  it('light the `‹ ›` of the row the keys are on, and show the chosen model’s efforts — or that it has none', () => {
    const rows = pickRows({ ...PICK, model: 1, effort: 2, row: 'effort', inRows: true }, wideIn(COLS));
    expect(text(rows).at(-1)).toBe(' effort  ‹ default · low · high ›');
    expect(chosen(rows)).toEqual(['gpt-6-astra', 'high']);
    const ends = (row: readonly Cell[]): readonly string[] => row.filter((cell) => cell.text === '‹' || cell.text === '›').map((cell) => `${cell.ink}${cell.paint?.bold === true ? '!' : ''}`);
    expect([ends(rows[0] ?? []), ends(rows[1] ?? [])]).toEqual([['t4', 't4'], ['accent!', 'accent!']]);
    // With the arrows on the answers (2026-10-05) no row is lit: ←→ are the line's.
    expect(pickRows({ ...PICK, model: 1, effort: 2, row: 'effort' }, wideIn(COLS)).map(ends)).toEqual([['t4', 't4'], ['t4', 't4']]);
    expect(text(pickRows({ ...PICK, model: 2 }, wideIn(COLS))).at(-1)).toBe(' effort  ‹ default › this model has none to choose');
  });

  it('keep each row to one line on a narrow screen, scrolled to the choice, saying there is more', () => {
    const many: NewPick = { ...PICK, offers: [{ id: 'codex', models: ['a-1', 'a-2', 'a-3', 'a-4', 'a-5', 'a-6', 'a-7', 'a-8'].map((model) => ({ model, efforts: [] })) }] };
    const first = text(pickRows(many, NARROW));
    expect(first).toHaveLength(2);
    expect(first.every((row) => row.length <= NARROW)).toBe(true);
    expect(first[0]).toMatch(/…›$/u);
    const last = text(pickRows({ ...many, model: 8 }, NARROW))[0] ?? '';
    expect(last).toContain('‹…');
    expect(last).toContain('a-1');
  });

  it('are none for a CLI that takes no model; the switch form keeps its CLI row over them', () => {
    expect(pickRows({ ...PICK, on: 'gemini' }, wideIn(COLS))).toEqual([]);
    expect(text(pickRows(SWITCH, wideIn(COLS)))[0]).toBe(' cli     ‹ gemini · codex ›');
  });
});

/** A press on the first drawn row of the form that holds `label` — at its last place there with `last` — through the
 *  frame's own hit test. */
const pressOn = (pick: NewPick, label: string, o: { readonly last?: true } = {}): ReturnType<typeof pressFor> => {
  const f = wideFrame();
  const ui = { newTask: '', newPick: pick };
  const v = cockpitFrom({ ...f, ui: { ...f.ui, ...ui } });
  const rows = rowTexts(cockpitScreen(v));
  const y = rows.findIndex((row) => row.includes(label));
  const row = rows[y] ?? '';
  const hit = modalHit(v, { cols: f.size.columns, rows: f.size.rows }, o.last === true ? row.lastIndexOf(label) : row.indexOf(label), y);
  const c = keyContext({ ui: { ...keyContext().ui, ...ui }, columns: f.size.columns });
  // A press off the dialog is Esc (`dialog-pointer.ts`).
  return hit?.hit.kind === 'away' ? { key: { escape: true } } : hit === null ? null : pressFor(c, hit, { modal: v.modals?.at(-1) ?? null });
};

describe('a press on a choice', () => {
  it('picks what is under it and gives that row the keys — off every chip, nothing', () => {
    const room = wideIn(COLS);
    const column = (row: string, word: string): number => row.indexOf(word);
    const [models = '', efforts = ''] = text(pickRows({ ...PICK, model: 1 }, room));
    expect(pickAt({ ...PICK, effort: 1 }, 0, column(models, 'gpt-6-astra'), room)).toMatchObject({ model: 1, effort: 0, row: 'model' });
    expect(pickAt({ ...PICK, model: 1 }, 1, column(efforts, 'high'), room)).toMatchObject({ model: 1, effort: 2, row: 'effort' });
    expect(pickAt(PICK, 0, 1, room)).toBeNull();
    const [clis = ''] = text(pickRows(SWITCH, room));
    expect(pickAt(SWITCH, 0, column(clis, 'gemini'), room)).toMatchObject({ on: 'gemini', model: 0, row: 'cli' });
  });

  // The capsule (2026-10-13): every part of the bar is the key it stands for (M1).
  it('on the capsule’s bar: the chip is ⇥, ↵ is Enter, and a `‹ ›` choice steps with the arrows put on its row', () => {
    expect(pressOn(PICK, 'codex ⌄')).toEqual({ key: { tab: true } });
    expect(pressOn(PICK, '↵', { last: true })).toEqual({ key: { return: true } });
    expect(pressOn(PICK, '‹')).toEqual({ set: { newPick: { ...PICK, inRows: true, row: 'model' } }, key: { leftArrow: true } });
    expect(pressOn(PICK, '‹', { last: true })).toEqual({ set: { newPick: { ...PICK, inRows: true, row: 'effort' } }, key: { leftArrow: true } });
    expect(pressOn(PICK, ' default ')).toEqual({ set: { newPick: { ...PICK, inRows: true, row: 'model' } }, key: { rightArrow: true } });
    // Off the glass is Esc, which shuts the panel first and then the box (`keymap-cockpit.ts`).
    expect(pressOn(PICK, 'repos')).toEqual({ key: { escape: true } });
  });

  // The pins' own row went with the launch menu's tidy (2026-11-12): each worker is listed once, so a press on its
  // name is a press on its row.
  it('in the panel: a row is the bar moved there and ↵ — and a greyed one takes nothing', () => {
    const open: NewPick = { ...PICK, on: 'task', panel: { filter: '', at: 0 } };
    expect(pressOn(open, 'gemini')).toEqual({ set: { newPick: { ...open, panel: { filter: '', at: 1 } } }, key: { return: true } });
    expect(pressOn(open, 'codex    ready')).toEqual({ set: { newPick: { ...open, panel: { filter: '', at: 2 } } }, key: { return: true } });
    expect(pressOn(open, 'esc back')).toEqual({ key: { escape: true } });
    const greyed: NewPick = { ...open, offers: PICK.offers.map((x) => ({ ...x, unavailable: 'needs git' })), panel: { filter: '', at: 0, more: true } };
    expect(pressOn(greyed, 'needs git')).toBeNull();
  });
});
