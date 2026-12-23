// The real board inputs shared by its golden frames and visual inspection.
import { BOARD_FACTS, boardRow } from './board-fixture.js';
import { frameInput, stamper } from './frame-fixture.js';
import { reduceTree, restoreTree, type Tree } from '../ui/tree.js';
import { BOARD_PANE, focusPane } from '../ui/cockpit-tree.js';
import type { FrameInput } from '../ui/screens/frame.js';
import type { Look } from '../ui/caps.js';
import { screenResult } from '../core/rpc.js';
import { boardOf, litRow } from '../ui/screens/board-model.js';
import { boardPane } from '../ui/screens/cockpit-board.js';
import { windowInto } from '../ui/screens/cockpit-panes.js';
import { cockpitFrom } from '../ui/screens/cockpit-live.js';
import { layout } from '../ui/screens/layout.js';

export const BOARD_STATES = ['answer', 'working', 'ready', 'failed', 'landing', 'plan', 'planning', 'pr', 'landed', 'calm', 'empty'] as const;
export const BOARD_MODES = ['batch', 'mixed batch', 'peek', 'filter', 'no matches', 'long lanes'] as const;
type InspectorState = (typeof BOARD_STATES)[number];
const END_STATES = {
  ready: { state: 'done', summary: 'Checks pass; ready to land.', lastAction: '' },
  failed: { state: 'failed', summary: '', lastAction: 'The retry test failed.' },
};
const START = 1_000;
const NOW = 30_000;
const CONTEXT = 82_000;
const WINDOW = 200_000;
const COST = 1.24;
const LANDED = 14;
const NEW_LANDINGS = 2;
const NEW_MERGE = 120_000;
const SEEN = 60_000;
const CALM_NOW = 300_000;
const QUEUED = 25_000;
const PULL_REQUEST = 12;
const LONG_BOARD = 2_000;
const MODE_CREW = 3;
const READY_ROWS = 2;
export const realBoard = (look: Look, size: FrameInput['size'], tree: Tree): FrameInput => {
  const base = frameInput({ size, look });
  return {
    ...base,
    ui: { ...base.ui, diffPin: 'on', cockpit: { ...base.ui.cockpit, front: true } },
    live: { ...base.live, tree, now: NOW },
    conversation: { ...base.conversation, look },
  };
};
/** Open the selected row's real menu at its drawn row, just as the pointer and `.` do. */
export const boardMenuFrame = (input: FrameInput, at = 0): FrameInput => {
  const b = boardOf(input, { focused: true });
  const selected = litRow(b);
  if (selected === undefined) throw new Error('A menu frame needs a board row');
  const rect = layout(input.size.columns, input.size.rows, cockpitFrom(input).geometry).diff;
  const pane = boardPane(b, rect);
  const { field, top } = windowInto(pane, rect);
  const index = pane.hits?.findIndex((hit) => hit?.kind === 'board' && hit.key === selected.key) ?? -1;
  if (index < 0) throw new Error('Menu row was not drawn');
  return {
    ...input,
    ui: { ...input.ui, rowMenu: { kind: 'board', key: selected.key, of: selected.kind, at, x: field.x, y: field.y + index - top + 1 } },
  };
};
export const inspectorFrame = (state: InspectorState, look: Look, size: FrameInput['size']): FrameInput => {
  const wire = {
    ...boardRow(0, 'running'), ...BOARD_FACTS, brief: 'Tighten retry handling', adapter: 'codex',
    at: START, updatedAt: NOW, contextTokens: CONTEXT, meter: { limits: [], context: { used: CONTEXT, window: WINDOW } }, costUsd: COST,
  };
  const withRow = (over: Partial<typeof wire>): FrameInput => realBoard(look, size, restoreTree([{ ...wire, ...over }, boardRow(1, 'running')]));
  const f = withRow({});
  const plan = { by: 'w0', items: [{ text: 'Read', state: 'done' }, { text: 'Change', state: 'doing' }, { text: 'Test', state: 'todo' }, { text: 'Review', state: 'todo' }] } as const;
  const base = { ...f, ui: { ...f.ui, boardAt: '1', cockpit: focusPane(f.ui.cockpit, BOARD_PANE) }, watched: { ...f.watched, plans: { '1': plan } } };
  return state === 'calm' || state === 'landed' ? landedFrame(base, wire, state) : activeFrame(base, withRow, state);
};
const landedFrame = (base: FrameInput, wire: ReturnType<typeof boardRow>, state: 'calm' | 'landed'): FrameInput => {
  const tree = restoreTree([wire, boardRow(1, 'running'), ...Array.from({ length: LANDED }, (_, i) => ({
    ...boardRow(i + NEW_LANDINGS, 'done'), state: 'merged', brief: `Land retry fix ${String(i + 1)}`,
    mergedAt: i < NEW_LANDINGS ? NEW_MERGE : SEEN, updatedAt: CALM_NOW,
  }))]);
  return { ...base, ui: { ...base.ui, boardAt: state === 'calm' ? null : '3', cockpit: { ...base.ui.cockpit, boardSeen: SEEN } }, live: { ...base.live, tree, now: CALM_NOW } };
};
const activeFrame = (base: FrameInput, withRow: (over: { readonly state: string; readonly summary?: string; readonly lastAction?: string }) => FrameInput, state: Exclude<InspectorState, 'calm' | 'landed'>): FrameInput => {
  switch (state) {
    case 'answer': return { ...base, live: { ...base.live, waiting: new Set(['1']) }, question: { questionId: 'q1', taskId: '1', text: 'Reuse the fixture or run the live check?', options: ['use fixture', 'cancel'] } };
    case 'working': return base;
    case 'ready': case 'failed': {
      const ended = withRow(END_STATES[state]);
      return { ...base, live: ended.live };
    }
    case 'landing': {
      const ended = withRow({ state: 'done' });
      return { ...base, live: { ...ended.live, tree: reduceTree(ended.live.tree, stamper(QUEUED)({ type: 'task.alert', taskId: '1', kind: 'queued', detail: 'waiting on the merge gate' })) } };
    }
    case 'plan': return { ...base, ui: { ...base.ui, boardAt: 'qp' }, conversation: { ...base.conversation, screen: { ...base.conversation.screen, questions: [{ questionId: 'qp', text: 'plan for "Tighten retry handling"', kind: 'plan', options: ['approve', 'revise'] }] } } };
    case 'planning': return { ...base, ui: { ...base.ui, boardAt: 'g7' }, watched: { ...base.watched, goals: { g7: { goalId: 'g7', line: 'Tighten retry handling', since: START, step: 'writing the plan', at: START } } } };
    case 'pr': return { ...base, ui: { ...base.ui, boardAt: '#12' }, extra: { ...base.extra, prs: [{ workId: '1', number: PULL_REQUEST, url: 'https://example.test/pull/12', base: 'main', branch: 'retry-fix', state: 'open', fixing: '' }] } };
    case 'empty': return { ...base, live: { ...base.live, tree: restoreTree([]) } };
  }
};

/** Interaction states pass through the real board model, worker source and pane renderer. */
export const boardModeFrame = (mode: (typeof BOARD_MODES)[number], look: Look, size: FrameInput['size']): FrameInput => {
  const f = inspectorFrame('working', look, size);
  const wire = Array.from({ length: mode === 'long lanes' ? LONG_BOARD : MODE_CREW }, (_, i) => ({
    ...boardRow(i, i < READY_ROWS ? 'done' : 'running'),
    ...BOARD_FACTS, adapter: 'codex', brief: i < READY_ROWS ? `Land retry fix ${String(i + 1)}` : `Investigate timeout ${String(i + 1)}`,
  }));
  const tree = restoreTree(wire);
  const views = {
    batch: { marked: ['1', '2'] },
    'mixed batch': { marked: ['1', '3'] },
    peek: { peek: '1' },
    filter: { query: 'timeout' },
    'no matches': { query: 'unmatched' },
    'long lanes': {},
  };
  const screen = screenResult.parse({
    rows: ['Reading src/retry.ts', '  keep this indentation', '✓ retry test passes'].map((text) => [{ t: text, bold: text.startsWith('✓') }]),
    size: { cols: 65, rows: 3 }, cursor: { row: 2, col: 0, visible: false }, last: '✓ retry test passes',
  });
  return {
    ...f, ui: { ...f.ui, boardAt: mode === 'long lanes' ? '1000' : '1', cockpit: { ...f.ui.cockpit, boardView: views[mode] } },
    live: { ...f.live, tree }, extra: { ...f.extra, screens: { '1': screen } },
  };
};

/** A crowded board keeps the urgent lane bounded without displacing work, landing or folded headings. */
export const crowdedBoardFrame = (look: Look, size: FrameInput['size']): FrameInput => {
  const needs = 176, working = 8, landing = 4;
  const tree = restoreTree(Array.from({ length: needs + working + landing }, (_, i) => ({
    ...boardRow(i, i < needs || i >= needs + working ? 'done' : 'running'),
    brief: i < needs ? `Land retry fix ${String(i + 1)}` : `Investigate timeout ${String(i + 1)}`,
  })));
  const stamp = stamper(NOW);
  const queued = Array.from({ length: landing }, (_, i) => stamp({
    type: 'task.alert', taskId: String(needs + working + i + 1), kind: 'queued', detail: 'waiting on the merge gate',
  })).reduce(reduceTree, tree);
  const f = realBoard(look, size, queued);
  return { ...f, ui: { ...f.ui, boardAt: String(needs + 1), cockpit: focusPane(f.ui.cockpit, BOARD_PANE) } };
};
