// What a screen does, read between two trees (T22, D4 "eyes = facts"): there is no script inside a phone app
// the way there is in a page, so the facts are what two reads of the tree say when set side by side — the
// foreground app or its top view is another (`screen`: what a route is on a phone), an alert came or went
// (`dialog`), the keyboard is up or down (`keyboard`) — and the runner (`run.ts`) adds `idle`, `count` and the
// crash line. Every fact is a line for the validator, the way the browser's are.
import type { DeviceFact } from './protocol.js';
import type { Node } from './tree.js';

/** One read of a screen, summed up: which app, which view, whether an alert is up and what it says, whether the
 *  keyboard is. */
export type Screen = { readonly nodes: readonly Node[]; readonly app: string; readonly view: string; readonly dialog: string | null; readonly keyboard: boolean };

/** The view's name: the first heading, else the first named node that is only said (a title, a line of text) —
 *  what a screen is called in a `screen` fact and on the planner's state line. */
const SAID_ONLY: ReadonlySet<string> = new Set(['text', 'other']);
const viewOf = (nodes: readonly Node[]): string => nodes.find((n) => n.role === 'heading' && n.name !== '')?.name ?? nodes.find((n) => SAID_ONLY.has(n.role) && n.name !== '')?.name ?? '';

/** An alert's words. Android lists the alert as a node of its own (`android:id/parentPanel` → `dialog`, every
 *  named node inside its box its words). iOS lists nothing else while an alert is up — the alert is modal to
 *  accessibility — so an alert there is the shape of what is left: a few texts and one to three buttons, no
 *  heading, nothing else. */
const ALERT_NODES = 6;
const ALERT_BUTTONS = 3;
const dialogOf = (nodes: readonly Node[]): string | null => {
  const box = nodes.find((n) => n.role === 'dialog');
  if (box !== undefined) {
    const inside = nodes.filter((n) => n !== box && n.name !== '' && n.box.x >= box.box.x && n.box.y >= box.box.y && n.box.x + n.box.w <= box.box.x + box.box.w + 1 && n.box.y + n.box.h <= box.box.y + box.box.h + 1);
    return [box.name, ...inside.map((n) => n.name)].filter((w) => w !== '').join(' · ');
  }
  const rest = nodes.filter((n) => n.role !== 'application' && n.role !== 'window');
  const buttons = rest.filter((n) => n.role === 'button').length;
  const shaped = rest.length > 0 && rest.length <= ALERT_NODES && buttons >= 1 && buttons <= ALERT_BUTTONS && rest.every((n) => n.role === 'text' || n.role === 'button');
  return shaped ? rest.map((n) => n.name).filter((w) => w !== '').join(' · ') : null;
};

export const screenOf = (nodes: readonly Node[]): Screen => ({ nodes, app: nodes.find((n) => n.role === 'application')?.name ?? '', view: viewOf(nodes), dialog: dialogOf(nodes), keyboard: nodes.some((n) => n.role === 'keyboard') });

/** The facts between two reads: nothing when nothing moved. */
export const factsBetween = (before: Screen | null, after: Screen): readonly DeviceFact[] => {
  const moved = before?.app !== after.app || before.view !== after.view;
  const dialog = (before?.dialog ?? null) !== after.dialog;
  const keyboard = before !== null && before.keyboard !== after.keyboard;
  return [
    ...(moved ? [{ kind: 'screen', data: { app: after.app, view: after.view } } satisfies DeviceFact] : []),
    ...(dialog ? [{ kind: 'dialog', data: { open: after.dialog !== null, text: after.dialog ?? '' } } satisfies DeviceFact] : []),
    ...(keyboard ? [{ kind: 'keyboard', data: { up: after.keyboard } } satisfies DeviceFact] : []),
  ];
};

const viewSaid = (d: { readonly app: string; readonly view: string }): string => `${d.app}${d.view === '' ? '' : ` · ${d.view}`}`;
const dialogSaid = (d: { readonly open: boolean; readonly text: string }): string => (d.open ? `dialog opened: "${d.text}"` : 'dialog closed');

/** A fact as the validator reads it. */
export const factSaid = (f: DeviceFact): string => {
  switch (f.kind) {
    case 'screen':
      return `screen → ${viewSaid(f.data)}`;
    case 'dialog':
      return dialogSaid(f.data);
    case 'keyboard':
      return f.data.up ? 'keyboard up' : 'keyboard down';
    case 'idle':
      return 'idle';
    case 'count':
      return `count "${f.data.name}" = ${String(f.data.n)}`;
    case 'picture':
      return `a picture of the screen was taken → ${f.data.path}`;
    case 'crash':
      return `crash: ${f.data.text}`;
    case 'console':
      return `console ${f.data.level}: ${f.data.text}`;
  }
};
