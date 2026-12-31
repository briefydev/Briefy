import { describe, expect, it } from 'vitest';
import { keyContext, NO_KEYS } from '../evals/kit.js';
import { frameInput, frontList } from '../evals/frame-fixture.js';
import { stand } from '../engine/loop-fixture.js';
import { compose, renderGrid } from '../engine/grid.js';
import { routeKey } from './keymap.js';
import { transcriptBlocks } from './conversation.js';
import { FULL_AUTO, stepRows, WELCOME, welcomeRows, welcomeShown } from './screens/welcome.js';
import { keysFor, keysScreen, NO_KEYS as NOTHING_BOUND, type KeysAt, type KeysOf } from './screens/keys.js';
import { planFrame } from './screens/frame.js';
import { BINDINGS } from './keys.js';
import { ROUTED_KEYS } from './keymap-screens.js';
import { initial, reduce } from './state.js';
import { asStamped } from '../core/events.js';
import type { Row } from './paint/model.js';

const text = (rows: readonly Row[]): readonly string[] => rows.map((r) => r.cells.map((c) => c.text).join('').trimEnd());
const card = { found: ['m via your plan sign-in', 'sandbox: seatbelt'] };
const look = { depth: 'truecolor' as const, theme: 'clay' as const };
/** The card's lines as the product reads them, with nothing open above it. */
const cardLines = welcomeShown(card, { ui: keyContext().ui, question: null, popup: null, fronts: null }).lines;

describe('the welcome card (task row 54)', () => {
  it('takes Enter on an empty composer as the dry run, and Esc as no thanks', () => {
    const ui = { ...keyContext().ui, welcome: card };
    expect(routeKey(keyContext({ ui, key: { ...NO_KEYS, return: true } }))).toEqual([{ type: 'tour', action: 'start' }]);
    expect(routeKey(keyContext({ ui, key: { ...NO_KEYS, escape: true } }))).toEqual([{ type: 'tour', action: 'skip' }]);
  });

  it('leaves a typed line to be sent: the card answers only an empty composer', () => {
    const ui = { ...keyContext().ui, welcome: card };
    const typed = keyContext({ ui, key: { ...NO_KEYS, return: true } });
    expect(routeKey({ ...typed, editor: { ...typed.editor, text: 'fix the parser', cursor: 14 } })).toEqual([{ type: 'submit' }]);
  });

  it('leaves the dry run on one Esc, even from the worker pane its `d` opened', () => {
    const ui = { ...keyContext().ui, tour: { back: '/code/app' } };
    expect(routeKey(keyContext({ ui, key: { ...NO_KEYS, escape: true } }))).toEqual([{ type: 'tour', action: 'leave' }]);
    expect(routeKey(keyContext({ ui, focus: 'worker', key: { ...NO_KEYS, escape: true } }))).toEqual([{ type: 'tour', action: 'leave' }]);
  });

  it('says what Briefy does and promises no review, which only the ready line says, in one row at 80 columns', () => {
    expect(text(welcomeRows(cardLines, 80))[0]).toBe('Hi — I am Briefy. I make small changes myself; your agents do the bigger work.');
  });

  it('draws the two choices as keys, with what is ready and the starting dial above them', () => {
    const rows = text(welcomeRows(cardLines, 200));
    expect(rows[1]).toBe('ready: m via your plan sign-in, sandbox: seatbelt');
    expect(rows[2]).toBe(FULL_AUTO);
    expect(rows[3]?.startsWith('⏎    watch a free one-minute dry run first')).toBe(true);
    expect(rows[4]).toBe('esc  skip it and type your own task');
  });

  // e163, 2026-12-11: the dial's line took three rows of an 80x24 pane (49 columns), and the greeting and `ready:` went
  // off the top of a new user's pane. One row for it, and no blank one: the card is the height that fit before.
  it('keeps the dial to one row of an 80x24 pane, with no blank row in the card', () => {
    const PANE = 49;
    expect(welcomeRows([{ text: FULL_AUTO }], PANE)).toHaveLength(1);
    expect(cardLines.filter((l) => l.text === '')).toEqual([]);
  });

  // Outside test, 2026-12-11: a CLI its own status called signed out was picked, the card said `ready:` over it, and the
  // first line failed twice. The card says it is signed out, and `ready:` keeps only what is.
  it('says a signed-out chat model is not ready, and keeps the rest under ready', () => {
    const list = frontList();
    const fronts = { ...list, fronts: list.fronts.map((f) => (f.selected ? { ...f, login: { signedIn: false, billing: null, plan: null } } : f)) };
    const rows = text(welcomeRows(welcomeShown(card, { ui: keyContext().ui, question: null, popup: null, fronts }).lines, 200));
    expect(rows.slice(1, 3)).toEqual(['small is signed out — pick it, then l on its card signs you in', 'ready: sandbox: seatbelt']);
  });

  // Who reads the work stands after the model on `ready:`. The room keeps its newest rows, so where it is too low for
  // all it holds the card's top would go first: there the card is drawn without it. Where the room has the rows, it stays.
  it('names who reviews after the model, and leaves it out only where the room is too low for the whole card', () => {
    const WIDTH = 49, ui = keyContext().ui;
    const found = ['Model M via your plan sign-in (/model changes it)', 'sandbox: seatbelt', 'no checks declared yet — /checks ci has your agent declare them'];
    for (const review of ['agents’ work reviewed by Model R', 'agents’ work reviewed by Model R, as you chose', 'the same model writes and reviews agents’ work', 'agents’ work reviewed (/role reviewer names the model)', 'review off (/review on)']) {
      const lines = welcomeShown({ found, review }, { ui, question: null, popup: null, fronts: null }).lines;
      const whole = text(welcomeRows(lines, WIDTH)), short = text(welcomeRows(lines, WIDTH, { short: true }));
      expect([review, whole.join(' ').includes(review), short.join(' ').includes(review)]).toEqual([review, true, false]);
      const drawn = (room: number): string => text(transcriptBlocks(initial('front'), WIDTH, lines, { look, room })[0] ?? []).join(' ');
      // The live edge keeps two rows of air under the card.
      expect([review, drawn(whole.length + 2).includes(review), drawn(whole.length + 1).includes(review)]).toEqual([review, true, false]);
      expect(text(transcriptBlocks(initial('front'), WIDTH, lines, { look })[0] ?? []).join(' ')).toContain(review);
    }
    const list = frontList();
    const fronts = { ...list, fronts: list.fronts.map((f) => (f.selected ? { ...f, login: { signedIn: false, billing: null, plan: null } } : f)) };
    const out = welcomeShown({ found, review: 'agents’ work reviewed by Model R' }, { ui, question: null, popup: null, fronts }).lines;
    expect(text(welcomeRows(out, 200))[2]).toBe(`ready: agents’ work reviewed by Model R, ${found.slice(1).join(', ')}`);
    expect(text(welcomeRows(welcomeShown({ found, review: '' }, { ui, question: null, popup: null, fronts: null }).lines, 200))[1]).toBe(`ready: ${found.join(', ')}`);
  });

  // The plan of 2026-12-12: the card promised that every line goes to a worker in its own copy, checked and reviewed, while
  // the chat makes small changes itself, in the person's folder. It says what Briefy does.
  it('promises what Briefy does: small things here, undone with ^Z; bigger work on its own branch, checked, reviewed, merged', () => {
    expect(text(welcomeRows(WELCOME, 80)).join(' ')).toBe('Tell me what you want done — one line is enough. Small changes I make right in your folder; ^Z undoes them. Bigger work gets its own branch, checks and a review before it merges. / commands   ? keys   ^A ? chords   ⇧⇥ mode');
  });

  it('says that finished work merges by itself where full-auto is in force, and only there', () => {
    const on = (profile: 'full-auto' | 'auto-edits', state: 'off' | 'shadow' | 'live'): string => {
      const ui = { ...keyContext().ui, profile, shadow: { state, line: '', mayConfirm: false } };
      return text(welcomeRows(welcomeShown(null, { ui, question: null, popup: null, fronts: null }).lines, 49)).join(' ');
    };
    expect(on('full-auto', 'live')).toContain('finished work merges by itself');
    expect(on('full-auto', 'shadow')).not.toContain('merges by itself');
    expect(on('auto-edits', 'off')).not.toContain('merges by itself');
    expect(FULL_AUTO).toContain('merges by itself');
  });

  it('stays above a note: the model a first run kept is said under it, never instead of it', () => {
    const blocks = transcriptBlocks({ ...initial('front'), lines: [{ kind: 'note', text: 'on m via your plan sign-in', seq: 1 }] }, 80, WELCOME, { look });
    expect(text(blocks[0] ?? [])[0]).toBe(WELCOME[0]?.text);
    expect(text(blocks.at(-1) ?? []).join(' ')).toContain('on m via your plan sign-in');
  });

  // First-time walk, 2026-11-28: the boot's own news line (an event turn the front answers without a model) landed
  // before anyone typed, and the card with its dry run was never drawn. A line you type still ends it.
  it('stays above the daemon’s news at boot, and gives way to the first line you type', () => {
    const news = 'in this project Briefy’s own steps run in your agents';
    const boot = [
      { type: 'turn.started', turnId: 't1', kind: 'event', input: `event: ${news}` },
      { type: 'turn.delta', turnId: 't1', text: news },
      { type: 'turn.done', turnId: 't1', usage: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 }, ttftMs: 0, totalMs: 0 },
    ].map((e, i) => asStamped(e, { seq: i + 1, at: 1 }));
    const booted = boot.reduce(reduce, initial('front'));
    expect(booted.lines.some((l) => l.kind === 'reply')).toBe(true);
    const blocks = transcriptBlocks(booted, 100, cardLines, { look });
    expect(text(blocks[0] ?? [])).toEqual(text(welcomeRows(cardLines, 100)));
    expect(text(blocks.flat()).join(' ')).toContain(news);
    const asked = reduce(booted, asStamped({ type: 'turn.started', turnId: 't2', kind: 'chat', input: 'fix the parser' }, { seq: 9, at: 2 }));
    expect(text(transcriptBlocks(asked, 100, cardLines, { look }).flat()).join(' ')).not.toContain('dry run');
  });

  // Walk 2, 2026-11-28: on the very first open the CLI picker said `↵ choose` over the card's `⏎ watch a one-minute dry
  // run`, and Enter chose a CLI. The keys reach the dialog on top first, so the card names its own once that is answered.
  it('names its keys only while nothing above it takes them: not under the first-run picker, and once it is answered', () => {
    const { s } = stand({ size: { cols: 156, rows: 49 }, props: { welcome: card, fronts: frontList({ worker: 'v:small', by: 'x', chosen: false }) } });
    const talk = (): string => s.frame().talk.map((r) => r.cells.map((c) => c.text).join('')).join('\n');
    const wrapped = (): string => JSON.stringify(s.derived().wrapped);
    expect(s.state().ui.picking).toBe(true);
    expect(talk()).toContain('ready: m via your plan sign-in');
    expect([talk(), wrapped()].filter((t) => t.includes('dry run') || t.includes('skip it'))).toEqual([]);
    s.patch({ picking: false });
    expect(talk()).toContain('⏎    watch a free one-minute dry run first');
    expect(wrapped()).toContain('skip it and type your own task');
  });

  it('numbers a caption and draws the opening one with a mark instead', () => {
    expect(text(stepRows({ n: 3, of: 7, text: 'the sandbox refused', fail: false }, 80))).toEqual(['3/7  the sandbox refused']);
    expect(text(stepRows({ n: 0, of: 7, text: 'a dry run', fail: false }, 80))).toEqual(['▸  a dry run']);
  });

  // The short help: send, a new line, stop and quit, the commands, a mention, the way back from a CLI,
  // the Deck, a new task, back, and this help — each a key the table has, at the place the table has it. The way into a
  // CLI is among them, because naming ^Q alone does not say how to start one.
  it('opens the keys sheet on the handful a first day needs, each one a key the table has', () => {
    const rows = text(keysScreen(BINDINGS, 120).rows);
    const start = rows.findIndex((r, i) => i > 0 && r.includes('start here'));
    expect(start).toBeGreaterThan(0);
    expect(rows.slice(start + 1, start + 12).map((r) => r.trim().split(/\s{2,}/u)[0])).toEqual(['Enter', '\\ Enter · ⇧Enter · ⌥Enter · ^J', '^C', '/', '@path · @5', 'click ▸ agents · /drive', '^Q', '^Space', 'F2', 'Esc', '?']);
  });
});

// Slice 6a (design #286): `?` opens one overlay for the surface it was pressed on, filtered from the tables that route
// the keys — the doc table and the screens' own (`frame.ts` hands it both).
describe('the keys overlay for a surface', () => {
  const SURFACES: readonly KeysOf[] = ['chat', 'row', 'card', 'worker', 'board', 'changes', 'review', 'checks'];
  const TABLES = [...ROUTED_KEYS, ...BINDINGS];
  const groupsOf = (surface: KeysOf): readonly string[] => [...new Set(keysFor(TABLES, surface).map((b) => b.when))];
  const keysOf = (surface: KeysOf, when: string): readonly string[] => keysFor(TABLES, surface).filter((b) => b.when === when).map((b) => b.keys);
  /** The `?` sheet of a surface as a terminal of this size shows it, row by row. */
  const sheetOn = (surface: KeysOf, size: { readonly columns: number; readonly rows: number }, at?: KeysAt): readonly string[] => {
    const frame = frameInput({ look, size });
    return renderGrid(compose(planFrame({ ...frame, ui: { ...frame.ui, focus: 'help', keysOn: surface, ...(at === undefined ? {} : { keysAt: at }) } }), { cols: size.columns, rows: size.rows, ground: '' }));
  };

  // `?` is no wall of every key, cut at the window's foot. The common keys first, the rest folded.
  it('opens the chat’s sheet on start here with every other place folded and numbered; a digit opens one, and it scrolls to its end', () => {
    const small = { columns: 80, rows: 24 };
    const first = sheetOn('chat', small).map((r) => r.trim());
    expect(first.filter((r) => r.startsWith('▸')).map((r) => r.replace(/ · \d+ keys?$/u, ''))).toEqual(['▸ 1  input', '▸ 2  always', '▸ 3  empty input']);
    expect(first.join('\n')).toContain('back to Briefy from a CLI you drive');
    // `2` opens `always`, by the key the router has for the sheet; `2` again shuts it.
    const key = (input: string, keysAt: KeysAt) => routeKey(keyContext({ focus: 'help', input, ui: { ...keyContext().ui, focus: 'help', keysOn: 'chat', keysAt } }));
    expect(key('2', { folds: {}, top: 0 })).toEqual([{ type: 'patch', patch: { keysAt: { folds: { always: true }, top: 0 } } }]);
    expect(key('2', { folds: { always: true }, top: 0 })).toEqual([{ type: 'patch', patch: { keysAt: { folds: { always: false }, top: 0 } } }]);
    expect(key('', { folds: { always: true }, top: 0 }).length).toBe(0);
    const opened = sheetOn('chat', small, { folds: { always: true }, top: 0 });
    expect(opened.some((r) => r.includes('▾ 2  always'))).toBe(true);
    expect(opened[0]?.trimEnd()).toMatch(/PgDn more · esc back$/u);
    // Scrolled past its end, its last key is on screen: nothing the table has is out of reach at 80x24.
    expect(sheetOn('chat', small, { folds: { always: true }, top: 999 }).join('\n')).toContain('PgUp PgDn · ^End');
  });

  it('lists each surface’s keys under its own places, every one a binding the table has', () => {
    expect(groupsOf('chat')).toEqual(expect.arrayContaining(['input', 'always']));
    expect(groupsOf('card')).toEqual(expect.arrayContaining(['card', 'always']));
    expect(groupsOf('card')).not.toContain('input');
    expect(groupsOf('chat')).not.toContain('card');
    for (const surface of SURFACES) {
      expect(keysFor(TABLES, surface).length).toBeGreaterThan(0);
      for (const b of keysFor(TABLES, surface)) expect(TABLES).toContain(b);
    }
  });

  it('lists a task row’s keys off the router that runs them: the walk, Enter, and tell, switch, stop, pause, merge, diff', () => {
    expect(keysOf('row', 'task row')).toEqual(['↑ ↓', '←', 'enter · →', 'space', 's', 'x', 'p', 'm', 'd']);
    expect(groupsOf('row')[0]).toBe('task row');
    expect(groupsOf('chat')).not.toContain('task row');
  });

  it('lists the worker view’s keys off its router: tell, pause, kill, attach, switch, transcript, replay — `a` once', () => {
    expect(keysOf('worker', 'worker view')).toEqual(['t', 'p', 'k', 'a', 's', 'o', 'r']);
    expect(groupsOf('worker')).not.toContain('worker selected');
    expect(groupsOf('row')).not.toContain('worker view');
  });

  it('lists only the focused board tab’s local controls beside the shared pane keys', () => {
    expect(keysOf('board', 'board list')).toEqual(['↑↓', 'Enter', '.', 's', 'n', 'a chip’s letter', '1-9 · t', '/ · Backspace', 'Space · t', 'x · m']);
    expect(keysOf('changes', 'changes pane')).toEqual(['↑↓', 'Enter']);
    expect(keysOf('review', 'review pane')).toEqual(['↑↓']);
    expect(keysOf('checks', 'checks pane')).toEqual(['↑↓']);
    for (const surface of ['board', 'changes', 'review', 'checks'] as const) {
      expect(keysOf(surface, 'board pane')).toEqual(['[ ]', 'Tab', 'Esc', '?']);
      const rows = text(keysScreen(TABLES, 80, surface).rows);
      expect(rows[0]).toContain(`${surface} · where each key applies`);
      expect(rows[1]).toContain(surface === 'board' ? 'board list' : `${surface} pane`);
      expect(rows.slice(0, rows.findIndex((row) => row.includes('always'))).join('\n')).toContain('board pane');
      for (const [columns, height] of [[80, 24], [120, 40]] as const) {
        const shown = sheetOn(surface, { columns, rows: height });
        expect(shown[0]?.trimEnd()).toMatch(/esc back$/u);
        expect(shown).toContainEqual(expect.stringMatching(/^\s+\?\s/u));
      }
      expect(rows.join('\n')).not.toContain('stop, pause');
    }
    for (const surface of ['chat', 'row', 'card', 'worker'] as const) {
      for (const place of ['board pane', 'board list', 'changes pane', 'review pane', 'checks pane']) {
        expect(groupsOf(surface)).not.toContain(place);
      }
    }
  });

  // The first-time walk, 2026-11-28, `?` on a worker at 156 columns: `esc bac`, `and i`, `spli` — every full screen was
  // laid out one gutter wider than it is painted. Its right-hand words end whole inside the gutter, on every surface.
  it.each(['chat', 'row', 'card', 'worker'] as const)('keeps the %s sheet whole inside both gutters', (surface) => {
    expect(sheetOn(surface, { columns: 156, rows: 49 })[0]?.trimEnd()).toMatch(/esc back$/u);
  });

  // Every key the overlay lists on a row or the worker view is one its router answers: pressed there, it does something.
  it('promises no key the router does not have', () => {
    const id = '61';
    const at = (focus: 'agents' | 'worker', input: string, key: Partial<typeof NO_KEYS> = {}) =>
      routeKey(keyContext({ focus, input, key: { ...NO_KEYS, ...key }, ui: { ...keyContext().ui, focus, selected: id }, rows: [id, '62'].map((taskId) => ({ taskId, adapter: 'w', state: 'running' })) }));
    for (const k of ['s', 'x', 'p', 'm', 'd', ' ']) expect(at('agents', k).length).toBeGreaterThan(0);
    for (const k of ['t', 'p', 'k', 'a', 's', 'o', 'r']) expect(at('worker', k).length).toBeGreaterThan(0);
    expect(at('agents', '', { downArrow: true })).toEqual([{ type: 'patch', patch: { selected: '62' } }]);
    expect(at('agents', '', { return: true })).toEqual([{ type: 'patch', patch: { focus: 'worker' } }]);
  });

  it('draws the surface’s name and its keys, not the whole sheet', () => {
    const card = text(keysScreen(BINDINGS, 120, 'card').rows);
    expect(card[0]).toContain('card · where each key applies');
    expect(card.join('\n')).not.toContain('start here');
    const whole = text(keysScreen(BINDINGS, 120).rows);
    expect(card.length).toBeLessThan(whole.length);
  });

  it('says so in a line where a surface has no key, never a blank sheet', () => {
    const rows = text(keysScreen([], 80, 'chat').rows);
    expect(rows.some((r) => r.includes(NOTHING_BOUND))).toBe(true);
  });
});
