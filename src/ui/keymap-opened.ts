// The keys of the three surfaces a command opens (pass 4 §2). Answered **before** the scrolling-dialog keys,
// because two of the three have a list in them and a list walks with `↑↓` — a modal that scrolled instead would
// be a list you cannot choose a row of.
//
// Every key here is spelled from `keys.ts KEY`, which is the one owner (R7, P2): a surface whose footer says
// `d` and whose router answers `x` is two answers to "which key?".
import { KEY } from './keys.js';
import { rowAt } from './screens/memory-screen.js';
import { barred, isOpened } from './screens/opened.js';
import { memoryAction } from './memory-action.js';
import { memoryRef } from '../memory/rules.js';
import type { Command, KeyContext, Ui } from './keymap.js';
import { searchAfterSlash } from './picker-search.js';

const patch = (p: Partial<Ui>): Command => ({ type: 'patch', patch: p });
const line = (text: string): Command => ({ type: 'line', text });

/** The list walks, and the bar is kept inside it by the screen that draws it — a list that shrinks under the bar
 *  (a memory you just forgot) must not leave the bar pointing past the end (`memory-screen.ts rowAt`). */
const walk = (c: KeyContext, at: number, last: number): Command[] | null => {
  if (c.key.upArrow) return [patch({ surface: { ...(c.ui.surface ?? { kind: 'memory', arg: '' }), at: Math.max(0, at - 1), scrolling: false }, modalScroll: 0 })];
  return c.key.downArrow ? [patch({ surface: { ...(c.ui.surface ?? { kind: 'memory', arg: '' }), at: Math.min(last, at + 1), scrolling: false }, modalScroll: 0 })] : null;
};

/** `d` retires the memory the bar is on, or revokes the grant; `w` opens `/why` on the memory. Each `d` is said
 *  when the daemon answers, and that line is what makes the open list **read again** (`surface-effect.ts`), so the
 *  list the developer is looking at is the list as it now is: a row that has been forgotten but is still drawn is a
 *  list lying about what briefy knows. A revoke answers with no words of its own, so it is given its line here. */
/** What `d` and `w` do to the row the bar is on. `/why` takes what it is about, and the id is the one thing
 *  about a memory that cannot be ambiguous. */
const memorySearch = (c: KeyContext, surface: NonNullable<Ui['surface']>): Command[] | null => {
  const filter = surface.filter ?? '';
  if (surface.searching === true) {
    if (c.key.return) return [patch({ surface: { ...surface, searching: false } })];
    if (c.key.backspace || c.key.delete) return [patch({ surface: { ...surface, filter: filter.slice(0, -1), at: 0 } })];
    if (c.input !== '' && !c.key.ctrl && !c.key.meta) return [patch({ surface: { ...surface, filter: `${filter}${c.input}`, at: 0 } })];
  }
  const search = searchAfterSlash(c);
  return search === null ? null : [patch({ surface: { ...surface, searching: true, filter: `${filter}${search}`, at: 0 } })];
};

const memoryKey = (c: KeyContext): Command[] | null => {
  const view = c.ui.screen === null ? null : barred(c.ui.screen, c.ui.surface);
  if (!isOpened(view) || view.kind !== 'memory') return null;
  const surface = c.ui.surface ?? { kind: 'memory' as const, arg: '', at: 0 };
  const searched = memorySearch(c, surface);
  if (searched !== null) return searched;
  // Held inside the list: a `↓` past the end counted on unseen, and every `↑` after it walked nothing back.
  const last = Math.max(0, view.memory.kept.length + view.memory.grants.length - 1);
  const at = Math.min(last, c.ui.surface?.at ?? 0);
  const walked = walk(c, at, last);
  if (walked !== null) return walked;
  return memoryRowKey(c, { ...view.memory, at });
};

const memoryRowKey = (c: KeyContext, memory: Parameters<typeof rowAt>[0]): Command[] | null => {
  const row = rowAt(memory);
  if (row === null) return null;
  if (c.input === KEY.forget) return memoryAction(c, memory, row);
  return c.input === KEY.why && row.kind === 'memory' ? [patch({ memoryReturn: { screen: c.ui.screen ?? { kind: 'memory', memory }, surface: c.ui.surface }, screen: null, surface: null }), line(`/why ${memoryRef(row.id)}`)] : null;
};

/** `d` on a report is its diff — the same client act `/diff` is (`derive.ts openDiff`), so the pane opens and
 *  the modal goes; `m` is the merge, which is a turn and becomes a toast in step 2 — only where the footer offers it
 *  (`opened-wire.ts reportKeys`): a merged task's report has no merge to take. */
const reportKey = (c: KeyContext): Command[] | null => {
  const view = c.ui.screen;
  if (!isOpened(view) || view.kind !== 'report') return null;
  if (c.input === 'r') return [{ type: 'command-ui', action: { kind: 'read-view' } }];
  const id = view.report.id;
  if (id === '') return null;
  if (c.input === KEY.diff) return [patch({ screen: null, surface: null }), line(`/diff ${id}`)];
  return c.input === KEY.merge && view.report.keys.some((k) => k.key === KEY.merge) ? [patch({ screen: null, surface: null }), line(`/merge ${id}`)] : null;
};

/** `w` declares what was detected — the one action the checks surface offers, and the one that writes. The modal
 *  stays open and re-asks, so what was written is read back rather than taken on trust. */
const checksKey = (c: KeyContext): Command[] | null => {
  const view = c.ui.screen;
  if (!isOpened(view) || view.kind !== 'checks' || c.input !== KEY.write) return null;
  return [line('/checks write')];
};

/** The keys of an open command surface, or null when none is open or the key is not one of its own. */
export const openedKeys = (c: KeyContext): Command[] | null => {
  if (c.ui.surface === null || !isOpened(c.ui.screen)) return null;
  if (c.key.ctrl || c.key.meta) return null;
  return memoryKey(c) ?? reportKey(c) ?? checksKey(c);
};
