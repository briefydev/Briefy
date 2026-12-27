// `+`'s form, asking who does the work: Briefy, or a CLI you drive. Its answers, its keys, and what it draws in each of
// its three states.
import { describe, expect, it } from 'vitest';
import { keyContext, NO_KEYS } from '../evals/kit.js';
import { routeKey, type KeyContext } from './keymap.js';
import { choicesOf, draftOf, firstWho, nextWho, pickWho, rowsOf, whoOf, type NewPick } from './new-form.js';
import { patchedUi } from './ui-patch.js';
import { keyOf } from '../engine/input.js';
import { emptyEditor, rangeOf } from './editor.js';
import { frameInput } from '../evals/frame-fixture.js';
import { modalsOf } from './screens/cockpit-modals.js';
import type { Modal } from './screens/cockpit.js';
import { widthOf, type Cell } from './paint/model.js';
import { newTaskModal } from './screens/new-form-modal.js';
import { canvasOf } from './screens/canvas.js';
import { capsuleHit, drawCapsule } from './screens/capsule-box.js';
import { drawModal } from './screens/cockpit-dialog.js';

const OFFERS: NewPick['offers'] = [
  { id: 'gemini', models: [], name: 'Gemini', mark: '◇' },
  { id: 'codex', models: [{ model: 'gpt-6-astra', efforts: ['low', 'medium', 'high'] }], name: 'Codex', mark: '⬢', warm: true },
];
const PICK: NewPick = { on: 'task', offers: OFFERS, model: 0, effort: 0 };
const NEEDS = 'needs git — Briefy’s first task sets it up';
const GREYED: NewPick = { ...PICK, offers: OFFERS.map((o) => ({ ...o, models: [], unavailable: NEEDS })) };
const form = (pick: NewPick, text = '', over: Partial<KeyContext> = {}): KeyContext => keyContext({ ...over, ui: { ...keyContext().ui, newTask: text, newPick: pick } });
const pressed = (c: KeyContext, ...keys: readonly string[]): KeyContext => keys.reduce((state, key) => {
  const ui = routeKey({ ...state, ...keyOf(key) }).reduce((ui, cmd) => cmd.type === 'patch' ? patchedUi(ui, cmd.patch) : ui, state.ui);
  return { ...state, ui };
}, c);

describe('editing a form draft', () => {
  const forms: NewPick[] = [
    PICK,
    { ...PICK, on: 'codex', agents: true },
    { ...PICK, line: { kind: 'rename', taskId: '7' } },
    { ...PICK, line: { kind: 'tell', taskId: '7' } },
  ];
  it.each(forms)('inserts at the caret, deletes on the right side and undoes the edit in $on', (pick) => {
    const moved = pressed(form(pick, 'fix login'), ...Array<string>(5).fill('\u001b[D'), 'secure ');
    expect(moved.ui.newTask).toBe('fix secure login');
    const erased = pressed(moved, '\u007f', '\u001b[3~');
    expect(erased.ui.newTask).toBe('fix secureogin');
    expect(pressed(erased, '\u001f', '\u001f').ui.newTask).toBe('fix secure login');
    const selected = pressed(moved, '\u001b[H', '\u001b[1;2C', '\u001b[1;2C', '\u001b[1;2C');
    expect(rangeOf(draftOf(selected.ui))).toEqual({ from: 0, to: 3 });
    expect(pressed(selected, 'repair').ui.newTask).toBe('repair secure login');
  });

  it('keeps the insertion point while changing workers and tuning the model', () => {
    const moved = pressed(form(PICK, 'fix login'), ...Array<string>(5).fill('\u001b[D'));
    const chosen = pressed(moved, '\t', '3', '\u001b[B', '\u001b[C', '\u001b[A', 'secure ');
    expect(chosen.ui.newPick).toMatchObject({ on: 'codex', model: 1 });
    expect(chosen.ui.newTask).toBe('fix secure login');
  });

  it.each<NewPick>([PICK, { ...PICK, on: 'codex' }, { ...PICK, line: { kind: 'tell', taskId: '7' } }])('sends every pasted word from $on, preserving indentation', (pick) => {
    const text = `first line\n  ${'indented words '.repeat(100)}\nlast line`;
    const c = pressed(form(pick), text);
    expect(c.ui.newTask).toContain('[Pasted text #1');
    const sent = routeKey({ ...c, ...keyOf('\r') });
    expect(sent).toContainEqual(pick.line !== undefined ? { type: 'line-box', box: pick.line, text } : pick.on === 'task' ? { type: 'file-task', text } : { type: 'open-room', cli: 'codex', prompt: text });
  });

  it('draws the current insertion point after a resize and scrolls back to the start of a long draft', () => {
    const text = 'begin '.repeat(80) + 'finish';
    const f = frameInput();
    for (const wide of [36, 60]) {
      for (const cursor of [0, text.length]) {
        const m = newTaskModal({ ...f, ui: { ...f.ui, newTask: text, newDraft: { ...emptyEditor(), text, cursor }, newPick: PICK } }, wide);
        expect(m?.cells).toHaveLength(4);
        expect(m?.cells.flat().filter((cell) => cell.paint?.inverse).map((cell) => cell.text)).toEqual([cursor === 0 ? 'b' : ' ']);
        const shown = m?.cells.map((row) => row.map((cell) => cell.text).join('').replace(/^[^│]*│ /u, '').replace(/ *↵$/u, '')).join('').replace(/\s+/gu, '');
        expect(shown).toContain(cursor === 0 ? 'begin' : 'finish');
        expect(Math.max(...(m?.cells.map((row) => widthOf(row.map((cell) => cell.text).join(''))) ?? []))).toBeLessThanOrEqual(wide);
      }
    }
  });
});

describe('who does it', () => {
  it('is Briefy first, then each CLI as the daemon lists it, by its name and mark — an older daemon’s by its id', () => {
    expect(whoOf(PICK).map((w) => `${w.mark} ${w.name}`)).toEqual(['◆ Briefy', '◇ Gemini', '⬢ Codex']);
    expect(whoOf({ ...PICK, offers: [{ id: 'kimi', models: [] }] }).map((w) => w.name)).toEqual(['Briefy', 'kimi']);
  });

  it('Tab goes to the next answer that can be picked, round, and a greyed CLI is never one', () => {
    expect(nextWho(PICK)?.id).toBe('gemini');
    expect(nextWho({ ...PICK, on: 'codex' })?.id).toBe('task');
    expect(nextWho(GREYED)).toBeNull();
  });

  it('a CLI picked starts on its own defaults, the keys on its first row; one with no model has no rows', () => {
    expect(pickWho(PICK, 'codex')).toEqual({ on: 'codex', offers: OFFERS, model: 0, effort: 0, row: 'model' });
    expect(pickWho(PICK, 'gemini')).toEqual({ on: 'gemini', offers: OFFERS, model: 0, effort: 0 });
    expect(rowsOf({ ...PICK, on: 'codex' })).toEqual(['model', 'effort']);
    expect(rowsOf({ ...PICK, on: 'gemini' })).toEqual([]);
    expect(rowsOf(PICK)).toEqual([]);
  });

  it('lists a CLI’s own default first — no flag — then its models, and the chosen model’s efforts', () => {
    expect(choicesOf({ ...PICK, on: 'codex' })).toEqual({ models: ['', 'gpt-6-astra'], efforts: [''] });
    expect(choicesOf({ ...PICK, on: 'codex', model: 1 })).toEqual({ models: ['', 'gpt-6-astra'], efforts: ['', 'low', 'medium', 'high'] });
  });

  it('puts the newest of each family first, then the older ones, newest first', () => {
    const names = ['opus-5-5', 'opus-5', 'sonnet-5', 'fable-5', 'haiku-4-5', 'fable-5-1', 'opus-4-8', 'opus-4-7', 'opus-4-6', 'sonnet-4-6'];
    const pick: NewPick = { ...PICK, on: 'codex', offers: [{ id: 'codex', models: names.map((model) => ({ model, efforts: [] })) }] };
    expect(choicesOf(pick).models).toEqual(['', 'opus-5-5', 'fable-5-1', 'sonnet-5', 'haiku-4-5', 'opus-5', 'fable-5', 'opus-4-8', 'opus-4-7', 'opus-4-6', 'sonnet-4-6']);
  });
});

describe('the form’s keys', () => {
  const moved = (pick: NewPick, key: Partial<KeyContext['key']>): readonly unknown[] => routeKey(form(pick, '', { key: { ...NO_KEYS, ...key } }));
  const on: NewPick = { ...PICK, on: 'codex', row: 'model' };

  // The capsule (2026-10-13): the chip grows into a panel of workers; the line you typed waits in the bar.
  it('Tab opens the worker panel on the chip’s worker, and Tab again shuts it', () => {
    expect(moved(PICK, { tab: true })).toEqual([{ type: 'patch', patch: { newPick: { ...PICK, panel: { filter: '', at: 0 } } } }]);
    expect(moved(on, { tab: true })).toEqual([{ type: 'patch', patch: { newPick: { ...on, panel: { filter: '', at: 2 } } } }]);
    expect(moved({ ...PICK, panel: { filter: '', at: 1 } }, { tab: true })).toEqual([{ type: 'patch', patch: { newPick: PICK } }]);
  });

  it('Enter on a CLI opens it with the words it starts on; on Briefy it files the line as ever', () => {
    const enter = { ...NO_KEYS, return: true };
    expect(routeKey(form({ ...PICK, on: 'codex' }, 'fix the login', { key: enter }))).toEqual([{ type: 'open-room', cli: 'codex', prompt: 'fix the login' }]);
    expect(routeKey(form({ ...PICK, on: 'codex', model: 1, effort: 2 }, '', { key: enter }))).toEqual([{ type: 'open-room', cli: 'codex', prompt: '', model: 'gpt-6-astra', effort: 'medium' }]);
    expect(routeKey(form(PICK, 'add a test', { key: enter }))).toContainEqual({ type: 'file-task', text: 'add a test' });
  });

  // The arrows always do something.
  it('↓ walks from the bar onto the status line — model, then effort — ↑ back, and either end holds', () => {
    const codex = pickWho(PICK, 'codex');
    expect(moved(codex, { downArrow: true })).toEqual([{ type: 'patch', patch: { newPick: { ...codex, row: 'model', inRows: true } } }]);
    expect(moved({ ...codex, inRows: true }, { downArrow: true })).toEqual([{ type: 'patch', patch: { newPick: { ...codex, row: 'effort', inRows: true } } }]);
    // ↓ on the last stop stays there (task row 107: round, it went back to the top unseen).
    expect(moved({ ...codex, row: 'effort', inRows: true }, { downArrow: true })).toEqual([{ type: 'patch', patch: { newPick: { ...codex, row: 'effort', inRows: true } } }]);
    // ↑ off its first row is the bar again, its choices kept.
    expect(moved({ ...codex, model: 1, inRows: true }, { upArrow: true })).toEqual([{ type: 'patch', patch: { newPick: { ...codex, model: 1 } } }]);
    expect(moved(codex, { upArrow: true })).toEqual([]);
    // Briefy whose models are not listed has nothing to change.
    expect(moved(PICK, { downArrow: true })).toEqual([]);
  });

  it('in the panel, typing searches, ↑↓ walk, ↵ puts the worker on the chip, and a number takes a pin', () => {
    const open: NewPick = { ...PICK, panel: { filter: '', at: 0 } };
    expect(moved(open, { downArrow: true })).toEqual([{ type: 'patch', patch: { newPick: { ...open, panel: { filter: '', at: 1 } } } }]);
    expect(moved({ ...open, panel: { filter: '', at: 2 } }, { downArrow: true })).toEqual([{ type: 'patch', patch: { newPick: { ...open, panel: { filter: '', at: 2 } } } }]);
    expect(routeKey(form(open, 'fix it', { input: 'c' }))).toEqual([{ type: 'patch', patch: { newPick: { ...open, panel: { filter: 'c', at: 0 } } } }]);
    expect(routeKey(form({ ...open, panel: { filter: 'co', at: 0 } }, 'fix it', { key: { ...NO_KEYS, return: true } }))).toEqual([{ type: 'patch', patch: { newPick: pickWho(PICK, 'codex') } }]);
    expect(routeKey(form(open, 'fix it', { input: '3' }))).toEqual([{ type: 'patch', patch: { newPick: pickWho(PICK, 'codex') } }]);
    expect(routeKey(form(open, 'fix it', { input: '4' }))).toEqual([]);
    // Esc gives the panel up first, the line still typed; the box goes with the next one.
    expect(routeKey(form(open, 'fix it', { key: { ...NO_KEYS, escape: true } }))).toEqual([{ type: 'patch', patch: { newPick: PICK } }]);
    expect(routeKey(form(PICK, 'fix it', { key: { ...NO_KEYS, escape: true } }))).toEqual([{ type: 'patch', patch: { newTask: null } }]);
  });

  it('←→ choose on the row the arrows are on, and on the answers leave the line’s caret to them', () => {
    expect(moved({ ...on, effort: 2, inRows: true }, { rightArrow: true })).toEqual([{ type: 'patch', patch: { newPick: { ...on, model: 1, effort: 0, inRows: true } } }]);
    expect(moved({ ...on, row: 'effort', model: 1, inRows: true }, { leftArrow: true })).toEqual([{ type: 'patch', patch: { newPick: { ...on, row: 'effort', model: 1, effort: 3, inRows: true } } }]);
    expect(draftOf(pressed(form(on), '\u001b[C').ui).cursor).toBe(0);
    expect(draftOf(pressed(form({ ...PICK, on: 'gemini' }), '\u001b[C').ui).cursor).toBe(0);
  });

  it('passes greyed answers over: in a folder with no git, Briefy is the only stop', () => {
    const open: NewPick = { ...GREYED, panel: { filter: '', at: 0 } };
    expect(moved(open, { downArrow: true })).toEqual([{ type: 'patch', patch: { newPick: open } }]);
  });

  it('holds still while the CLI it asked for is opening', () => {
    expect(routeKey(form({ ...PICK, on: 'codex', opening: true }, 'x', { input: 'y' }))).toEqual([]);
  });
});

/** The form as the frame builds it, and its rows as text. */
const built = (pick: NewPick, text = ''): Modal => {
  const f = frameInput();
  const modal = modalsOf({ ...f, ui: { ...f.ui, newTask: text, newPick: pick } }, { cols: 100, dock: 6, menuRoom: 6 }).find((m) => m.id === 'newTask');
  if (modal === undefined) throw new Error('no form');
  return modal;
};
const textOf = (cells: readonly Cell[]): string => cells.map((cell) => cell.text).join('').trimEnd();
const rows = (m: Modal): readonly string[] => m.cells.map(textOf);
const legend = (m: Modal): string => (m.keys ?? []).map((k) => `${k.key} ${k.word}`).join(' · ');

const under = (m: Modal): readonly string[] => (m.capsule?.under ?? []).map((row) => row.map((cell) => cell.text).join('').trimEnd());
/** What is said under the glass, its wrapped lines joined again. */
const said = (m: Modal): string => under(m).join(' ');

describe('what the capsule draws', () => {
  it('Briefy picked: the chip, your line and ↵ in one bar; under it how the work comes back', () => {
    const m = built(PICK, 'add a login page');
    expect(rows(m)).toHaveLength(1);
    expect(rows(m)[0]).toMatch(/^◆ Briefy ⌄ {2}add a login page +↵$/u);
    expect(under(m)).toEqual(['▸ you merge']);
    expect(rows(built(PICK))[0]).toContain('one line — what should be done');
  });

  // A long typed task is shown whole, never only the line's tail.
  it('wraps a long draft in cells like the composer, with its end and action in sight', () => {
    const long = 'move the rate limiter behind one shared middleware so both routes reach it, then add a test for the retry path and one for the abort signal';
    const r = rows(built(PICK, long));
    expect(r.length).toBeGreaterThan(1);
    expect(r.map((x) => x.replace(/^◆ Briefy ⌄/u, '').replace(/ *↵$/u, '')).join('').replace(/\s+/gu, '')).toBe(long.replace(/\s+/gu, ''));
    // Every row after the first goes on under the first row's words, with nothing under the chip.
    const from = (r[0] ?? '').indexOf('move');
    expect(r.slice(1).every((x) => x.slice(0, from).trim() === '' && x.length > from)).toBe(true);
    // Rows break after a space, so a word that does not fit moves down whole.
    expect(r.at(-2)).toMatch(/and one for the$/u);
    expect(r.at(-1)).toMatch(/^ +abort signal +↵$/u);
    const page = rows(built(PICK, `${'word '.repeat(200)}the end`));
    expect(page).toHaveLength(4);
    expect(page[0]).toContain('word');
    expect(page.at(-1)).toMatch(/the end +↵$/u);
    // One word with no space to break at is cut at the bar's edge, never run past it.
    const word = rows(built(PICK, 'de'.repeat(120)));
    expect(word).toHaveLength(4);
    expect(word[0]).toContain('dede');
    expect(Math.max(...word.map(widthOf))).toBeLessThanOrEqual(60);
    // Chinese breaks between its characters, measured in the two cells each draws: full rows, every character kept.
    const zh = '修复登录页面的重定向循环问题，当会话过期时用户被反复送回登录页面，需要检查中间件和路由守卫的逻辑。';
    const han = rows(built(PICK, zh));
    expect(han.map((x) => x.replace(/^◆ Briefy ⌄/u, '').replace(/ *↵$/u, '').trim()).join('')).toBe(zh);
    expect(han.slice(0, -1).map(widthOf)).toEqual(han.slice(0, -1).map(() => widthOf(han[0] ?? '')));
    expect(Math.max(...han.map(widthOf))).toBeLessThanOrEqual(60);
  });

  it('a CLI picked: its model and effort to change, where it works and that you merge it', () => {
    const m = built({ ...PICK, on: 'codex', row: 'model' });
    expect(rows(m)[0]).toMatch(/^⬢ Codex ⌄ {2,}first message \(optional\) +↵$/u);
    expect(said(m)).toBe('‹ default › · ‹ default › · own copy of main · you merge after /done');
    expect(said(built({ ...PICK, on: 'codex', model: 1, effort: 3, row: 'effort', inRows: true }))).toBe('‹ gpt-6-astra › · ‹ high › · own copy of main · you merge after /done');
  });

  it('wraps the complete agent status and keeps model and effort clicks on their drawn rows', () => {
    const f = frameInput();
    const model = 'model-with-a-name-that-fills-the-status-row';
    const pick: NewPick = { ...PICK, on: 'codex', model: 1, effort: 1, offers: [{ id: 'codex', models: [{ model, efforts: ['high'] }] }] };
    for (const width of [36, 60]) {
      const m = newTaskModal({ ...f, ui: { ...f.ui, newTask: '', newPick: pick } }, width);
      if (m?.capsule === undefined) throw new Error('no capsule');
      const status = under(m);
      expect(status.length).toBeGreaterThan(1);
      expect(Math.max(...status.map(widthOf))).toBeLessThanOrEqual(width);
      expect(said(m).replace(/\s+/gu, '')).toBe(`‹${model}›·‹high›·owncopyofmain·youmergeafter/done`);
      const zones = m.capsule.zones.slice(m.cells.length);
      expect(zones.flat().every((zone) => zone.from >= 0 && zone.to <= width && zone.to > zone.from)).toBe(true);
      const effortRow = status.findIndex((line) => line.includes('high'));
      const effortAt = (status[effortRow] ?? '').indexOf('high');
      expect(zones[effortRow]?.some((zone) => zone.act === 'step:effort:1' && zone.from <= effortAt && zone.to >= effortAt + 4)).toBe(true);
      const canvas = canvasOf(width + 5, 24, 'none');
      const where = { held: { x: 0, y: 0, w: width + 5, h: 24 }, size: { cols: width + 5, rows: 24 } };
      const rect = drawCapsule(canvas, m, m.capsule, where);
      const shown = canvas.rowsOut().map((row) => textOf(row.cells));
      expect(shown.join(' ')).toContain('/done');
      expect(capsuleHit(m, m.capsule, where, { x: rect.x + 2 + effortAt, y: shown.findIndex((line) => line.includes('high')) })).toEqual({ kind: 'row', index: m.cells.length + effortRow, column: effortAt });
    }
  });

  it('lists each worker once, with its shortcut beside its name and its status aligned', () => {
    const m = built({ ...PICK, offers: [...OFFERS, { id: 'cursor', models: [], name: 'Cursor', mark: '◇', login: 'key' }], panel: { filter: '', at: 0 } });
    expect(rows(m)).toEqual([
      'Choose a worker',
      '⌕  search workers',
      '─'.repeat(60),
      '❯ 1 ◆ Briefy  plans, codes, checks it for you',
      '  2 ◇ Gemini  ready',
      '  3 ⬢ Codex   ready',
      '    ◇ Cursor  needs a key',
      '',
      '↵ choose · ↑↓ move · 1–3 shortcuts · esc back',
    ]);
    expect(under(m)).toEqual([]);
  });

  // The list shows as many as there is room for before it hides the others.
  it('lists eight workers before the ones that cannot run yet fold into one line, which opens on ↵', () => {
    const keyed = ['aider', 'crush', 'droid', 'kilo', 'kimi', 'qwen', 'cursor'].map((id) => ({ id, models: [], name: id, mark: '◇', login: 'key' as const }));
    const r = rows(built({ ...PICK, offers: [...OFFERS, ...keyed], panel: { filter: '', at: 0 } }));
    expect(r.slice(3, 11).map((x) => x.trim().replace(/^(?:❯ )?\d /u, '').split(' ').slice(0, 2).join(' '))).toEqual(['◆ Briefy', '◇ Gemini', '⬢ Codex', '◇ aider', '◇ crush', '◇ droid', '◇ kilo', '⋯ 3']);
    expect(r[10]).toMatch(/^ {2}⋯ 3 more need a key +›$/u);
    expect(rows(built({ ...PICK, offers: [...OFFERS, ...keyed], panel: { filter: '', at: 0, more: true } }))).toContain('    ◇ cursor  needs a key');
  });

  it('no git: the CLIs say why, greyed', () => {
    const m = built({ ...GREYED, panel: { filter: '', at: 0 } });
    expect(rows(m).slice(3, 6)).toEqual(['❯ 1 ◆ Briefy  plans, codes, checks it for you', `    ◇ Gemini  ${NEEDS}`, `    ⬢ Codex   ${NEEDS}`]);
    expect((m.cells[5] ?? []).filter((cell) => cell.text.trim() !== '').map((cell) => cell.ink)).toEqual(['t4', 't4', 't4']);
  });

  it('no CLI installed at all: Briefy alone, and before the daemon lists them, says it is reading them', () => {
    const reading = rows(built({ ...PICK, offers: [], panel: { filter: '', at: 0 } }));
    expect(reading.slice(3)).toEqual(['❯ 1 ◆ Briefy  plans, codes, checks it for you', 'reading the agent CLIs on this machine…', '', '↵ choose · ↑↓ move · 1 shortcut · esc back']);
    expect(rows(built({ ...PICK, offers: [], read: true, panel: { filter: '', at: 0 } }))[4]).toContain('no agent can start here yet');
  });

  it('uses the accent for available icons and dims unavailable ones', () => {
    const open = built({ ...PICK, panel: { filter: '', at: 0 } });
    const inkOfMark = (m: Modal, row: number, mark: string): string => String((m.cells[row] ?? []).find((cell) => cell.text === `${mark} `)?.ink);
    expect([inkOfMark(open, 3, '◆'), inkOfMark(open, 4, '◇'), inkOfMark(open, 5, '⬢')]).toEqual(['accent', 'accent', 'accent']);
    expect(inkOfMark(built({ ...GREYED, panel: { filter: '', at: 0, more: true } }), 5, '⬢')).toBe('t4');
  });

  it('keeps a long setup reason and its keyboard hints readable in a narrow panel', () => {
    const reason = 'needs git installed before this agent can create its own working copy';
    const f = frameInput();
    const pick = { ...PICK, offers: [{ ...OFFERS[0], id: 'gemini', models: [], unavailable: reason }], panel: { filter: '', at: 0 } };
    const m = newTaskModal({ ...f, ui: { ...f.ui, newTask: '', newPick: pick } }, 36);
    if (m === null) throw new Error('no panel');
    expect(Math.max(...rows(m).map(widthOf))).toBeLessThanOrEqual(36);
    expect(rows(m).join(' ').replace(/\s+/gu, ' ')).toContain(reason);
    expect(rows(m).join(' ')).toContain('esc back');
    expect(rows(m).filter((line) => line.includes('Gemini'))).toHaveLength(1);
  });

  it('keeps the selected worker and keys visible in a short panel, with matching click targets', () => {
    const offers = Array.from({ length: 8 }, (_, i) => ({ id: `agent-${String(i)}`, name: `Agent ${String(i)}`, mark: '◇', models: [] }));
    for (const at of [0, 8]) {
      const m = built({ ...PICK, offers, panel: { filter: '', at } });
      if (m.capsule === undefined) throw new Error('no capsule');
      const canvas = canvasOf(70, 12, 'none');
      const where = { held: { x: 0, y: 0, w: 70, h: 12 }, size: { cols: 70, rows: 12 } };
      const rect = drawCapsule(canvas, m, m.capsule, where);
      const shown = canvas.rowsOut().map((r) => textOf(r.cells));
      expect(shown.join('\n')).toContain('search workers');
      expect(shown.join('\n')).toContain('esc back');
      const selected = shown.findIndex((line) => line.includes('❯'));
      expect(selected).toBeGreaterThan(0);
      expect(shown[selected]).toContain(at === 0 ? 'Briefy' : 'Agent 7');
      const hit = capsuleHit(m, m.capsule, where, { x: rect.x + 3, y: selected });
      if (hit.kind !== 'row') throw new Error('worker was not clickable');
      expect(m.capsule.zones[hit.index]).toContainEqual({ from: 0, to: 60, act: `entry:${String(at)}` });
      const keyRow = shown.findIndex((line) => line.includes('esc back'));
      const keyHit = capsuleHit(m, m.capsule, where, { x: rect.x + 3, y: keyRow });
      if (keyHit.kind !== 'row') throw new Error('keys were not clickable');
      expect(m.capsule.zones[keyHit.index]?.some((zone) => zone.act === 'esc')).toBe(true);
    }
  });

  it('refused: why, under the bar in the warn ink, and your words kept', () => {
    const m = built({ ...PICK, on: 'codex', refused: 'no codex on your PATH to drive' }, 'fix the login');
    expect(rows(m)[0]).toContain('fix the login');
    expect(under(m)).toContain('no codex on your PATH to drive');
    expect(m.capsule?.under.find((row) => row.some((cell) => cell.text === 'no codex on your PATH to drive'))?.[0]?.ink).toBe('warn');
  });

  it('opening: says so under the bar', () => {
    expect(under(built({ ...PICK, on: 'codex', opening: true })).at(-1)).toBe('opening Codex…');
  });
});

describe('the form as a switch (task row 50)', () => {
  const switching: NewPick = { ...PICK, on: 'codex', model: 1, effort: 3, row: 'model', switching: { taskId: '7', from: 'codex', room: false } };
  const enter = { ...NO_KEYS, return: true };

  it('keeps its CLI row and has no Tab: it moves the task it was opened on', () => {
    expect(rowsOf(switching)).toEqual(['cli', 'model', 'effort']);
    expect(routeKey(form(switching, '', { key: { ...NO_KEYS, tab: true } }))).toEqual([]);
  });

  it('Enter asks the switch: the CLI, the model and effort chosen — none leaves each as it is — and the line', () => {
    expect(routeKey(form(switching, 'keep the tests', { key: enter }))).toEqual([{ type: 'switch-task', ask: { taskId: '7', adapter: 'codex', model: 'gpt-6-astra', effort: 'high', note: 'keep the tests' } }]);
    expect(routeKey(form({ ...switching, model: 0, effort: 0 }, '', { key: enter }))).toEqual([{ type: 'switch-task', ask: { taskId: '7', adapter: 'codex' } }]);
  });

  // Task row 113: each CLI by its name, and an agent goes on in its own tab — another CLI on the hand-over, its own on
  // its session — where it was "handed to gemini, opened for you" in a new agent.
  it('says on its title and its last line where Enter takes the task, each CLI by its name', () => {
    const drawn = (pick: NewPick): string => JSON.stringify(built(pick));
    const agent: NewPick = { ...switching, switching: { taskId: '7', from: 'codex', room: true } };
    expect(drawn(switching)).toContain('switch #7 · on Codex');
    expect(drawn(switching)).toContain('live on its session from its next call');
    expect(drawn({ ...switching, on: 'gemini' })).toContain('to Gemini at its next checkpoint, with the handoff');
    expect(drawn({ ...agent, on: 'gemini' })).toContain('#7 goes on in Gemini, in this same tab — your asks, their answers and its work go with it');
    expect(drawn(agent)).toContain('#7 stays on Codex, in its own session, on the model chosen — nothing lost');
    // An agent's switch on its way draws its steps (task row 122): the CLI checked before the daemon's first step; a
    // worker's still says where it goes.
    // Read as words: the step under way is swept by the light a letter a cell (`paint/moving.ts`).
    const steps = JSON.stringify(built({ ...agent, on: 'gemini', opening: true }), (_, v: unknown) => (Array.isArray(v) && v.every((cell) => typeof cell === 'object' && cell !== null && 'text' in cell) ? v.map((cell: { readonly text: string }) => cell.text).join('') : v));
    expect([steps.includes('hecking Gemini'), steps.includes('hide · it goes on'), steps.includes('━')]).toEqual([true, true, true]);
    expect(drawn({ ...switching, on: 'gemini', opening: true })).toContain('switching #7 to Gemini…');
  });

  // A switch onto a CLI with no login to run on would end in a 403, so its sign-in or key comes first.
  it('asks a CLI’s OK, sign-in or key before an agent goes on in it, as `+` does', () => {
    const plan: NewPick['offers'] = [{ id: 'codex', models: [], name: 'Codex', mark: '⬢', login: 'signs-in', signIn: { command: 'briefy', args: ['login', 'chatgpt'], plan: 'your ChatGPT plan' } }, { id: 'gemini', models: [], name: 'Gemini', mark: '◇', login: 'key', asks: 'a Gemini API key for its rooms' }];
    const agent: NewPick = { on: 'codex', offers: plan, model: 0, effort: 0, row: 'cli', switching: { taskId: '7', from: 'other-cli', room: true } };
    const m = built(agent);
    expect(rows(m)).toEqual(expect.arrayContaining([' Codex runs here on your ChatGPT plan, not on its own login', ' allow it once, in your browser; every agent uses it after']));
    expect(legend(m)).toContain('↵ allow, switch');
    expect(rows(built({ ...agent, opening: true })).join(' ')).toContain('asking your OK for Codex…');
    const keyed: NewPick = { ...agent, on: 'gemini' };
    expect([built({ ...keyed, key: 'AIza' }).input, built(keyed).placeholder]).toEqual(['••••', 'a Gemini API key for its rooms']);
    expect(routeKey(form(keyed, '', { input: 'A' }))).toEqual([{ type: 'patch', patch: { newPick: { ...keyed, key: 'A' } } }]);
    expect(routeKey(form({ ...keyed, key: 'AIzaKEY' }, '', { key: enter }))).toEqual([{ type: 'switch-task', ask: { taskId: '7', adapter: 'gemini', key: 'AIzaKEY' } }]);
    expect(routeKey(form(keyed, '', { key: enter }))).toEqual([{ type: 'say', text: "paste Gemini's key first — it runs on one here" }]);
  });
});

// One line about a task in `+`'s box — your name for it, or words to tell it — and `^A ,` and the row menu leave no
// half-written command in the composer.
describe('the rename box and the tell box', () => {
  const RENAME: NewPick = { on: 'task', offers: [], model: 0, effort: 0, line: { kind: 'rename', taskId: '7' } };
  const enter = { ...NO_KEYS, return: true };

  it('takes a name typed into its line, and Enter sends it — Tab and the arrows walk nothing', () => {
    expect(pressed(form(RENAME, 'timer'), 's').ui.newTask).toBe('timers');
    expect(routeKey(form(RENAME, 'timer-fix', { key: enter }))).toEqual([{ type: 'line-box', box: { kind: 'rename', taskId: '7' }, text: 'timer-fix' }]);
    expect(routeKey(form(RENAME, 'x', { key: { ...NO_KEYS, tab: true } }))).toEqual([]);
  });

  it('says the rule under the line, why a name would be refused as you type it, and what an empty one gives', () => {
    expect(rows(built(RENAME, 'timer-fix')).join('\n')).toContain('one word, up to 24 characters — its tab, its row and every command go by it');
    expect([built(RENAME, 'timer-fix').title, built(RENAME, 'timer-fix').risk]).toEqual(['rename #7', undefined]);
    expect(built(RENAME, '42').risk).toBe("42 reads as a task's or a goal's number — a name needs a word");
    expect(rows(built(RENAME, '')).join('\n')).toContain('empty gives #7 back its number');
    expect(legend(built(RENAME, 'x'))).toContain('↵ rename');
  });

  it('asks the words to tell it in the same box, and keeps a refusal the daemon said', () => {
    const tell: NewPick = { ...RENAME, line: { kind: 'tell', taskId: '7' } };
    const m = built(tell, '');
    expect([m.title, m.placeholder]).toEqual(['tell #7', 'what to tell it']);
    expect(legend(m)).toContain('↵ send');
    expect(built({ ...tell, refused: '#7 is working — one driver at a time' }, 'go on').risk).toBe('#7 is working — one driver at a time');
  });

  // Task row 123: the branch a task lands on, typed in the same box — opened from its row's menu or the merge box.
  it('asks the branch it lands on in the same box, says where it lands now, and keeps a refusal the daemon said', () => {
    const into: NewPick = { ...RENAME, line: { kind: 'into', taskId: '7' } };
    const m = built(into, 'dev');
    expect([m.title, built(into, '').placeholder]).toEqual(['land #7', 'the branch it lands on']);
    expect(legend(m)).toContain('↵ land it there');
    expect(rows(m).join('\n')).toContain('/merge lands it there, whatever your checkout is on');
    expect(routeKey(form(into, 'dev', { key: enter }))).toEqual([{ type: 'line-box', box: { kind: 'into', taskId: '7' }, text: 'dev' }]);
    expect(built({ ...into, refused: 'this repo has no branch staging' }, 'staging').risk).toBe('this repo has no branch staging');
  });
});

// Sign in on the fly: a CLI that is not signed in never strands you in a room. Each row says where its CLI stands,
// ready ones first; one that is not signed in signs in as it opens, and one that runs on a key takes the key in the
// form's own hidden field.
describe('a CLI’s sign-in, on its row', () => {
  const SIGNING: NewPick['offers'] = [
    { id: 'codex', models: [], name: 'Codex', mark: '⬢', login: 'signs-in', signIn: { command: 'codex', args: ['login'] } },
    { id: 'gemini', models: [], name: 'Gemini', mark: '◇', login: 'key', asks: 'a Gemini API key for its rooms' },
    { id: 'kimi', models: [], name: 'kimi', mark: '◇' },
  ];
  const ON: NewPick = { on: 'task', offers: SIGNING, model: 0, effort: 0 };

  it('lists the ready ones first, then those that sign in first, then those that need a key', () => {
    expect(whoOf(ON).map((w) => `${w.name} ${w.way}`)).toEqual(['Briefy ready', 'kimi ready', 'Codex signs-in', 'Gemini key']);
  });

  it('says on each row whether it is ready, signs in first, or needs a key', () => {
    expect(rows(built({ ...ON, panel: { filter: '', at: 0, more: true } })).slice(4, 7)).toEqual(['  2 ◇ kimi    ready', '    ⬢ Codex   signs in first', '    ◇ Gemini  needs a key']);
  });

  it('picked while not signed in: one line of why, and Enter signs in, then opens', () => {
    const m = built({ ...ON, on: 'codex' });
    expect(said(m)).toContain("Codex isn't signed in on this machine — signing in once, every agent uses it after");
    expect(under(m)[0]).toBe('signs in first');
    expect(routeKey(form({ ...ON, on: 'codex' }, 'fix it', { key: { ...NO_KEYS, return: true } }))).toEqual([{ type: 'open-room', cli: 'codex', prompt: 'fix it' }]);
    expect(under(built({ ...ON, on: 'codex', opening: true })).at(-1)).toBe('signing in to Codex…');
  });

  // Task row 111: Codex's sign-in is Briefy's OK on your plan — "isn't signed in" was false to someone signed in to Codex.
  it('picked where its sign-in is Briefy’s OK on a plan: the row asks your OK, the why names the plan, never a lost login', () => {
    const plan: NewPick = { ...ON, offers: [{ id: 'codex', models: [], name: 'Codex', mark: '⬢', login: 'signs-in', signIn: { command: 'briefy', args: ['login', 'chatgpt'], plan: 'your ChatGPT plan' } }, ...SIGNING.slice(1)] };
    expect(rows(built({ ...plan, panel: { filter: '', at: 0, more: true } }))[5]).toBe('    ⬢ Codex   needs your OK');
    const m = built({ ...plan, on: 'codex' });
    expect([said(m).includes('Codex runs here on your ChatGPT plan, not on its own login'), said(m).includes('allow it once, in your browser; every agent uses it after')]).toEqual([true, true]);
    expect(said(m)).not.toContain("isn't signed in");
    expect(under(built({ ...plan, on: 'codex', opening: true })).at(-1)).toBe('asking your OK for Codex…');
  });

  it('picked where it runs on a key: the line is a hidden field — what you type is the key, drawn as dots', () => {
    const pick: NewPick = { ...ON, on: 'gemini' };
    expect(routeKey(form(pick, 'fix the login', { input: 'A' }))).toEqual([{ type: 'patch', patch: { newPick: { ...pick, key: 'A' } } }]);
    expect(routeKey(form({ ...pick, key: 'AIz' }, 'fix the login', { input: 'a b' }))).toEqual([{ type: 'patch', patch: { newPick: { ...pick, key: 'AIzab' } } }]);
    const m = built({ ...pick, key: 'AIza' }, 'fix the login');
    expect(rows(m)[0]).toMatch(/^◇ Gemini ⌄ {2}•••• +↵$/u);
    expect(rows(built(pick, 'fix the login'))[0]).toContain('a Gemini API key for its rooms');
    expect(said(m)).toContain('Gemini runs on a key here — paste it above once, every agent uses it after');
  });

  // Task row 107: a link written into the field's prompt was cut at the line's end; the page is a link under the form.
  it('links the page that makes the key, under the form: its host and path shown, the whole address behind them', () => {
    const MAKE = 'https://github.com/settings/personal-access-tokens/new?name=Briefy&user_copilot_requests=read';
    const m = built({ ...ON, offers: [...SIGNING, { id: 'copilot', models: [], name: 'Copilot', mark: '◇', login: 'key', asks: 'a token', make: MAKE }], on: 'copilot' });
    const linked = (m.capsule?.under ?? []).flat().find((cell) => cell.link !== undefined);
    expect([linked?.text, linked?.link]).toEqual(['github.com/settings/personal-access-tokens/new ↗', MAKE]);
    expect((built({ ...ON, on: 'gemini' }).capsule?.under ?? []).flat().some((cell) => cell.link !== undefined)).toBe(false);
  });

  // A small window cuts the form from its end: the key's field and its page stay.
  it('says what to know before the key is made, last, only where its CLI has it', () => {
    const NOTE = 'Make one for Briefy alone.', MAKE = 'https://example.com/keys';
    const noted: NewPick = { ...ON, offers: [...SIGNING, { id: 'cursor', models: [], name: 'Cursor', mark: '◇', login: 'key', asks: 'a key', make: MAKE, note: NOTE }], on: 'cursor' };
    expect(under(built(noted)).slice(-2)).toEqual(['make one: example.com/keys ↗', NOTE]);
    expect(said(built({ ...noted, on: 'gemini' }))).not.toContain(NOTE);
  });

  it('Enter sends the key with the opening, your words with it; with no key yet, says to paste it', () => {
    const pick: NewPick = { ...ON, on: 'gemini' };
    expect(routeKey(form({ ...pick, key: 'AIzaKEY' }, 'fix the login', { key: { ...NO_KEYS, return: true } }))).toEqual([{ type: 'open-room', cli: 'gemini', prompt: 'fix the login', key: 'AIzaKEY' }]);
    expect(routeKey(form(pick, 'fix the login', { key: { ...NO_KEYS, return: true } }))).toEqual([{ type: 'say', text: "paste Gemini's key first — it runs on one here" }]);
  });
});

// `▸ agents` on the tab strip (2026-10-05): `+`'s box on your own agents — the ones open here to go back into, then
// the CLIs to start one on. Briefy is not an answer on it.
describe('the agents form', () => {
  const OPEN: NewPick['open'] = [
    { taskId: '12', cli: 'codex', word: 'running', brief: 'fix the login' },
    { taskId: '9', cli: 'gemini', word: 'closed', brief: '' },
  ];
  const AGENTS: NewPick = { on: '#12', offers: OFFERS, model: 0, effort: 0, agents: true, open: OPEN };
  const enter = { ...NO_KEYS, return: true };

  it('answers with the agents open here, then the CLIs — never Briefy', () => {
    expect(whoOf(AGENTS).map((w) => `${w.mark} ${w.name}`)).toEqual(['⬢ #12 Codex', '◇ #9 Gemini', '◇ Gemini', '⬢ Codex']);
    expect(whoOf({ ...AGENTS, open: [] }).map((w) => w.id)).toEqual(['gemini', 'codex']);
    // Task row 66: an agent you named says the name, then its CLI.
    expect(whoOf({ ...AGENTS, open: [{ taskId: '12', cli: 'codex', word: 'running', brief: 'fix the login', name: 'login' }] })[0]?.name).toBe('#12 login · Codex');
  });

  it('starts on the newest agent open here, else the first CLI that can open — and nothing before the CLIs are listed', () => {
    expect(firstWho({ ...AGENTS, on: 'task' }).on).toBe('#12');
    expect(firstWho({ ...AGENTS, on: 'task', open: [] }).on).toBe('gemini');
    expect(firstWho({ ...AGENTS, on: 'task', open: [], offers: [] }).on).toBe('task');
  });

  it('keeps to agents as Tab walks it, round', () => {
    expect(nextWho(AGENTS)?.id).toBe('#9');
    expect(pickWho(AGENTS, 'codex')).toEqual({ on: 'codex', offers: OFFERS, model: 0, effort: 0, agents: true, open: OPEN, row: 'model' });
    expect(nextWho({ ...AGENTS, on: 'codex' })?.id).toBe('#12');
  });

  it('Enter on an open agent goes back into it; on a CLI it opens one; with nothing picked it waits', () => {
    expect(routeKey(form(AGENTS, '', { key: enter }))).toEqual([{ type: 'go-room', taskId: '12' }]);
    expect(routeKey(form({ ...AGENTS, on: 'gemini' }, 'hi', { key: enter }))).toEqual([{ type: 'open-room', cli: 'gemini', prompt: 'hi' }]);
    expect(routeKey(form({ ...AGENTS, on: 'task', offers: [] }, '', { key: enter }))).toEqual([]);
  });

  it('draws the open ones, then the CLIs to start one on, each under its own heading, and says where Enter goes', () => {
    const m = built(AGENTS);
    expect(m.title).toBe('agents · p-map');
    expect(rows(m)).toEqual([
      '',
      ' Open agents',
      ' ❯ 1. ⬢ #12 Codex  running · fix the login',
      '   2. ◇ #9 Gemini  closed',
      '',
      ' Start an agent',
      '   3. ◇ Gemini     ready',
      '   4. ⬢ Codex      ready',
      '',
      ' ctrl+q → back to Briefy, the agent keeps running',
    ]);
    expect(legend(m)).toBe('↵ go to #12 Codex · ↑↓ choose · esc close');
    expect(m.placeholder).toBe('↵ goes back in');
    expect(m.input).toBeUndefined();
    // A row's pick is its place among the answers, past the headings and the blanks.
    expect(m.picks).toEqual([null, null, 0, 1, null, null, 2, 3, null, null]);
  });

  // The two changes of 2026-10-05 together: `▸ agents`' groups, and the picked CLI's model and effort right under it.
  it('puts a CLI’s model and effort right under it, inside its own group, so ↓ walks the list as it is drawn', () => {
    const m = built({ ...AGENTS, on: 'codex', row: 'model' });
    const shown = rows(m);
    const codex = shown.findIndex((r) => r.includes('4. ⬢ Codex'));
    expect(shown.slice(codex, codex + 3).map((r) => r.trim().split(/\s+/u)[0])).toEqual(['❯', 'model', 'effort']);
    // Their picks follow the answers': four answers, then the model row and the effort row.
    expect(m.picks?.slice(codex, codex + 3)).toEqual([3, 4, 5]);
  });

  it('keeps a wrapped agent name together above its model and effort controls', () => {
    const name = 'Codex development workspace assistant';
    const offers = OFFERS.map((offer) => offer.id === 'codex' ? { ...offer, name } : offer);
    const f = frameInput();
    const pick: NewPick = { ...AGENTS, offers, on: 'codex', row: 'model' };
    const m = newTaskModal({ ...f, ui: { ...f.ui, newTask: '', newPick: pick } }, 36);
    if (m === null) throw new Error('no agents form');
    const selected = rows(m).filter((_, index) => m.picks?.[index] === 3);
    expect(selected.length).toBeGreaterThan(1);
    expect(selected.join(' ').replace(/\s+/gu, ' ')).toContain(name);
    const last = m.picks?.lastIndexOf(3) ?? -1;
    expect(m.picks?.slice(last + 1, last + 3)).toEqual([4, 5]);
    expect(rows(m).slice(last + 1, last + 3).map((line) => line.trim().split(/\s+/u)[0])).toEqual(['model', 'effort']);
    const canvas = canvasOf(48, 24, 'none');
    drawModal(canvas, m, { held: { x: 0, y: 1, w: 48, h: 20 }, size: { cols: 48, rows: 24 } });
    const shown = canvas.rowsOut().map((r) => textOf(r.cells)).join('\n');
    expect(shown).toContain('Codex development workspace');
    expect(shown).toContain('assistant');
    expect(shown).toContain('esc close');
  });

  it('with none open, the CLIs alone — and before the daemon lists them, says it is reading them', () => {
    expect(rows(built({ ...AGENTS, on: 'gemini', open: [] })).slice(0, 4)).toEqual(['', ' Start an agent', ' ❯ 1. ◇ Gemini  ready', '   2. ⬢ Codex   ready']);
    const reading = built({ ...AGENTS, on: 'task', open: [], offers: [] });
    expect(rows(reading)).toEqual(['', ' Start an agent', ' reading the agent CLIs on this machine…', '']);
    expect(legend(reading)).toBe('esc close');
  });

  it('wraps an open agent description without losing its row selection on resize', () => {
    const brief = 'check the upload route and keep every retry behind the shared rate limiter';
    const f = frameInput();
    for (const width of [36, 72]) {
      const pick = { ...AGENTS, open: [{ taskId: '12', cli: 'codex', word: 'running', brief }] };
      const m = newTaskModal({ ...f, ui: { ...f.ui, newTask: '', newPick: pick } }, width);
      if (m === null) throw new Error('no agents form');
      expect(Math.max(...rows(m).map(widthOf))).toBeLessThanOrEqual(width);
      const selected = rows(m).filter((_, index) => m.picks?.[index] === 0).join(' ').replace(/\s+/gu, ' ');
      expect(selected).toContain(brief);
      expect(m.input).toBeUndefined();
      expect(m.keys?.[0]).toEqual({ key: '↵', word: 'go to #12 Codex' });
    }
  });
});
