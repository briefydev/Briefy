// What `+`'s box says about the worker picked, said once for its two looks — the capsule (`capsule-modal.ts`) and the
// agents form and the switch (`new-form-modal.ts`): the line while a CLI opens, why one signs in or wants a key, the page
// that makes that key, and what the empty line asks for. Split from `new-form-modal.ts` when the capsule came (R7).
import { c, type Cell } from '../paint/model.js';
import { inkOf } from '../theme.js';
import { SIGN_IN_SHORT } from '../../providers/logins.js';
import { askingKey, goingTo, planOn, TASK, wayOn, whyLines, type NewPick } from '../new-form.js';
import type { FrameInput } from './frame.js';

/** Before the daemon has listed the CLIs on this machine. */
export const READING = 'reading the agent CLIs on this machine…';
/** It listed none: nothing here can sign an agent in yet (task row 106 — seen live on a home with no login). Open again, the
 *  form asks the daemon anew (`engine/room-open.ts offered`), which finds a CLI installed or signed in since: no restart. */
export const NONE_HERE = `no agent can start here yet — sign in with ${SIGN_IN_SHORT}, then open this again · \`briefy doctor\` says what it found`;

/** A key is drawn as dots, as `/room login`'s card echoes it. */
export const MASK = '•';

/** The branch a CLI's own copy is cut from: the one the repo row names. */
export const branchOf = (f: FrameInput): string => (f.repo[0] ?? '').split(' · ')[0] ?? '';

/** What the form says while a CLI opens: its sign-in first — its own login, or Briefy's OK on a plan (task row 111). */
export const openingLine = (pick: NewPick, name: string): string => {
  if (wayOn(pick) !== 'signs-in') return `opening ${name}…`;
  return `${planOn(pick) === undefined ? 'signing in to' : 'asking your OK for'} ${name}…`;
};

/** The one line of why, over a CLI that is not ready (sign in on the fly, 2026-10-05): its sign-in runs first, as you —
 *  its own login, or Briefy's OK on a plan of yours (task row 111) — once for every agent; or the key it runs on goes in
 *  the field above, once. */
export const wayLines = (pick: NewPick, name: string): readonly string[] => {
  const way = wayOn(pick);
  if (way === 'signs-in') return whyLines(name, planOn(pick));
  return way === 'key' ? [`${name} runs on a key here — paste it above once, every agent uses it after`] : [];
};

/** What to know before the key is made. Drawn last, so that a small window cuts it before the key's field or its page. */
export const noteLines = (pick: NewPick): readonly string[] => {
  const note = askingKey(pick) ? pick.offers.find((o) => o.id === pick.on)?.note : undefined;
  return note === undefined ? [] : [note];
};

/** **The page that makes the key this CLI asks for**, as a link (task row 107): its host and path shown, the whole
 *  address behind them — in the field's prompt it was cut at the line's end. Null where no key is asked for. */
export const makeCells = (pick: NewPick): readonly Cell[] | null => {
  const make = askingKey(pick) ? pick.offers.find((o) => o.id === pick.on)?.make : undefined;
  if (make === undefined) return null;
  const url = URL.canParse(make) ? new URL(make) : null;
  // A page named by its path (`ampcode.com → Settings → Security → Access token`) is said, not linked: it is no address (task row 125).
  if (url === null) return [c(inkOf('overlay1'), `make one: ${make}`)];
  return [c(inkOf('overlay1'), 'make one: '), { ...c(inkOf('accent'), `${url.host}${url.pathname} ↗`), link: make }];
};

/** What the key field asks for: the CLI's own words. */
export const keyAsks = (pick: NewPick): string => pick.offers.find((o) => o.id === pick.on)?.asks ?? 'its key';

/** What the empty line asks for: Briefy's task, a CLI's first message — or, for one that runs on a key, the key. */
export const placeholderOf = (pick: NewPick): string => {
  if (goingTo(pick) !== null) return '↵ goes back in';
  if (pick.on === TASK) return pick.agents === true ? '' : 'one line — what should be done';
  return askingKey(pick) ? keyAsks(pick) : 'first message (optional)';
};
