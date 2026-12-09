// The breakpoint inbox (rooms P2, task row 6; the reference's "Breakpoint inbox"): while you hold a terminal's keys —
// your own CLI in a room, or a worker you attached to — Briefy never draws over its screen. A card that arrives waits,
// and at a breakpoint one line of the status bar says so: the agent there has stopped and waits on you, or you have
// not typed for `UI.breakpointMs`. `^Q` gives the keys back and brings the card up. An interruption costs 10–16
// minutes to recover from; one delivered at a breakpoint costs less frustration and less reaction time (Iqbal & Bailey,
// CHI 2008 — the reference's A32, A33).
import { UI } from '../core/budgets.js';
import { CLOSED_ROW, roomHead, SIGNED_OUT_ROW } from '../core/words.js';
import type { Stamped } from '../core/events.js';
import type { Ui } from './keymap.js';
import { panesIn, tabOf, workerInFront, workerOfTab } from './cockpit-tree.js';
import { ageDue } from './paint/living.js';

/** You hold a terminal's keys: nothing of Briefy's is drawn over it unasked. A dialog you open over it yourself — the
 *  `+` box, a right click — has the keys until it closes, then the terminal has them again (`modal-stack.ts
 *  overTerminal`, `keymap-stack.ts firstKeys`). */
export const holdingKeys = (ui: Pick<Ui, 'focus' | 'attached'>): boolean => ui.focus === 'pty' && ui.attached !== null;

/** The dock is its bar alone: a terminal holds the keys, or **a worker's tab has no terminal and its line has nothing to
 *  say** (the owner, 2026-10-13: "why do i still see briefy composer by default when an agent is working"). An API key
 *  worker, or a CLI worker you have not opened, is only its pane, and Briefy's empty line folded under it read as the
 *  agent's own. `quiet`: nothing typed and the line would say only its invitation (`derive.ts inviting`) — a question the
 *  review asks, a card, a worker addressed keep it. The keys stay on the line, unseen: the first one typed opens it with
 *  that key on it. A room keeps its line (its CLI holds the keys, or Briefy's line is open over it), and so does an open
 *  dock, a history search or the deck. */
export const barAlone = (ui: Pick<Ui, 'focus' | 'attached' | 'cockpit' | 'search' | 'deck'>, o: { readonly quiet: boolean; readonly tasks: Tasks }): boolean => holdingKeys(ui) || (o.quiet && workerBar(ui, o.tasks));

type Tasks = Readonly<Record<string, { readonly room?: boolean } | undefined>>;

/** A worker's tab whose dock is folded to the bar: its task is no room, and no history search or deck is up. */
const workerBar = (ui: Pick<Ui, 'cockpit' | 'search' | 'deck'>, tasks: Tasks): boolean => {
  const worker = ui.cockpit.dockCollapsed ? workerOfTab(ui.cockpit) : null;
  const task = worker === null ? undefined : tasks[worker];
  return task !== undefined && task.room !== true && ui.search === null && !ui.deck;
};

/** **Where a card's line rises over the pane** rather than opening the dock under it (the owner, 2026-10-14: "never resize
 *  the agent's terminal"): a terminal you summoned a card over (`card-home.ts summon` keeps `keysBack`), or a worker's tab
 *  whose dock is its bar. With a card in the tray there (`cockpit-talk.ts risen`), the dock keeps the bar's rows — the
 *  program under it keeps its size, so it never redraws — and the line, in the composer's glass, and the tray over it are
 *  drawn over the pane's last rows (`layout.ts rise`). Answered or put away, the tray shrinks away and the keys go back.
 *  Never on the Briefy tab, whose chat makes room for the card. Asked on every frame, so it builds nothing. */
export const lineRises = (ui: Pick<Ui, 'cockpit' | 'search' | 'deck' | 'keysBack'>, tasks: Tasks): boolean =>
  !ui.cockpit.front && ((ui.keysBack ?? null) !== null || workerBar(ui, tasks));

/** The dock keeps the bar's rows: a terminal holds the keys, or a card was summoned over it and is up (`lineRises`). One
 *  reading for the rows the frame lays out and the size the terminal is told (`engine/resize-effect.ts`), so opening and
 *  answering a card resize nothing. */
export const barRows = (ui: Pick<Ui, 'focus' | 'attached' | 'keysBack'>): boolean => holdingKeys(ui) || (ui.keysBack ?? null) !== null;

/** Who a line typed on Briefy's composer is addressed to: the worker you addressed — never a terminal whose keys you
 *  hold (a queued line would restart your CLI, the review of 2026-10-01), nor the room under Briefy's line over it. */
export const addressOf = (ui: Pick<Ui, 'focus' | 'attached' | 'prompting'>): string | null => (holdingKeys(ui) || ui.prompting === true ? null : ui.attached);

/** The region that has the keys, for the accent border (2026-10-05): the pane showing the terminal you hold — a room's
 *  tab opens with its focus on the dock, which wore the accent while the CLI had every key — else the tab's focus. */
export const keysAt = (ui: Pick<Ui, 'focus' | 'attached' | 'cockpit'>): string => {
  const tab = tabOf(ui.cockpit);
  if (!holdingKeys(ui)) return tab.focused;
  return panesIn(tab.tree).find((id) => tab.panes[id]?.subject === ui.attached) ?? tab.focused;
};

/** Who the bar speaks of: the Briefy conversation on its own tab, otherwise the terminal whose keys you hold
 *  — whatever pane is focused — else the worker in front of
 *  you; `held` says it is the first, and the bar then names no dial (its CLI has modes of its own). One reading, for
 *  the session and for a frame fixture alike (R7), so a bar cannot disagree with its own frame. */
export const barSubject = (ui: Pick<Ui, 'focus' | 'attached' | 'cockpit' | 'selected'>): { readonly subject: string | null; readonly held: boolean } => {
  // The board selection persists across tabs; it is not the Briefy chat's model.
  if (ui.cockpit.front) return { subject: null, held: false };
  const held = holdingKeys(ui);
  return { subject: held ? ui.attached : workerOfTab(ui.cockpit) ?? workerInFront(ui.cockpit, ui.selected), held };
};

/** A turn takes the keys back and lets go of whatever worker your lines were addressed to. **It does not move the
 *  selection** (§7): in the cockpit that threw you off the worker you were looking at on every command answer. The
 *  daemon's own news (`event` turns) is nobody typing, and moves nothing. **Nor does any turn take a terminal whose
 *  keys you hold**: the daemon tells every client of the repo, so a line typed in another window or on the phone threw
 *  you out of your room mid-word, and without the detach that tells the room you left (the review, 2026-10-01). Nor
 *  while Briefy's line or a card you opened is up over a room: it would forget the CLI the keys go back to. */
export const takesKeys = (e: Stamped, ui: Pick<Ui, 'focus' | 'attached' | 'prompting' | 'keysBack'>): boolean => e.type === 'turn.started' && e.kind !== 'event' && !holdingKeys(ui) && ui.prompting !== true && (ui.keysBack ?? null) === null;

/** A room's row line says its agent rests when its head word does (`core/words.ts roomHead`): its turn ended, it asks
 *  you something, its CLI is closed, or it shows its own login screen. */
const RESTS: ReadonlySet<string> = new Set(['idle', 'needs you', CLOSED_ROW, SIGNED_OUT_ROW]);

/** At a breakpoint: the agent in the terminal you hold rests, or you have not typed for `UI.breakpointMs`. */
export const atBreakpoint = (o: { readonly now: number; readonly typedAt: number; readonly room: { readonly lastAction: string } | null }): boolean => {
  if (o.room !== null && RESTS.has(roomHead(o.room.lastAction))) return true;
  // Typing lately, the breakpoint comes by the clock alone: its frame is asked for (task 496).
  if (o.now - o.typedAt < UI.breakpointMs) ageDue(o.typedAt + UI.breakpointMs);
  return o.now - o.typedAt >= UI.breakpointMs;
};
