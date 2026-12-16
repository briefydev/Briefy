// One view model per herdr reference state *per size* (the herdr brief, acceptance 2b), so our frame and the
// capture beside it are drawn from the same situation.
//
// **Two states are ours, not herdr's** (row 10, the owner, 2026-09-16): `11-modal` and `12-toast`. herdr's
// settings box and its corner card were replaced by the one dialog component (`ui/screens/dialog.ts`, boxed
// and centred on the screen since 2026-09-25 — a card in the tray over the composer since 2026-10-14) and by a toast row the dock draws above the composer, so their reference frames under
// `reference/` are **golden frames typed by hand from that grammar** — the sidebar and the tab strip still
// herdr's own cells, the dialog and the dock's rows written out as the grammar says they must read — and the
// code was made to match them. The other twelve states stay herdr's captures, at zero differing cells.
//
// **The two sizes are not the same session.** The 120x40 set was captured first; the 80x24 set was driven
// afterwards, by which time a worktree group and a second repo existed and four agents were running. A state's
// name describes its panes and tabs, not its sidebar, so each size carries its own model rather than being
// forced to agree. Read out of the captures, never out of the brief — including which row is focused and what
// state each mark is in, both of which only became legible once the gate started comparing colour.
import type { Node, Pane } from '../../../ui/screens/cockpit-panes.js';
import type { Repo, Sidebar, State, Worker } from '../../../ui/screens/cockpit-sidebar.js';
import type { Tab } from '../../../ui/screens/cockpit-tabs.js';
import type { Modal, View } from '../../../ui/screens/cockpit.js';
import type { Dock } from '../../../ui/screens/cockpit-dock.js';
import { wideIn } from '../../../ui/screens/cockpit-dialog.js';
import { SETTINGS_DEMO, settingsDialog } from '../../../ui/screens/settings-dialog.js';
import { SETTINGS_OPEN } from '../../../ui/settings-keys.js';

type Model = Omit<View, 'id' | 'name'>;

const HALF = 0.5;

const REPO_OF: Readonly<Record<string, string>> = { 'codex-beta': 'beta', 'codex-w3': 'ref-wt', 'codex-w4': 'ref-wt' };

const worker = (label: string, state: State, o: { readonly tab?: string; readonly focused?: boolean } = {}): Worker => ({
  host: '',
  repo: REPO_OF[label] ?? 'alpha',
  tab: o.tab ?? '',
  label,
  state,
  ...(o.focused === true ? { focused: true } : {}),
});

/** The repo you are attached to wears the focused ground in every capture; nothing is ever *selected*. */
const IDLE_ALPHA: Repo = { name: 'alpha', branch: 'main', ahead: 2, state: 'idle', focused: true };
/** The later session: alpha carries a worktree group and a worker of its own is blocked, so the repo is. */
const BUSY_ALPHA: Repo = { ...IDLE_ALPHA, group: 'collapsed' };
const DONE_BETA: Repo = { name: 'beta', branch: 'main', state: 'idle' };
const QUIET_BETA: Repo = { name: 'beta', branch: 'main', state: 'unknown' };

const tabsOf = (tabs: readonly Tab[]): View['tabs'] => ({ tabs });
const ONE = tabsOf([{ label: '1', id: '1', active: true }]);
const ZOOMED = tabsOf([{ label: '1', id: '1', active: true, zoomed: true }]);
// Every tab in the overflow capture was renamed, which is why they are the brighter step and not the quiet one.
const OVERFLOW = tabsOf(['1', 'api', 'parser', 'router', 'models', 'cache', 'queue', 'infra', 'scheduler', 'telemetry', 'migrations', 'webhooks'].map((label, i) => ({ label, id: label, active: i === 0, custom: i > 0 })));

const pane = (id: string, focused = false): Pane => ({ id, lines: [], ...(focused ? { focused: true } : {}) });
const SOLO: Node = { pane: 'a' };
const TWO: Node = { dir: 'beside', at: HALF, a: { pane: 'a' }, b: { pane: 'b' } };
// Four panes as herdr actually laid them out when the state was driven: three stacked on the left, one tall on
// the right. Not two-by-two — the second `-` landed in the column the focus was in, and the capture is the
// territory. The ratios are the row counts the capture shows, per size.
/** The row counts the captures show: the left column's first pane, then the second within what is left. */
const WIDE_ROWS = { first: 20, rest: 39, second: 10, tail: 19 } as const;
const NARROW_ROWS = { first: 12, rest: 23, second: 6, tail: 11 } as const;
/** The mobile shape gives its work area eighteen rows under the two header rows. */
const MOBILE_ROWS = { first: 9, rest: 18, second: 5, tail: 9 } as const;
const column = (n: { readonly first: number; readonly rest: number; readonly second: number; readonly tail: number }): Node => ({
  dir: 'under',
  at: n.first / n.rest,
  a: { pane: 'a' },
  b: { dir: 'under', at: n.second / n.tail, a: { pane: 'b' }, b: { pane: 'c' } },
});
const FOUR_WIDE: Node = { dir: 'beside', at: HALF, a: column(WIDE_ROWS), b: { pane: 'd' } };
const FOUR_NARROW: Node = { dir: 'beside', at: HALF, a: column(NARROW_ROWS), b: { pane: 'd' } };
const FOUR_MOBILE: Node = { dir: 'beside', at: HALF, a: column(MOBILE_ROWS), b: { pane: 'd' } };
const SOLO_PANES: readonly Pane[] = [pane('a')];
const LEFT_PANES: readonly Pane[] = [pane('a', true), pane('b')];
const RIGHT_PANES: readonly Pane[] = [pane('a'), pane('b', true)];
/** Which of the four has the keys is not the same at the two sizes: they are two sessions. */
const FOUR_WIDE_PANES: readonly Pane[] = [pane('a'), pane('b'), pane('c', true), pane('d')];
const FOUR_NARROW_PANES: readonly Pane[] = [pane('a'), pane('b', true), pane('c'), pane('d')];

/** The first session: one repo, and the agents that were up when the state was taken. */
const early = (workers: readonly Worker[]): Sidebar => ({ repos: [IDLE_ALPHA], workers });
const ONE_AGENT = early([worker('codex', 'idle', { focused: true })]);
const TWO_AGENTS = early([worker('codex', 'idle', { focused: true }), worker('codex-2', 'idle')]);
/** The same two, with the keys nowhere in the crew — which is what most of the later 120x40 captures show. */
const TWO_QUIET = early([worker('codex', 'idle'), worker('codex-2', 'idle')]);
const RIGHT_AGENT = early([worker('codex', 'idle'), worker('codex-2', 'idle', { focused: true })]);
const GROUPED = (workers: readonly Worker[]): Sidebar => ({ repos: [{ ...IDLE_ALPHA, group: 'collapsed' }, QUIET_BETA], workers });

/** The later session: the group, both repos, five agents, and `codex` in whatever state that capture caught. */
const late = (first: State, tab = ''): Sidebar => ({
  // A repo wears the loudest state of its own crew (`client/shell.rs:219`), so alpha follows the worker that is
  // mid-turn: idle everywhere, and the working dot in `08`.
  repos: [{ ...BUSY_ALPHA, state: first }, DONE_BETA],
  // Five, not four: the fifth is below the fold at twenty-four rows, which is *why* that half has a scrollbar,
  // and the collapsed capture from the same session shows all five.
  // The tab number is shown only where the workspace has more than one tab, which is alpha's alone: `beta` and
  // the worktree each have one, so their rows are `beta` and `ref-wt` with nothing after them.
  workers: [worker('codex', first, { tab }), worker('codex-2', 'idle', { tab }), worker('codex-beta', 'idle'), worker('codex-w3', 'idle'), worker('codex-w4', 'idle')],
});

const model = (sidebar: Sidebar, tabs: View['tabs'], tree: Node, panes: readonly Pane[]): Model => ({ sidebar, tabs, tree, panes });
/** Ours (2026-09-16): one toast, as the row the dock draws above the composer — the dot in the green, the words,
 *  and what they are about quiet after them. The dock is here because a toast is the dock's row; its
 *  conversation and its composer are the other lane's and are masked as such (`states.test.ts`). */
const TOAST = [{ text: 'review ready', note: 'ok', body: 'beta · 3 files changed' }] as const;
const TOAST_DOCK = 10;
/** The two sizes the captures are gated at, for the dialog that lays its rows out to the surface's width. */
const WIDE = { cols: 120, rows: 40 } as const;
const NARROW = { cols: 80, rows: 24 } as const;
const DOCK: Dock = { title: 'alpha', lines: [], strip: { composer: { text: '' } } };
const toasted = (m: Model): Model => ({ ...m, geometry: { dock: TOAST_DOCK }, dock: DOCK, toasts: TOAST });

/** herdr's own right-click menu on a repo row, at the columns the capture puts it, opened on its first item. */
const MENU = { at: { x: 9, y: 5 }, items: ['Rename', 'Close', 'New worktree', 'Open worktree...'], width: 20, highlighted: 0 } as const;

/** Ours (2026-09-16, boxed 2026-09-25): the settings dialog — a rounded box in the accent centred on the whole
 *  screen, `settings` bold in its top edge, the two sections as chips with the open one filled, `❯ 1. clay ✔`
 *  on the row the bar is on with the current theme green, `2. paper`, one legend. The model is the dialog's own
 *  (`settingsDialog`), at the width every dialog is laid out to on that screen, so the golden and the frame agree
 *  about where the columns are; the **golden frame** it is gated against is in `reference/` — re-cut for the box
 *  on 2026-09-25 from the frame and read row by row against the design before it was kept. */
const settings = (size: { readonly cols: number; readonly rows: number }): Modal => settingsDialog(SETTINGS_DEMO, SETTINGS_OPEN, wideIn(size.cols));

/** The mobile header the 50x20 capture shows: where you are and its tab, then what is running and the hint. */
const HEADER = [{ mark: 'idle' as const, left: 'alpha', mid: 'tab 1' }, { left: 'all idle', right: 'switch' }] as const;

/** Every state, by capture name, then by size. */
export const STATES: Readonly<Record<string, Readonly<Record<string, Model>>>> = {
  '01-single-pane': { '120x40': model(ONE_AGENT, ONE, SOLO, SOLO_PANES), '80x24': model(ONE_AGENT, ONE, SOLO, SOLO_PANES) },
  '02-two-panes-vertical': { '120x40': model(TWO_AGENTS, ONE, TWO, LEFT_PANES), '80x24': model(TWO_AGENTS, ONE, TWO, LEFT_PANES) },
  '03-two-panes-focus-right': { '120x40': model(RIGHT_AGENT, ONE, TWO, RIGHT_PANES), '80x24': model(RIGHT_AGENT, ONE, TWO, RIGHT_PANES) },
  '04-four-panes': { '120x40': model(TWO_QUIET, ONE, FOUR_WIDE, FOUR_WIDE_PANES), '80x24': model(late('idle'), ONE, FOUR_NARROW, FOUR_NARROW_PANES) },
  '05-zoomed': { '120x40': model(TWO_QUIET, ZOOMED, SOLO, SOLO_PANES), '80x24': model(late('idle'), ZOOMED, SOLO, SOLO_PANES) },
  // Collapsed at 80x24 caught a third repo and a fifth agent that no other capture holds.
  '06-sidebar-collapsed': {
    '120x40': { ...model(TWO_QUIET, ONE, SOLO, SOLO_PANES), geometry: { collapsed: true } },
    // Folded, herdr lists the worktree as a space of its own — expanded it is hidden under the collapsed group —
    // and this capture caught a fourth space with nothing running in it.
    '80x24': {
      ...model({ repos: [{ ...BUSY_ALPHA, state: 'idle' }, DONE_BETA, { name: 'ref-wt', branch: 'ref-wt', state: 'idle' }, { name: 'gamma', branch: 'main', state: 'unknown' }], workers: late('idle').workers }, ONE, SOLO, SOLO_PANES),
      geometry: { collapsed: true },
    },
  },
  '07-sidebar-two-spaces': { '120x40': model(GROUPED(TWO_QUIET.workers), ONE, SOLO, SOLO_PANES), '80x24': model(late('idle'), ONE, SOLO, SOLO_PANES) },
  // The one state where a worker is mid-turn: `codex` is working, the rest of the crew is idle.
  '08-agents-all-states': {
    '120x40': model(late('working'), ONE, SOLO, SOLO_PANES),
    '80x24': model(late('working'), ONE, SOLO, SOLO_PANES),
  },
  '09-tab-overflow': {
    '120x40': model(early([worker('codex', 'idle', { tab: '1' }), worker('codex-2', 'idle', { tab: '1', focused: true })]), OVERFLOW, TWO, RIGHT_PANES),
    '80x24': model(late('idle', '1'), OVERFLOW, FOUR_NARROW, FOUR_NARROW_PANES),
  },
  '10-scrolled-back': { '120x40': model(TWO_QUIET, ONE, SOLO, SOLO_PANES), '80x24': model(late('idle'), ONE, SOLO, SOLO_PANES) },
  // Ours: the toast as the dock's row above the composer (the owner's row 10, 2026-09-16).
  '12-toast': {
    '120x40': toasted(model(GROUPED(TWO_QUIET.workers), ONE, SOLO, SOLO_PANES)),
    '80x24': toasted(model(late('idle'), ONE, SOLO, SOLO_PANES)),
  },
  // The menu a right-click opens, over the two-repo sidebar the capture shows.
  '13-context-menu': {
    '120x40': { ...model(GROUPED(TWO_QUIET.workers), ONE, FOUR_WIDE, FOUR_WIDE_PANES), menu: MENU },
    '80x24': { ...model(late('idle'), ONE, FOUR_NARROW, FOUR_NARROW_PANES), menu: MENU },
  },
  // Ours: the settings dialog in the reference CLI's grammar, over herdr's four panes.
  '11-modal': {
    '120x40': { ...model(TWO_QUIET, ONE, FOUR_WIDE, FOUR_WIDE_PANES), modals: [settings(WIDE)] },
    '80x24': { ...model(late('idle'), ONE, FOUR_NARROW, FOUR_NARROW_PANES), modals: [settings(NARROW)] },
  },
  // The mobile shape, at the size that defines it.
  '14-mobile': { '50x20': { ...model(ONE_AGENT, ONE, FOUR_MOBILE, FOUR_NARROW_PANES), header: HEADER } },
};

/** Every state now has a frame; nothing is skipped. */
export const UNBUILT: Readonly<Record<string, string>> = {};
