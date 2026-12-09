// `/checks` as a surface (pass 4 §2): what this repo declares as its gate, what briefy can see without being
// told, and the one action worth offering — writing the second into the first.
//
// **Why both halves are drawn.** `declaredChecks` answers with one or the other: a repo with `.briefy.json`
// never reaches the detector, so nothing in the product has ever shown a developer that their declaration is
// missing the test script briefy can plainly see. That is the whole question `/checks` is asked — "is the gate
// that judges my work the gate I think it is" — and it cannot be answered by a list with one column.
import { c, p, row, type Row, type Screen } from '../paint/model.js';
import { GLYPHS, keysFooter, RIGHT, type Hint } from './parts.js';
import { build, padEnd } from '../paint/lay.js';
import { wrapRuns } from './wrap.js';

const NAME_AT = 16;
const BODY = 2;

/** One check: the name the row wears and the command it runs. */
type Check = { readonly name: string; readonly run: string };

export type ChecksView = {
  /** Where the declaration would be — `.briefy.json` under the repo, named so the developer can go and read it. */
  readonly path: string;
  /** What the file says, and how it was read: `declared` · `detected` · `none` · `malformed` — the contract's
   *  own four words, not a second vocabulary (R7). */
  readonly source: string;
  readonly note: string;
  readonly declared: readonly Check[];
  /** What briefy finds by looking: a `test` script, a Makefile target, a manifest it knows. */
  readonly detected: readonly Check[];
  /** How heavy a worker this repo asks for (P16) — it lives in the same file, so it is read on the same screen. */
  readonly policy: string;
  readonly keys: readonly Hint[];
};

const checkRow = (k: Check, mark: string, ink: 'ok' | 't4'): Row =>
  build('sink').pad(BODY).put(ink, mark).put('plain', ' ').put('t1', `${k.name}: `).put('t3', k.run).row();

const heading = (text: string, said: string): readonly Row[] => [row('base', [p(' ')]), row('base', [p(' '), c('t3', text), p('  '), c('t4', said)])];

/** What is detected but not declared — the one comparison this screen exists to make. A gate is only a gate if
 *  it runs, and a check briefy found that the declaration does not name will never run against a worker's work.
 *
 *  **By name, not by command.** The detector writes `npm run -s test` and a developer writes `npm test`; they
 *  are the same check and comparing the strings said "2 not declared" about a repo that had declared both
 *  (found by opening it on a real repo, R27). A name is what a check is *called*, and it is what the row and
 *  the verifier's own output both use. */
const same = (a: Check, b: Check): boolean => a.name === b.name || a.run === b.run;
const missing = (v: ChecksView): readonly Check[] => v.detected.filter((d) => !v.declared.some((k) => same(k, d)));

export const checksScreen = (v: ChecksView, width = RIGHT): Screen => {
  const gap = missing(v);
  return {
    id: 'S10',
    name: 'briefy — checks',
    rows: [
      build('raise').put('plain', ' ').put('accent', '/checks').put('plain', '  ').put('t1', v.path).endAt(width, 't3', v.source).row(),
      row('base', [p(' ')]),
      row('base', [p('  '), c(v.source === 'malformed' ? 'fail' : 't2', v.note)]),
      ...(v.declared.length === 0 ? [] : heading('declared — what a worker here is judged by', '')),
      ...v.declared.map((k) => checkRow(k, GLYPHS.check, 'ok')),
      ...(v.detected.length === 0 ? [] : heading('detected — what briefy can see without being told', gap.length === 0 ? 'all of it declared' : `${String(gap.length)} not declared`)),
      ...v.detected.map((k) => checkRow(k, gap.some((m) => same(m, k)) ? '·' : GLYPHS.check, gap.some((m) => same(m, k)) ? 't4' : 'ok')),
      ...(v.policy === '' ? [] : [row('base', [p(' ')]), row('base', [p('  '), c('t3', padEnd('worker', NAME_AT - BODY)), c('t2', v.policy)])]),
      // Who closes the gap. A declaration of none is briefy's own note and the next task fills it in (row 15); a
      // declaration with a check in it is the developer's answer, and only their hand adds to it.
      ...(gap.length === 0 || v.source !== 'declared' ? [] : [row('base', [p(' ')]), row('base', [p('  '), c('t3', v.declared.length === 0 ? 'declared none — the next task declares these, `/checks write` does it now' : 'your declaration names checks, so briefy leaves it — add these by hand')])]),
      ...keysFooter(v.keys),
    ].flatMap((r) => wrapRuns(r.cells, Math.max(1, width)).map((cells) => ({ ...r, cells }))),
  };
};
