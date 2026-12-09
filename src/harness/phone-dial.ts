// **A phone lowers a project's dial, never raises it** (the owner, 2026-11-25). A task held on an untested CLI said its
// way on was "run it attended: the dial below full-auto", and a phone had no dial: `/mode` stayed at the terminal since
// the security pass (2026-09-25), while the plan card's "Yes, and use auto mode", answered from the same phone, had set
// full-auto. Toward more asking is a phone's to choose, as `/effort` is; toward less — full-auto, or back up the ladder —
// stays the owner's at the machine, as `/effort fast` does. Below full-auto there is no shadow: the move lifts it too.
import { asProfile, type Profile } from './modes.js';

/** The dial from least to most asking. `plan` writes nothing at all, so it stands past `manual`. */
const ASKING: readonly Profile[] = ['full-auto', 'auto-edits', 'manual', 'plan'];

/** The positions a phone may move the dial to from `now`: itself and every one that asks more, never full-auto. */
const phoneMayDial = (now: Profile): readonly Profile[] => ASKING.slice(ASKING.indexOf(now)).filter((p) => p !== 'full-auto');

/** Why a phone may not set the dial to `word` from `now`, or null where it may: a bare `/mode` reads it, and a word
 *  that is no mode is the command's own to refuse. Where the dial is not known, nothing moves. Said in the words every
 *  refusal of a phone's opens with (`relay.ts notFromAPhone`), so a phone tells them apart as it always has. */
export const phoneDialRefusal = (word: string, now: Profile | null): string | null => {
  const wanted = asProfile(word);
  if (word === '' || wanted === null) return null;
  const may = now === null ? [] : phoneMayDial(now);
  if (may.includes(wanted)) return null;
  const from = now === null ? '' : ` It is at ${now}; from a phone it can go to ${may.join(' · ')}.`;
  return `/mode ${wanted} is not something a phone may do — a phone moves the dial only toward more asking; ${wanted} is set at your Mac.${from}`;
};
