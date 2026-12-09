// E147 — Briefy's group (2026-09-24): Briefy's tabs in one collapsed "Briefy" group in the person's window, no
// window of their own; a tab to be sized moved out first; a watched goal opens the group; the background tab as
// fast as a tab in front. Gated on the real extension in a throwaway Chrome against E98's list app.
import { serveApp } from '../app-fixture.js';
import { onStand } from '../browser-stand.js';
import { E98_APP } from '../e98/pages.js';
import { OK_COLUMN, runEval, type Checks } from '../kit.js';
import { e147Cases } from './cases.js';

const CASE_COUNT = 4;

await runEval<Checks>({
  id: 'e147',
  casesPath: 'src/evals/sets/e147.jsonl',
  defaultLimit: CASE_COUNT,
  columns: [OK_COLUMN, { key: 'checks', label: 'checks held', align: 'right' }],
  footer: 'gate: two callers in one folded Briefy group, no window made, the person\'s front tab kept, the group gone with its last tab · a sized tab moved out, the person\'s window unchanged · a watched goal opens the group · the background tab\'s six acts within 1.5× + 250 ms of a tab in front',
  run: () => onStand('e147', () => serveApp(E98_APP), e147Cases),
});
