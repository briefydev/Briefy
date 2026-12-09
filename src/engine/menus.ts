// The menus a right click opens — on a sidebar row (§3) and on a row of the board (task row 74) — run: an item
// resolved to what it does (`row-menu.ts rowMenuAct`), the box first where that cannot be undone (`ui/confirm.ts`),
// then the act itself. Split out of `loop.ts`, which is held to three hundred lines; what each act does is still a
// command a key already sends, a line the router already answers or a call the daemon already takes (R7).
import { FILTER_OPTIONS } from '../ui/screens/sidebar-crew.js';
import { boardMerge, rowMenuAct, type RowMenuAct, type RowMenuOn } from '../ui/screens/row-menu.js';
import { boardOf, loudKind, type BoardKind } from '../ui/screens/board-model.js';
import { openedFrom } from '../ui/keymap-board.js';
import { confirmOf } from '../ui/confirm.js';
import { holdingKeys } from '../ui/breakpoint.js';
import { reduceEditor } from '../ui/editor.js';
import { summon } from '../ui/card-home.js';
import { openTask } from './room-open.js';
import { BOARD_PANE, focusPane } from '../ui/cockpit-tree.js';
import type { Command } from '../ui/keymap.js';
import type { Session } from './session.js';

type Deps = {
  readonly call: (method: string, params?: unknown) => void;
  readonly runLine: (text: string, shown?: string) => void;
  /** One command, applied as a key's would be (`loop.ts applier`). */
  readonly apply: (c: Command) => void;
  /** The attach word: leaves a terminal whose keys you hold, the `^Q` way. */
  readonly attach: () => void;
  /** Text to the clipboard, saying nothing (`select.ts copyText`). */
  readonly clip: (text: string) => void;
  /** A page in your browser (`open-in.ts openLink`). */
  readonly link: (url: string) => void;
  readonly say: (text: string) => void;
  /** The crew as the sidebar drew it (`pointing.ts crewOf`). */
  readonly crew: () => readonly { readonly taskId: string }[];
};

export type Menus = {
  /** An item taken, with the pointer or with ⏎: the box first for what cannot be undone, else the act. */
  readonly run: (menu: RowMenuOn, item: number) => void;
  /** The act itself — what the box's `yes` runs, and never asks again. */
  readonly act: (act: RowMenuAct) => void;
};

/** What a board row is, read off the board this frame draws: the kind its menu opens on. */
export const boardKindOf = (s: Session, key: string): BoardKind | undefined => boardOf(s.frame(), { focused: false }).rows.find((r) => r.key === key)?.kind;

export const createMenus = (s: Session, d: Deps): Menus => {
  /** Its card brought up here, as `ctrl+q` brings one (`card-home.ts summon`); a worker whose question is in its own
   *  CLI — one of your agents — has no card of Briefy's, so its tab opens, where the question is. */
  const answer = (taskId: string): void => {
    // A board row of a card no task carries is keyed by the card itself (`board-goals.ts`).
    const q = s.state().screen.questions.find((x) => x.taskId === taskId || x.questionId === taskId);
    if (q === undefined) openTask(s, d.attach, taskId);
    else for (const c of summon(s.state().ui, q)) d.apply(c);
  };

  /** Each act by its kind, as `commands.ts` applies a command by its type. The switch form (task row 50) and the checkout
   *  in your editor (`^A o`) are the commands their keys send; a line that needs a word of yours is left to finish. */
  const ACTS: Readonly<Record<RowMenuAct['kind'], (a: RowMenuAct) => void>> = {
    call: (a) => { if (a.kind === 'call') d.call(a.method, { taskId: a.taskId }); },
    form: (a) => { if (a.kind === 'form') d.apply(a.form === 'switch' ? { type: 'open-switch', taskId: a.taskId } : { type: 'open-line', box: { kind: a.form, taskId: a.taskId, ...(a.then === undefined ? {} : { then: a.then }) } }); },
    editor: (a) => { if (a.kind === 'editor') d.apply({ type: 'open-checkout', taskId: a.taskId }); },
    open: (a) => { if (a.kind === 'open') openTask(s, d.attach, a.taskId); },
    answer: (a) => { if (a.kind === 'answer') answer(a.taskId); },
    copy: (a) => {
      if (a.kind !== 'copy') return;
      d.clip(a.text);
    },
    browser: (a) => { if (a.kind === 'browser') d.link(a.url); },
    line: (a) => {
      if (a.kind === 'line' && a.finish) s.updateEditor((e) => reduceEditor(e, { type: 'set', text: a.text }));
      else if (a.kind === 'line') d.runLine(a.text, a.shown);
    },
  };

  const act = (a: RowMenuAct): void => {
    // An item that shows something else or runs a line leaves a terminal you hold the `^Q` way first (`pointing.ts
    // lookAway`): its diff, its trace or a line to finish would otherwise swap the room out while keys go on into it.
    if ((a.kind === 'line' || a.kind === 'form') && holdingKeys(s.state().ui)) d.attach();
    ACTS[a.kind](a);
  };

  const selectFilter = (item: number): void => {
    const filter = FILTER_OPTIONS[item];
    if (filter !== undefined) s.patch({ crewFilter: filter, cockpitAt: { ...s.state().ui.cockpitAt, workers: 0 } });
  };

  const run = (menu: RowMenuOn, item: number): void => {
    const st = s.state();
    if (menu.kind === 'crewFilter') { selectFilter(item); return; }
    const a = rowMenuAct(menu, item, { repos: s.repos(), workers: d.crew(), branchOf: (id) => st.tree.tasks[id]?.branch ?? '', prs: st.extra.prs });
    if (a === null) return;
    // A board row's task opened from its menu (task row 78): the board keeps the keys, as a left click on the row
    // gives them, so the way back — `‹ board`, the Briefy tab's chip, `ctrl+q` — finds it as you left it: the row lit, or
    // — one that waited on you, now in your hands — the next that does (task row 80).
    if (menu.kind === 'board' && (a.kind === 'open' || a.kind === 'answer')) s.patch({ cockpit: focusPane(st.ui.cockpit, BOARD_PANE), ...openedFrom({ loud: loudKind(menu.of) }) });
    const box = confirmOf(a, { tasks: st.tree.tasks, auto: st.ui.profile === 'full-auto' });
    if (box === null) act(a);
    else if (boardMerge(menu, item) && st.ui.rowMenu?.kind === 'board') s.patch({ rowMenu: { ...st.ui.rowMenu, at: item, confirm: box } });
    else s.patch({ confirm: box });
  };

  return { run, act };
};
