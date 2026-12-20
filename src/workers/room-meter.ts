// **What a room's CLI says it has left, watched** (task row 115): its context and its plan's windows, read where the CLI
// itself writes them (`core/meter.ts`). Each CLI names its source: a file it writes whenever its numbers move, which is
// watched, and failing that a reading taken each time one of its hooks speaks — a turn's end always among them. A
// reading is told only when it differs from the last one told, and the model it names goes to the choice watch
// (`room-chosen.ts`), which already tells a model once.
import { newestLimits, sameMeter, type Meter } from '../core/meter.js';
import { onWritten, stamp } from './room-chosen.js';
import type { Chosen } from './room-cli.js';

/** What the CLI says now: its numbers (null before it has said any) and the model and effort it names, if it does. */
export type MeterReading = { readonly meter: Meter | null; readonly chosen: Chosen };

/** Where a CLI says it: `read` takes a reading; `file` is the file it writes them to, where there is one to watch. */
export type MeterSource = { readonly read: () => MeterReading; readonly file?: string };

/** `look`: take a reading now (a hook spoke). */
export type MeterWatch = { readonly look: () => void; readonly close: () => void };

const NONE: MeterWatch = { look: () => undefined, close: () => undefined };

/** Whether the file is still as it was when the watch began: the program before this one's numbers, left where this one
 *  writes (a reopen, a switch). Told by the file's own stat, never against our clock: a file's time is the filesystem's,
 *  which on Linux lags the process clock by up to a tick, so a write just after the start read as one before it. */
const leftBefore = (file: string | undefined, left: string): boolean => file !== undefined && left !== '' && stamp(file) === left;

/** The source, watched until closed. No reading is taken before the CLI's first hook: the room is not filed until its
 *  CLI has started, and a reading told before then would reach no worker and never be told again. */
export const watchMeter = (source: MeterSource | undefined, heard: { readonly meter: (m: Meter) => void; readonly chosen: (c: Chosen) => void }): MeterWatch => {
  if (source === undefined) return NONE;
  const left = source.file === undefined ? '' : stamp(source.file);
  let last: Meter | null = null;
  const look = (): void => {
    if (leftBefore(source.file, left)) return;
    const reading = source.read();
    heard.chosen(reading.chosen);
    if (reading.meter === null) return;
    const meter = retainWindows(last, reading.meter);
    if (sameMeter(meter, last)) return;
    last = meter;
    heard.meter(meter);
  };
  return { look, close: source.file === undefined ? (): void => undefined : onWritten(source.file, look) };
};

/** Only the same room connection retains omitted windows; context always comes from the new reading. */
const retainWindows = (last: Meter | null, next: Meter): Meter =>
  last === null || last.billing !== next.billing || last.allowanceScope !== next.allowanceScope
    ? next
    : { ...next, limits: [...newestLimits([last, next])] };
