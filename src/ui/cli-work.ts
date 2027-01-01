// The chat CLI's background work as this client holds it (`chat.work`).
import type { CliTask } from '../core/chat-work.js';
import type { Stamped } from '../core/events.js';

/** As the daemon last said it, and as the workers panel shows it: that stands still while a turn is open, whose own rows say
 *  what runs, and takes the newest list once none is. */
export type CliWork = { readonly heard: readonly CliTask[]; readonly shown: readonly CliTask[] };

export const heldWork = (work: readonly CliTask[] | undefined): CliWork => (work === undefined ? { heard: [], shown: [] } : { heard: work, shown: work });

/** The screen after `e`: the list it says kept, and shown at once where no turn is open. */
export const workHeard = <S extends { readonly busy: boolean; readonly work: CliWork }>(s: S, e: Stamped): S => {
  const heard = e.type === 'chat.work' ? e.tasks : s.work.heard;
  const shown = s.busy ? s.work.shown : heard;
  return heard === s.work.heard && shown === s.work.shown ? s : { ...s, work: { heard, shown } };
};
