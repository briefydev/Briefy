// `device.read()` (T22, D12 "one line or one table"): the screen in front, as its controls — one line an
// element, role and name and what a field holds, no refs, `READ_LINES` at most and the count of the rest —
// under the app and the view. One tree read, no model: the numbers the gate holds it to are the tree's own.
import { ok, type Result } from '../core/result.js';
import { screenOf } from './facts.js';
import type { Platform } from './platform.js';
import { READ_LINES } from './protocol.js';
import { canAct, type Node } from './tree.js';

export type ScreenRead = { readonly app: string; readonly view: string; readonly lines: readonly string[] };

const said = (n: Node): string => `${n.role} "${n.name}"${n.value === undefined || n.value === '' ? '' : ` = "${n.value}"`}${n.checked === undefined ? '' : n.checked ? ' checked' : ' unchecked'}${n.disabled === true ? ' disabled' : ''}`;

/** The lines a screen is: what can be acted on, and what is only said; nothing nameless. */
const linesOf = (nodes: readonly Node[]): readonly string[] => nodes.filter((n) => n.role !== 'application' && (canAct(n) || (n.name !== '' && n.role !== 'group' && n.role !== 'other'))).map(said);

/** At most `READ_LINES`, the last one saying how many more there were. */
const folded = (lines: readonly string[]): readonly string[] => (lines.length <= READ_LINES ? lines : [...lines.slice(0, READ_LINES - 1), `… ${String(lines.length - (READ_LINES - 1))} more`]);

export const readScreen = async (p: Platform): Promise<Result<ScreenRead, string>> => {
  const nodes = await p.tree();
  if (!nodes.ok) return nodes;
  const screen = screenOf(nodes.value);
  return ok({ app: screen.app, view: screen.view, lines: folded(linesOf(nodes.value)) });
};
