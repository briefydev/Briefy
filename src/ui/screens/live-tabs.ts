// The tab strip as the cockpit draws it, off what the client holds (`cockpit-live.ts`, split out at the 300-line cap,
// R6): the Briefy tab first, then the worker tabs by their ordinals or the task each is named for — with your name for
// that task in its number's place (task row 66, `worker-name.ts`).
import type { FrameInput } from './frame.js';
import { tabsAsked } from '../card-home.js';
import { BRIEFY_TAB, panesIn, type Cockpit, type CockpitTab } from '../cockpit-tree.js';
import { roomState } from './crew.js';
import { needsYou, type Board } from './board-model.js';
import { stripScrollOf } from '../tab-strip.js';
import { namedLabel, paneTitle } from './worker-name.js';
import type { Tab, TabBar } from './cockpit-tabs.js';

/** The strip is the **cockpit's own tabs** (§3: `^A c`, `^A n p`, `^A 1..9`), not a chip per task. It was one
 *  chip per worker until the tabs existed; that made the strip a second sidebar and left `^A c` with nothing to
 *  open. A worker is picked from the sidebar, where the crew is; a tab is a layout of panes, which is what a tab
 *  is in every terminal multiplexer there has ever been. The label is the tab's ordinal, which is what `^A 1..9`
 *  selects and what herdr's own captures show. */
/** **The Briefy tab is the strip's first chip** (the owner, 2026-09-24), never closed, and pinned there while the other
 *  tabs scroll (task row 78): the board's home stays one click away however many agents are open. While another
 *  tab has the screen it counts what waits on you — the board's own reading of it, so the chip and the board can
 *  never disagree (R7). The worker tabs keep their ordinals: `^A 1` is still the first of them. */
/** **It is one word** (the owner, 2026-11-28: "keep it small and compact as its taking lot of space in tab row"). It
 *  named the folder its chat is in too, `briefy · <folder>`, since 2026-10-13, when two windows held two projects'
 *  chats and the chip said `briefy` on both. The chat pane's own title names the folder now, on the row under the
 *  strip, and the sidebar lifts the repo you are in: said twice already, the third cost the strip a tab's room. */
const BRIEFY_LABEL = 'briefy';
const ASKS_MARK = '●';
const briefyTab = (f: FrameInput, board: Board): Tab => {
  const waiting = f.ui.cockpit.front ? 0 : needsYou(board);
  return { label: waiting === 0 ? BRIEFY_LABEL : `${BRIEFY_LABEL} · ${String(waiting)}`, id: BRIEFY_TAB, active: f.ui.cockpit.front };
};

/** The tabs one of your own agents asks you from, in its CLI (task row 80): the board's `answer` row for it, so its chip
 *  wears the mark a card's home does — and a strip scrolled past it says so on its arrow. */
const agentsAsking = (f: FrameInput, c: Cockpit): ReadonlySet<number> =>
  new Set(c.tabs.flatMap((t, i) => (panesIn(t.tree).some((id) => roomState(f.live.tree.tasks[t.panes[id]?.subject ?? '']) === 'blocked') ? [i] : [])));

/** The settings dialog's state, as the gear wears it — on the strip or on the sidebar's foot. */
export const gearOf = (f: FrameInput): 'shut' | 'open' => (f.ui.settings === null ? 'shut' : 'open');

/** **A tab nobody named says what it shows** (task row 105). A goal picked from the Briefy tab opened a tab of its own,
 *  and the strip read `3`, its ordinal, beside `⬢ #2` and `✳ #3`: nobody could tell what it was. A tab whose panes all
 *  show one task or goal wears that pane's title (`#g1`); one showing nothing, or several, keeps its ordinal. */
const plainLabel = (f: FrameInput, t: CockpitTab, i: number): string => {
  const shown = [...new Set(panesIn(t.tree).map((id) => t.panes[id]?.subject ?? null))];
  const only = shown.length === 1 ? shown[0] : null;
  return only === null || only === undefined ? String(i + 1) : paneTitle(f.live.tree, only);
};

const iconFor = (f: FrameInput, t: CockpitTab): { readonly iconId?: string } => {
  const tasks = [...new Set(panesIn(t.tree).map((id) => t.panes[id]?.subject ?? ''))];
  if (tasks.length !== 1) return {};
  const worker = f.live.tree.tasks[tasks[0] ?? '']?.workers.at(-1);
  const adapter = f.live.tree.workers[worker ?? '']?.adapter;
  return adapter === undefined ? {} : { iconId: adapter };
};

/** `foot`: the sidebar's foot holds the gear and exit (`sidebar-foot.ts footFits`, task row 70); the strip holds them
 *  only where it does not, so exit is always in view and never twice. */
export const tabsOf = (f: FrameInput, board: Board, o: { readonly foot: boolean }): TabBar => {
  const c = f.ui.cockpit;
  // A card's home chip wears the mark while it is not the tab in front (`card-home.ts`): a click on it goes there.
  const asked = new Set([...tabsAsked(f.conversation.screen.questions, c), ...agentsAsking(f, c)]);
  const tabs: readonly Tab[] = c.tabs.map((t, i) => {
    const label = t.label === undefined ? plainLabel(f, t, i) : namedLabel(f.live.tree, t.label);
    const asks = asked.has(i) && (c.front || i !== c.at);
    return { ...iconFor(f, t), label: asks ? `${label} ${ASKS_MARK}` : label, id: t.id, active: !c.front && i === c.at, ...(t.label === undefined ? {} : { custom: true }), ...(t.zoomed === null ? {} : { zoomed: true }), ...(asks ? { asks: true } : {}) };
  });
  return { tabs: [briefyTab(f, board), ...tabs], pinned: true, counts: true, right: [], agents: f.ui.newTask !== null && f.ui.newPick?.agents === true ? 'open' : 'shut', ...(o.foot ? {} : { gear: gearOf(f), exit: true as const }), ...stripScrollOf(c) };
};
