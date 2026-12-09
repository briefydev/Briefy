// The fetch behind `/report`, `/memory` and `/checks` follows the modal, not the ask alone (the 2026-09-22 drive,
// row 20): a modal taken down by something other than Esc left its ask behind, and the same line typed again
// fetched nothing and sat on `reading…`.
import { describe, expect, it } from 'vitest';
import { z } from 'zod';
import { ok } from '../core/result.js';
import { boardRow } from '../evals/board-fixture.js';
import { initialUi } from '../ui/derive.js';
import { reading } from '../ui/screens/opened.js';
import { surfaceEffect } from './surface-effect.js';
import type { Ui } from '../ui/keymap.js';

type Stand = { readonly ui: () => Ui; readonly patch: (p: Partial<Ui>) => void; readonly run: () => void; readonly asked: () => number; readonly answer: () => Promise<void>; readonly line: () => void; readonly kept: (rows: readonly unknown[]) => void };

/** The effect on a client, reading the Ui and the screen's next seq as they are when it runs. */
const effectOn = (client: Parameters<typeof surfaceEffect>[0]['client'], ui: () => Ui, patch: (p: Partial<Ui>) => void, nextSeq = (): number => 0): (() => void) =>
  surfaceEffect({ client, state: () => ({ ui: ui(), now: 0, screen: { nextSeq: nextSeq() } }), patch, changed: () => undefined });

const stand = (): Stand => {
  let ui = initialUi({ profile: 'auto-edits', fronts: null, mouse: false });
  let asked = 0;
  let nextSeq = 0;
  let memories: readonly unknown[] = [];
  const waiting: (() => void)[] = [];
  const patch = (p: Partial<Ui>): void => {
    ui = { ...ui, ...p };
  };
  const answers: Readonly<Record<string, () => unknown>> = { 'board.list': () => [], 'memory.list': () => memories, 'grants.list': () => [] };
  const client = {
    call: (method: string) => {
      if (method === 'board.list') asked += 1;
      return new Promise<ReturnType<typeof ok>>((settle) => {
        waiting.push(() => { settle(ok(answers[method]?.() ?? '')); });
      });
    },
  };
  const run = effectOn(client, () => ui, patch, () => nextSeq);
  const answer = async (): Promise<void> => {
    while (waiting.length > 0) {
      waiting.splice(0).forEach((go) => { go(); });
      await new Promise((r) => setTimeout(r, 0));
    }
  };
  return { ui: () => ui, patch, run, asked: () => asked, answer, line: () => { nextSeq += 1; }, kept: (rows) => { memories = rows; } };
};

const typed = (arg: string): Partial<Ui> => ({ surface: { kind: 'report', arg, at: 0 }, screen: reading('report', arg) });

describe('the surface fetch follows its modal', () => {
  it('fetches again when the same report is asked after ^L took the modal down', async () => {
    const s = stand();
    s.patch(typed('6'));
    s.run();
    await s.answer();
    s.patch({ screen: null }); // ^L: the view goes, the ask stays
    s.run();
    s.patch(typed('6'));
    s.run();
    await s.answer();
    expect(s.asked()).toBe(2);
    expect(s.ui().screen).toMatchObject({ report: { summary: 'no task #6 on this board' } });
  });

  it('drops a late answer once another screen has covered the modal', async () => {
    const s = stand();
    s.patch(typed('6'));
    s.run();
    const other = reading('checks', '');
    s.patch({ screen: other }); // a screen an event raised
    await s.answer();
    expect(s.ui().screen).toBe(other);
  });

  // The owner, 2026-10-07: `d` forgot a memory and the list went on showing it — the re-ask was the same ask, so
  // nothing was fetched. The answer lands as a line; the list reads again on it, once the act is done.
  it('reads an open list again when a line lands, so a forgotten memory goes from it', async () => {
    const s = stand();
    const row = (id: number): unknown => ({ id, kind: 'rule', text: `rule ${String(id)}`, source: 'turn:t1' });
    const listed = async (): Promise<readonly number[]> => {
      s.run();
      await s.answer();
      const shown = s.ui().screen;
      return shown?.kind === 'memory' ? shown.memory.kept.map((m) => m.id) : [];
    };
    s.kept([row(1), row(2)]);
    s.patch({ surface: { kind: 'memory', arg: '', at: 1 }, screen: reading('memory', '') });
    expect(await listed()).toEqual([1, 2]);
    s.kept([row(1)]); // `d` on #2, answered
    s.line(); // …and said
    expect(await listed()).toEqual([1]);
  });

  // 2026-10-18: a report is its own call now (`board.report`), so the one asked first can answer after the one asked next.
  it('keeps the task opened last when the report opened before it answers late', async () => {
    let ui = initialUi({ profile: 'auto-edits', fronts: null, mouse: false });
    let late = (): void => undefined;
    const client = {
      call: (method: string, params?: unknown) => {
        if (method === 'board.list') return Promise.resolve(ok([5, 6].map((i) => ({ ...boardRow(i, 'done'), reported: true }))));
        const asked = z.object({ id: z.string() }).safeParse(params);
        const id = asked.success ? asked.data.id : '';
        const report = ok(JSON.stringify({ kind: 'report', summary: `the report of #${id}`, changes: [] }));
        if (method !== 'board.report') return Promise.resolve(ok(''));
        return id === '6' ? new Promise<typeof report>((settle) => { late = () => { settle(report); }; }) : Promise.resolve(report);
      },
    };
    const run = effectOn(client, () => ui, (p) => { ui = { ...ui, ...p }; });
    const settled = (): Promise<void> => new Promise((r) => setImmediate(r));
    ui = { ...ui, ...typed('6') };
    run();
    ui = { ...ui, ...typed('7') };
    run();
    const shown = async (): Promise<unknown> => { await settled(); return ui.screen; };
    const seven = { report: { id: '7', summary: 'the report of #7' } };
    expect(await shown()).toMatchObject(seven);
    late(); // #6's answer, after #7 is open
    expect(await shown()).toMatchObject(seven);
  });
});
