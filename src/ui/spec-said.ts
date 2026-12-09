// A worker's spec lines, as a person reads them. A worker opens its work by writing its spec in the one spelling the
// harness parses back (`harness/spec.ts earsLine`): `Accept: WHEN <something happens>, THE SYSTEM SHALL <what it does>`.
// Those were the first words on its pane, on the chat's card and on the crew's row (2026-11-27). The start card
// already says an accept line as `when <something happens>: <what it does>` (`start-card.ts`); a worker's own words
// say it the same way on every surface that draws them. What is kept and what the harness reads stay as written.
import { WHEN_DONE } from '../harness/spec.js';

/** A spec line's label — after `Spec:` where a sentence's line break was closed up (`tree.ts spoke`) — then its
 *  condition and the rest of it as far as it is written. */
const LINE = /^(\s*(?:Spec: )?(?:Accept|Omission): )WHEN(?: (.*))?$/su;
const SHALL = ', THE SYSTEM SHALL ';
/** The least of `SHALL` a line still being written is taken to end on: one comma is a comma. */
const SHALL_BEGUN = 3;

/** How much of the end of `text` is the start of `SHALL`, while the line is still being written; 0 where none is. */
const shallBegun = (text: string): number => {
  for (let n = SHALL.length - 1; n >= SHALL_BEGUN; n -= 1) if (text.endsWith(SHALL.slice(0, n))) return n;
  return 0;
};

const lineSaid = (line: string): string => {
  const [, lead, rest = ''] = LINE.exec(line) ?? [];
  if (lead === undefined) return line;
  const at = rest.indexOf(SHALL);
  // Still being written: its words so far, and none of the keyword that is coming — the line only ever grows.
  if (at < 0) return `${lead}when ${rest.slice(0, rest.length - shallBegun(rest))}`;
  const when = rest.slice(0, at);
  const shall = rest.slice(at + SHALL.length);
  return when === WHEN_DONE ? `${lead}${shall}` : `${lead}when ${when}: ${shall}`;
};

/** **A worker's words with its spec lines in plain words**: `Accept: when scripts/soak.sh runs: print 'step N of 12'`.
 *  Every other line as it is. */
export const specSaid = (text: string): string => (text.includes(': WHEN') ? text.split('\n').map(lineSaid).join('\n') : text);
