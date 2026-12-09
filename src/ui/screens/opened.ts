// The surfaces a **command** opens (pass 4 §2), beside the ones an event opens (`from-events.ts`). Two families,
// one slot: `ui.screen` is what the cockpit is showing over its panes, and `cockpit-event.ts` draws either.
//
// They are kept apart because they arrive differently and that difference matters. An event's view is built from
// the bus with no fetch behind it — the daemon said it, the client drew it. A command's view is *asked for*: the
// ask lives on `ui.surface` the moment you type the line, and the answer arrives one round trip later. That is
// the same two-part shape `ui.files` + `extra.files` already has, and it is what lets the modal open instantly
// and fill in, rather than the line appearing to do nothing until the socket answers.
import { checksScreen, type ChecksView } from './checks-screen.js';
import { memoryScreen, rowAt, type MemoryView } from './memory-screen.js';
import { reportScreen, type Report } from './report.js';
import { gateScreen, whyScreen } from './gate.js';
import { planScreen } from './plan.js';
import type { Screen } from '../paint/model.js';
import type { Hint } from './parts.js';
import type { ScreenView } from './from-events.js';
import type { Titles } from '../work-title.js';

/** What a command opened, once its answer is in. */
export type Opened = { readonly kind: 'report'; readonly report: Report } | { readonly kind: 'memory'; readonly memory: MemoryView } | { readonly kind: 'checks'; readonly checks: ChecksView };

/** Everything `ui.screen` may hold: an event's view, or a command's. */
export type Viewed = ScreenView | Opened;

/** The three commands that open one, and what each is about — `/report 3` is `{ kind: 'report', arg: '3' }`.
 *  `at` is the row the keys act on, which only the list has. */
export type Ask = { readonly kind: Opened['kind']; readonly arg: string; readonly at: number; readonly filter?: string; readonly searching?: boolean; readonly scrolling?: boolean };

/** The view as it is drawn: a memory list with its bar where the keys and the pointer left it (`ui.surface.at`).
 *  The daemon's answer comes with the bar on its first row, and nothing put the walk back on it — `↑↓` and a press
 *  moved a bar nobody saw, and `d` then forgot a row the bar was not drawn on (owner, 2026-10-07). One owner for
 *  the dialog, the reader and the pointer, because the pointer's map of rows moves with the bar's note line. */
export const barred = (v: Viewed, surface: Ask | null): Viewed => {
  if (v.kind !== 'memory' || surface?.kind !== 'memory') return v;
  const query = surface.filter?.toLowerCase() ?? '';
  const matches = (text: string): boolean => text.toLowerCase().includes(query);
  return { ...v, memory: { ...v.memory, at: surface.at, kept: v.memory.kept.filter((m) => matches(`${m.text} ${m.kind} ${m.source} ${m.note}`)), grants: v.memory.grants.filter((g) => matches(`${g.tool} ${g.target} ${g.state}`)) } };
};

/** Whether this view is a command's rather than an event's — what tells the key router which keys apply. */
const OPENED: ReadonlySet<string> = new Set<Opened['kind']>(['report', 'memory', 'checks']);
export const isOpened = (v: Viewed | null): v is Opened => v !== null && OPENED.has(v.kind);

/** The screen a view draws as — **one owner** (R7). Three surfaces read it: the cockpit's dialog, the reader's
 *  linear text, and `briefy screens`. Leaving any of them to map the kinds itself is how `/why` and the gate
 *  came to announce nothing at all in reader mode (R20 review, blocker). */
/** Which entry of the memory list each drawn row is, so a press walks the bar to the row under the pointer
 *  (M1). Empty for every other view: they hold no list, and their own actions are the chords on their footer. */
export const walkOf = (v: Viewed, width?: number): readonly (number | null)[] => (v.kind === 'memory' ? memoryScreen(v.memory, width).walk : []);

/** The chords a view's footer offers, which is what a press on that footer row means (M1). */
export const keysOf = (v: Viewed): readonly Hint[] => {
  if (v.kind === 'report') return [...v.report.keys, { key: 'r', label: 'reading tab' }];
  if (v.kind === 'memory') return v.memory.keys.map((k) => k.key === 'd' ? { ...k, label: rowAt(v.memory)?.kind === 'grant' ? 'revoke grant' : 'forget memory' } : k);
  if (v.kind === 'checks') return v.checks.keys;
  return v.kind === 'why' ? v.why.keys.map((k) => k.key === '/override' ? { key: 'o', label: 'override once' } : k.key === '/forget' ? { key: 'd', label: 'forget memory' } : k) : v.kind === 'gate' ? v.gate.keys : [];
};

/** `width` is the room the view is laid out to — a dialog's, less its indent; the report is the one that reads it.
 *  `titles` is the client's held naming context, including older work whose planning was not replayed. */
export const screenOfView = (v: Viewed, width?: number, titles?: Titles, o: { readonly full?: boolean } = {}): Screen => {
  switch (v.kind) {
    case 'why':
      return whyScreen(v.why);
    case 'gate':
      return gateScreen(v.gate);
    case 'plan':
      return planScreen(v.plan, titles);
    case 'report':
      return reportScreen(v.report, width, o);
    case 'memory':
      return memoryScreen(v.memory, width);
    case 'checks':
      return checksScreen(v.checks, width);
  }
};

/** What the open view is *about*, so a client can tell "the same thing still" from "something else now" — the
 *  scroll is reset on the second and kept on the first. */
export const aboutOf = (v: Viewed | null): string => {
  if (v === null) return '';
  switch (v.kind) {
    case 'why':
      return `why:${v.why.name}`;
    case 'gate':
      return `gate:${v.gate.id}`;
    case 'plan':
      return `plan:${v.plan.id}`;
    case 'report':
      return `report:${v.report.id}`;
    case 'memory':
      return `memory:${v.memory.kind}`;
    case 'checks':
      return `checks:${v.checks.path}`;
  }
};

/** What each modal shows for the beat between the line being typed and the socket answering. Not a spinner: the
 *  title and the one field the ask already knows are drawn, so the box is the shape it will be and nothing jumps
 *  when the rows arrive. §6 forbids a surface that says nothing about itself. */
const READING: readonly Hint[] = [{ key: 'esc', label: 'back' }];

export const reading = (kind: Opened['kind'], arg: string): Opened => {
  if (kind === 'report') return { kind, report: { id: arg, summary: 'reading…', branch: '', worktree: '', tests: '', changes: [], doneWhen: [], decisions: [], lessons: [], openQuestions: [], risks: [], findings: [], cost: { total: '', split: '', reviews: [], usage: [], short: '' }, keys: READING } };
  if (kind === 'memory') return { kind, memory: { kind: arg, kept: [], grants: [], at: 0, keys: READING } };
  return { kind, checks: { path: '.briefy.json', source: '', note: 'reading…', declared: [], detected: [], policy: '', keys: READING } };
};
