// The rows a fact about the work opens with: who and what, wrapped, never cut — and a refused command as it was written,
// its first lines with the rest folded (`run-fold.ts`).
import { DENIED } from '../forms.js';
import { wrapPlain } from '../markdown.js';
import { c, p, row, type Ink, type Row } from '../paint/model.js';
import type { Keyed } from '../state.js';
import { titledHead } from '../work-title.js';
import { counted, toolRows } from './parts.js';
import { foldedRun, runFoldId, type RunFold } from './run-fold.js';

type Pair = Extract<Keyed, { kind: 'pair' }>;
/** What the head needs of the conversation's drawing: `open` is a linear reading, `opened` a fold a press has opened. */
type HeadDraw = { readonly titled: (id: string) => string; readonly width: number; readonly open: boolean; readonly opened: (id: string) => boolean };

const DIM: Ink = 't3';
const INDENT = 2;

/** A pair is a tool's rows too: dim with the count bold, and red only where the fact is a failure. */
export const pairInk = (l: Pair): Ink => (l.ink === 'fail' ? 'fail' : DIM);

export const runFoldOf = (l: Pair, d: Pick<HeadDraw, 'open' | 'opened'>): RunFold => ({ id: runFoldId(l.key), open: d.opened(runFoldId(l.key)), linear: d.open });

const headOf = (l: Pair, d: HeadDraw, fact: string): readonly Row[] =>
  toolRows({ ink: pairInk(l), ...titledHead(l.verb, l.subject, { titled: d.titled, ink: DIM }), fact: fact === '' ? [] : counted(fact, DIM), to: d.width });

export const pairHead = (l: Pair, d: HeadDraw, fact: string): readonly Row[] => {
  if (l.run === undefined) return headOf(l, d, fact);
  const [first = '', ...rest] = l.run.trim().split('\n');
  const under = rest.flatMap((line) => wrapPlain(line, Math.max(1, d.width - INDENT)).map((t) => row('base', [p(' '.repeat(INDENT)), c(DIM, t.trimEnd())])));
  return foldedRun([...headOf({ ...l, subject: `${DENIED}${first}` }, d, fact), ...under], runFoldOf(l, d), { command: l.run, indent: INDENT });
};
