// The worker pane and board peek read the same held terminal or headless stream, without fetching.
import { c, type Cell, type Ink } from '../paint/model.js';
import type { FrameInput } from './frame.js';
import { ownPane } from './cockpit-own.js';
import { vendorView, type VendorView } from './vendor-pictures.js';

export const screenOf = (f: FrameInput, subject: string | null): FrameInput['extra']['screens'][string] | null =>
  (subject === null ? undefined : f.extra.screens[subject]) ?? null;

type Source = ({ readonly vendor: FrameInput['extra']['screens'][string] } & VendorView) | (Pick<ReturnType<typeof ownPane>, 'own'> & Partial<ReturnType<typeof ownPane>>);

/** Select the held source before laying it out; room queries and drawing share this choice. */
export const sourceOf = (f: FrameInput, subject: string | null, to: number, o: { readonly focused: boolean; readonly pane?: string; readonly hue?: Ink; readonly room?: number } = { focused: false }): Source => {
  const screen = screenOf(f, subject);
  if (screen !== null) return { vendor: screen, ...vendorView(screen, f.images) };
  if (subject !== null) return ownPane(f, subject, { to, focused: o.focused, ...(o.pane === undefined ? {} : { pane: o.pane }), ...(o.hue === undefined ? {} : { hue: o.hue }), room: o.room });
  return { own: [[c('t4', 'no worker on this pane — pick one in the crew')]] };
};

export const linesOf = (source: Source): readonly (readonly Cell[])[] => ('vendor' in source ? source.lines : source.own);
