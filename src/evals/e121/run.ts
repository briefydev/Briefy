// E121 — frames in the mirror (T38): the mirror read the top document only, so a card form, a login widget, an
// embedded editor in an `<iframe>` was an empty box to Briefy and a goal that had to type into one stopped with
// "nothing called …". Now every frame gets the scripts and its number; a ref carries its frame (`f3.e7`); a tab's
// tree is the top's rows with each frame's under its iframe's line, indented, boxes moved to the page's, an
// unreachable frame `(closed)`; the words are every frame's; a program runs in the frames its refs name, one
// call of the hands; a frame's refs go stale with that frame's own route.
//
// Gated on both backends (T11): the real extension in a throwaway Chrome, paired the way a person pairs it, and
// the daemon's own Chrome with no extension at all — where a cross-site frame is a target of its own, attached
// as it appears. The planner and the validator are scripts; what the mirror, the hands and the driver do with
// them is what is gated. E98's own cases are E98's and E104's, run beside this.
import { onStand } from '../browser-stand.js';
import { OK_COLUMN, runEval, type Checks } from '../kit.js';
import { onOwnChrome } from '../own-stand.js';
import { e121Cases } from './cases.js';
import { RESOLVER, serveFramed } from './pages.js';

const CASE_COUNT = 6;

await runEval<Checks>({
  id: 'e121',
  casesPath: 'src/evals/sets/e121.jsonl',
  defaultLimit: CASE_COUNT,
  columns: [OK_COLUMN, { key: 'checks', label: 'checks held', align: 'right' }],
  footer: 'gate: a framed page read as one tree and one text — the frames\' rows under their iframes, refs carrying their frame, stable across looks, a dead frame (closed) · a program across frames in one call of the hands · the goal types into one frame and reads another on one planner turn, and replays on the kept flow with none — on both backends',
  run: async () => [...(await onStand('e121', serveFramed, e121Cases, { args: RESOLVER })), ...(await onOwnChrome('e121', serveFramed, e121Cases, { args: RESOLVER }))],
});
