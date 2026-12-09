// **A worker's pane pages back through its whole run** (g120's client half, the owner's #1439). A pane holds a window of
// the timeline, `WORKER.scrollbackRows` rows of it. Scrolled to the window's top, the window steps half its height up the
// run: through what the client has already read, then through a page the store reads before the oldest event it holds
// (`task.timeline` with `before`) — one ask at a time, and none once the store said there is nothing older. Scrolled
// back down to the window's foot it steps down, and at the live end it follows what arrives again. Each step keeps the
// row you were reading where it was on the screen, and leaves the anchor that follows rows arriving below a scrolled
// pane (`anchor.ts`) reading none arriving. Only the pane draws the stretch paged to (`Watched.pages`): the timeline
// goes on following the worker under it, so the live line and the sidebar still say what it is doing.
import { WORKER } from '../core/budgets.js';
import type { Stamped } from '../core/events.js';
import type { Client } from '../ui/client.js';
import { shownBack, tabOf, type Cockpit, type PaneRoom } from '../ui/cockpit-tree.js';
import { foldOf, pagedTo, steppedFrom, unpaged, type Seen, type Watched } from '../ui/screens/live-worker.js';
import { clampBack } from '../ui/screens/scroll.js';

/** A task's events as the client read and heard them, oldest first — the first is the next page's `before` — and
 *  whether a page is being read, the store has said there is nothing older, or the newest were let go. */
export type Window = { raw: Stamped[]; out: boolean; first: boolean; cut: boolean };

type Reads = { readonly attached_seq: number; readonly ui: { readonly cockpit: Cockpit }; readonly watched: Watched };
export type PageDeps = {
  readonly client: Pick<Client, 'call'>;
  readonly state: () => Reads;
  readonly setWatched: (w: Watched) => void;
  readonly changed: () => void;
  /** Each pane's room were the timelines `w` (`cockpit-live.ts paneRoomsOf`): where a step leaves the row you read. */
  readonly rooms: (w: Watched) => PaneRoom;
  readonly patch: (p: { readonly cockpit: Cockpit }) => void;
  /** The latest read again into a fresh window: the live end of one whose newest events were let go. */
  readonly latest: (taskId: string) => void;
  readonly eventsOf: (raw: readonly unknown[]) => readonly Stamped[];
};

/** One read of a task's stored timeline: what came back, or null for no answer — a daemon older than the call, an answer
 *  that is not a list (read as an empty store, it would leave the timeline only what arrived meanwhile), or one for an
 *  attachment the session has since left, which reads its own. */
export const readTimeline = async (d: Pick<PageDeps, 'client' | 'state'>, params: { readonly taskId: string; readonly before?: number }, seq: number): Promise<readonly unknown[] | null> => {
  const r = await d.client.call('task.timeline', params);
  return r.ok && Array.isArray(r.value) && d.state().attached_seq === seq ? r.value : null;
};

/** Events a window holds at most: following the live end its oldest go, paged back its newest. */
const PAGES_KEPT = 4;
const RAW_KEPT = WORKER.timelineEvents * PAGES_KEPT;

/** A live event into its task's window: past the cap, a window paged back lets its newest go, not the oldest its stretch
 *  is counted from, and is read again at the live end. */
export const heard = (win: Window, e: Stamped, o: { readonly paged: boolean }): void => {
  if (win.cut) return;
  win.raw.push(e);
  if (win.raw.length <= RAW_KEPT) return;
  if (o.paged) {
    win.raw.pop();
    win.cut = true;
    return;
  }
  win.raw.splice(0, win.raw.length - RAW_KEPT);
  win.first = false;
};

type Room = PaneRoom[string];
type Pane = { readonly pane: string; readonly taskId: string; readonly back: number; readonly win: Window };
const stillOn = (st: Reads, p: Pane, tab: string): boolean => {
  const shown = tabOf(st.ui.cockpit);
  const pane = shown.panes[p.pane];
  return shown.id === tab && pane?.subject === p.taskId && pane.back === p.back;
};
/** A step: the whole timeline it cuts the window from, where the window starts (null: the live end), and the call of the
 *  window that keeps its place on the screen — the top one going up, the bottom one going down. */
type Step = { readonly whole: readonly Seen[]; readonly to: number | null; readonly keep: number; readonly way: 'up' | 'down' };

/** The panes that may step: on a task with a window not being read, scrolled back or paged. */
const candidates = (st: Reads, windows: ReadonlyMap<string, Window>): readonly Pane[] =>
  Object.entries(tabOf(st.ui.cockpit).panes).flatMap(([pane, at]) => {
    const taskId = at.subject;
    const win = taskId === null ? undefined : windows.get(taskId);
    if (taskId === null || win === undefined || win.out) return [];
    return at.back > 0 || st.watched.pages?.[taskId] !== undefined ? [{ pane, taskId, back: at.back, win }] : [];
  });

export const pager = (d: PageDeps, windows: ReadonlyMap<string, Window>): (() => void) => {
  const total = (w: Watched, p: Pane, calls: readonly Seen[]): number => d.rooms({ ...w, pages: { ...w.pages, [p.taskId]: { from: 0, calls, retired: 0 } } })[p.pane]?.total ?? 0;
  /** Where the pane is put back to: the kept call where it was on the screen — its top going up, its foot going down. */
  const targetOf = (p: Pane, o: Step, at: { readonly next: Watched; readonly was: Room; readonly now: Room }): number => {
    const held = (at.next.pages?.[p.taskId]?.calls ?? at.next.calls[p.taskId] ?? []).length;
    const start = o.to ?? Math.max(0, o.whole.length - held);
    // Rows between the kept call and the window's edge, both drawn the same way so the head and foot rows cancel.
    const kept = total(at.next, p, o.whole.slice(o.keep, o.keep + 1));
    if (o.way === 'down') return total(at.next, p, o.whole.slice(o.keep, start + held)) - kept + p.back;
    const top = Math.max(0, at.was.total - at.was.shown - p.back);
    return at.now.total - at.now.shown - (top + total(at.next, p, o.whole.slice(start, o.keep + 1)) - kept);
  };
  /** The window cut where the step says, and the pane moved by what came in on the far side of the call it keeps. */
  const moveTo = (p: Pane, o: Step): void => {
    const st = d.state();
    const was = d.rooms(st.watched)[p.pane];
    if (was === undefined) return;
    const gone = (w: Watched): number => w.pages?.[p.taskId]?.retired ?? w.retired[p.taskId] ?? 0;
    const grown = was.total + gone(st.watched);
    const next = o.to === null ? unpaged(st.watched, p.taskId) : pagedTo(st.watched, p.taskId, { whole: o.whole, from: o.to, retired: 0 });
    const now = d.rooms(next)[p.pane] ?? was;
    const target = targetOf(p, o, { next, was, now });
    // The anchor reads a pane's drawn rows and its retired ones together: kept level, it reads no rows arriving.
    const paged = o.to === null ? next : pagedTo(next, p.taskId, { whole: o.whole, from: o.to, retired: Math.max(0, grown - now.total) });
    const over = Math.max(0, now.total + gone(paged) - grown);
    d.setWatched(paged);
    d.patch({ cockpit: shownBack(st.ui.cockpit, p.pane, o.to === null ? target - over : Math.max(1, target - over), now) });
    d.changed();
  };
  /** The page before the oldest event the window holds, read into it, and the window stepped up into the page. */
  const older = (p: Pane, from: number): void => {
    const before = p.win.raw[0]?.seq;
    if (before === undefined) return;
    const seq = d.state().attached_seq;
    const tab = tabOf(d.state().ui.cockpit).id;
    p.win.out = true;
    void readTimeline(d, { taskId: p.taskId, before }, seq).then((read) => {
      p.win.out = false;
      const now = d.state();
      if (read === null || now.attached_seq !== seq || windows.get(p.taskId) !== p.win
        || !stillOn(now, p, tab)) return;
      p.win.first = read.length < WORKER.timelineEvents;
      const page = d.eventsOf(read);
      if (page.length === 0) return;
      const was = foldOf(p.win.raw, p.taskId).length;
      p.win.raw = [...page, ...p.win.raw];
      const at = from + foldOf(p.win.raw, p.taskId).length - was;
      if (p.win.raw.length > RAW_KEPT) {
        p.win.raw.length = RAW_KEPT;
        p.win.cut = true;
      }
      const whole = foldOf(p.win.raw, p.taskId);
      moveTo(p, { whole, to: steppedFrom(whole, at, 'up') ?? 0, keep: at, way: 'up' });
    });
  };
  const up = (p: Pane): void => {
    const read = readAbove(d.state().watched, p);
    const to = read === null ? 0 : (steppedFrom(read.whole, read.at, 'up') ?? 0);
    if (read !== null && to < read.at) moveTo(p, { whole: read.whole, to, keep: read.at, way: 'up' });
    else if (!p.win.first) older(p, read?.at ?? 0);
  };
  const down = (p: Pane, from: number): void => {
    const whole = foldOf(p.win.raw, p.taskId);
    const end = from + (d.state().watched.pages?.[p.taskId]?.calls.length ?? 0);
    const to = steppedFrom(whole, from, 'down');
    moveTo(p, { whole, to, keep: Math.max(0, end - 1), way: 'down' });
    if (to === null && p.win.cut) d.latest(p.taskId);
  };
  return () => {
    const st = d.state();
    const panes = candidates(st, windows);
    if (panes.length === 0) return;
    const rooms = d.rooms(st.watched);
    // One step a frame: a step changes the state the next pane would be read against.
    const p = panes.find((c) => (st.watched.pages?.[c.taskId] !== undefined && c.back === 0) || atTop(c.back, rooms[c.pane]));
    const from = p === undefined ? undefined : st.watched.pages?.[p.taskId]?.from;
    if (p === undefined) return;
    if (from !== undefined && p.back === 0) down(p, from);
    else up(p);
  };
};

/** A pane scrolled back to the top of what it holds. */
const atTop = (back: number, room: PaneRoom[string] | undefined): boolean => room !== undefined && back > 0 && back >= clampBack(Infinity, room);

/** The whole timeline read so far and where the window starts in it; null where nothing read is above the window — one
 *  paged to its top, or one at the live end that let none go. */
const readAbove = (w: Watched, p: Pane): { readonly whole: readonly Seen[]; readonly at: number } | null => {
  const paged = w.pages?.[p.taskId]?.from;
  if (paged === 0 || (paged === undefined && (w.retired[p.taskId] ?? 0) === 0)) return null;
  const whole = foldOf(p.win.raw, p.taskId);
  return { whole, at: paged ?? Math.max(0, whole.length - (w.calls[p.taskId]?.length ?? 0)) };
};
