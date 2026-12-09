// **What Briefy checked, under the turn's end** (`turn.done` `receipt`, `harness/turn-checked.ts`): one dim line in the
// reference CLI's `⎿` shape, cut at a word to the pane — drawn under a quick turn too, which has no end line of its own:
// a turn that made something says what was checked.
import { clipWords } from '../paint/lay.js';
import { c, row, type Row } from '../paint/model.js';

const LEAD = '  ⎿ ';

export const receiptRow = (receipt: string, width: number): Row => row('base', [c('t3', clipWords(`${LEAD}${receipt}`, width))]);
