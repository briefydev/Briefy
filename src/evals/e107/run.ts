// E107 — the eyes (T6; D4 D5 D18): a page is read as a person sees it, so a picture is almost never needed;
// the app's own code names the icons it draws; a site that refuses a script's press is pressed for real; what
// is left nameless costs exactly one look, started while the planner thinks and never paid twice; and a
// person who wants no cloud can have the look answered on their own machine.
//
// Gated on both backends the daemon has (T11): the real extension in a throwaway Chrome, paired the way a
// person pairs it, and the daemon's own Chrome with no extension at all — the same five cases on each, since
// the tree, the names, the press and the look are the browser's, not the extension's. The planner, the
// validator and the eye are scripts here: the shape of their answers is the contract, and what the daemon
// does with them is what is gated.
import { onStand } from '../browser-stand.js';
import { OK_COLUMN, runEval, type Checks } from '../kit.js';
import { onOwnChrome } from '../own-stand.js';
import { e107Cases } from './cases.js';
import { serveFixture } from './pages.js';

const CASE_COUNT = 10;

await runEval<Checks>({
  id: 'e107',
  casesPath: 'src/evals/sets/e107.jsonl',
  defaultLimit: CASE_COUNT,
  columns: [OK_COLUMN, { key: 'checks', label: 'checks held', align: 'right' }],
  footer: 'gate: four goals by colour, place and neighbour on a page where no name tells anything apart, 0 looks · three nameless icons named by React, a test id and an icon class, 0 looks · a button that refuses a script press is pressed for real and the bar is gone after · one nameless icon costs one look of ≤ 400 image tokens, started before the planner answers, never paid twice · with a local eye on, no picture leaves the machine; /eye off leaves nothing behind',
  run: async () => [...(await onStand('e107', serveFixture, e107Cases)), ...(await onOwnChrome('e107', serveFixture, e107Cases))],
});
