// E150 — the browser's own hands (2026-09-24, "it should be able to do anything"): a CV into a picker whose input
// is hidden, files dropped, text and an image pasted, a stroke drawn, a card carried by HTML drag, a right-click, a
// double-click, the wheel, real keys and code in the page — each made by the daemon on the tab's debugger and read
// back from what the page itself heard. Gated on both backends: the real extension in a throwaway Chrome, and the
// daemon's own Chrome.
import { onStand } from '../browser-stand.js';
import { onOwnChrome } from '../own-stand.js';
import { OK_COLUMN, runEval, type Checks } from '../kit.js';
import { e150Cases } from './cases.js';
import { serveFixture } from './pages.js';

const CASE_COUNT = 5;

await runEval<Checks>({
  id: 'e150',
  casesPath: 'src/evals/sets/e150.jsonl',
  defaultLimit: CASE_COUNT,
  columns: [OK_COLUMN, { key: 'checks', label: 'checks held', align: 'right' }],
  footer: 'gate: a CV into a hidden picker, a drop, a paste of text and an image · a stroke with the button held, an HTML drag, a right-click, a double-click, the wheel · real keys and code in the page — every event a person\'s',
  run: async () => [...(await onStand('e150', serveFixture, e150Cases)), ...(await onOwnChrome('e150', serveFixture, e150Cases))],
});
