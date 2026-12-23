// The worker pane and board peek read the same held terminal or headless stream, without fetching.
import { closedRoom } from '../tree.js';
import { commandReadRows } from './command-read.js';
import { c, type Cell, type Ink } from '../paint/model.js';
import type { FrameInput } from './frame.js';
import { ownPane } from './cockpit-own.js';
import { vendorView, type VendorView } from './vendor-pictures.js';

export const screenOf = (f: FrameInput, subject: string | null): FrameInput['extra']['screens'][string] | null =>
  (subject === null ? undefined : f.extra.screens[subject]) ?? null;

type Source = ({ readonly vendor: FrameInput['extra']['screens'][string] } & VendorView) | (Pick<ReturnType<typeof ownPane>, 'own'> & Partial<ReturnType<typeof ownPane>>);

/** A closed room: what its CLI left on its screen, then why it closed. The empty rows under a CLI that died as it started
 *  go, or a pane shorter than that screen shows them alone. */
const closedView = (view: VendorView, why: string, to: number): VendorView => {
  const end = view.lines.findLastIndex((line) => line.some((cell) => cell.text.trim() !== '')) + 1;
  const said = [...(end === 0 ? [] : [[]]), ...commandReadRows(why, to)];
  return { ...view, lines: [...view.lines.slice(0, end), ...said], pictures: [...view.pictures.slice(0, end), ...said.map(() => null)] };
};
const whyClosed = (f: FrameInput, subject: string | null): string | null => {
  const room = subject === null ? undefined : f.live.tree.tasks[subject];
  return room !== undefined && closedRoom(room) ? room.lastAction : null;
};

/** Select the held source before laying it out; room queries and drawing share this choice. */
export const sourceOf = (f: FrameInput, subject: string | null, to: number, o: { readonly focused: boolean; readonly pane?: string; readonly hue?: Ink; readonly room?: number } = { focused: false }): Source => {
  const screen = screenOf(f, subject);
  const why = whyClosed(f, subject);
  if (screen !== null) { const view = vendorView(screen, f.images); return { vendor: screen, ...(why === null ? view : closedView(view, why, to)) }; }
  if (why !== null) return { own: commandReadRows(why, to) };
  if (subject !== null) return ownPane(f, subject, { to, focused: o.focused, ...(o.pane === undefined ? {} : { pane: o.pane }), ...(o.hue === undefined ? {} : { hue: o.hue }), room: o.room });
  return { own: [[c('t4', 'no worker on this pane — pick one in the crew')]] };
};

export const linesOf = (source: Source): readonly (readonly Cell[])[] => ('vendor' in source ? source.lines : source.own);
