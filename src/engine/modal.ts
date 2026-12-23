// The dialog that scrolls, and the two things the client has to do about it (§1, §6). Two dialogs carry a
// worker's own words — the permission card and the plan — and both are as long as what the worker asked, so
// both are windowed to the room the box came out at.
//
// **The clamp lives here and nowhere else.** The keymap and the wheel both ask for a step, in rows or in pages;
// only the frame knows how tall the box actually came out, so this is where the ask becomes a number. An
// unclamped `back` is §8's defect in the one region that is not a pane: the state sits far above what the box
// can show, and every notch back eats invisible surplus before the picture moves.
import { cockpitFrom } from '../ui/screens/cockpit-live.js';
import { modalRegion } from '../ui/screens/cockpit-dialog.js';
import type { Session } from './session.js';
// What the open dialog is **about**, not merely which kind it is: two `/why` reports in a row share a kind and
// carry no question, so a key of the kind alone left the second one opening at the row you had scrolled the
// first to (R20 review). `screens/opened.ts` owns that reading now, because it owns the union it reads (R7).
import { aboutOf } from '../ui/screens/opened.js';
import type { Ui } from '../ui/keymap.js';
import type { Modal } from '../ui/screens/cockpit.js';

export type ModalScroll = {
  /** The open dialog's content moves by `by`, in rows or in pages, held inside what the box can show. */
  readonly scroll: (by: number, unit: 'rows' | 'pages') => void;
  /** Called every settle: a dialog that scrolls goes back to its top when it becomes a **different** dialog. A
   *  second card opened at the row you had scrolled the first one to is a card whose first line nobody read. A card
   *  that becomes another one opens on its first answer too, however the one before it closed: Enter never takes an
   *  answer nobody chose. */
  readonly settle: () => void;
};

/** A page is what the box shows, less one — the row you were reading stays on screen, as in every pager. */
const pageIn = (shown: number): number => Math.max(1, shown - 1);

const usageAbout = (ui: Ui): string => {
  const usage = ui.usage ?? null;
  return usage === null ? '' : `usage:${usage.taskId ?? 'front'}:${String(usage.details === true)}`;
};

const scrollPicker = (s: Session, top: Modal, rows: number): void => {
  const picks = top.picks ?? [];
  const indexes = [...new Set(picks.filter((pick): pick is number => pick !== null))];
  const pick = picks[top.at ?? 0] ?? 0;
  s.patch({ pick: indexes[Math.max(0, Math.min(indexes.length - 1, indexes.indexOf(pick) + rows))] ?? -1 });
};

const scrollMenu = (s: Session, rows: number): void => {
  const popup = s.derived().popup;
  if (popup === null) return;
  const search = s.state().ui.search;
  const index = Math.max(0, Math.min(popup.items.length - 1, popup.index + rows));
  s.patch(search === null ? { menuIndex: index } : { search: { ...search, index } });
};
const HALF = 2;
type ScrollContent = { readonly top: Modal | undefined; readonly shown: number; readonly total: number; readonly rows: number };
const scrollContent = (s: Session, o: ScrollContent): void => {
  const ui = s.state().ui;
  const mid = Math.max(0, (o.top?.at ?? 0) - Math.floor(o.shown / HALF));
  const clamp = (start: number): number => Math.max(0, Math.min(Math.max(0, o.total - o.shown), start + o.rows));
  const form = ui.commandForm;
  if (o.top?.id === 'command' && form !== undefined && form !== null) {
    s.patch({ modalScroll: clamp(form.scrolling === true ? ui.modalScroll : mid), commandForm: { ...form, scrolling: true } });
    return;
  }
  const memory = memoryScroll(ui, o.top, clamp, mid);
  s.patch(memory ?? { modalScroll: clamp(ui.modalScroll) });
};

const memoryScroll = (ui: Ui, top: Modal | undefined, clamp: (start: number) => number, mid: number): Partial<Ui> | null => top?.id === 'view' && ui.surface?.kind === 'memory' ? { modalScroll: clamp(ui.surface.scrolling === true ? ui.modalScroll : mid), surface: { ...ui.surface, scrolling: true } } : null;

export const modalScroller = (s: Session): ModalScroll => {
  // What the top dialog that scrolls is about. The two that do are one field of state each, so this is read off
  // the state rather than by rebuilding the modal stack, which the frame already does once a frame.
  let about = '';
  let card = '';
  return {
    scroll: (by, unit) => {
      const st = s.state();
      const view = cockpitFrom(s.frame());
      const at = modalRegion(view, { cols: st.size.cols, rows: st.size.rows });
      if (at === null) return;
      const rows = unit === 'pages' ? by * pageIn(at.shown) : by;
      const top = view.modals?.at(-1);
      if (top?.id === 'menu') { scrollMenu(s, rows); return; }
      if (top?.id === 'picker') { scrollPicker(s, top, rows); return; }
      scrollContent(s, { top, shown: at.shown, total: at.total, rows });
    },
    settle: () => {
      const st = s.state();
      const asked = s.derived().question?.questionId ?? '';
      if (asked !== card) {
        card = asked;
        if (st.ui.choice !== 0) s.patch({ choice: 0 });
      }
      const key = `${asked}:${aboutOf(st.ui.screen)}:${usageAbout(st.ui)}`;
      if (key === about) return;
      about = key;
      if (st.ui.modalScroll !== 0) s.patch({ modalScroll: 0 });
    },
  };
};
