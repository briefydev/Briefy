// The fixture app's screens as trees, and a phone by script (T22): what the device tests read and act on
// without a simulator — the same shapes `idb` gives for the real fixture (E99), cut down.
import { ok } from '../core/result.js';
import type { ActingHands } from '../drive/hands.js';
import type { Eye } from './eye.js';
import { openApp } from './hands.js';
import type { Platform, Point } from './platform.js';
import type { Node } from './tree.js';

/** An iPhone 17 Pro's screen in points, a row's box, and where the fixture's rows sit. */
const SCREEN = { w: 402, h: 874 };
const ROW = { x: 24, w: 354, h: 48 };
const Y = { heading: 84, line: 128, button: 156, field: 200, shape: 300, tabs: 810 };

export const box = (y: number): Node['box'] => ({ ...ROW, y });
export const app = (name = 'Fixture'): Node => ({ role: 'application', name, box: { x: 0, y: 0, ...SCREEN } });
/** The fixture's Home: a heading, a line, a button, the tab bar's pressables. */
export const HOME = (): Node[] => [app(), { role: 'heading', name: 'Home', box: box(Y.heading) }, { role: 'text', name: 'No rows yet', box: box(Y.line) }, { role: 'button', name: 'Alert', box: box(Y.button) }, { role: 'element', name: 'Home', box: box(Y.tabs) }, { role: 'element', name: 'Add', box: box(Y.tabs) }, { role: 'group', name: '', box: box(0) }];
/** The fixture's Add: a field with what it holds, and Save. */
export const ADD = (name = ''): Node[] => [app(), { role: 'heading', name: 'Add', box: box(Y.heading) }, { role: 'textbox', name: 'Name', box: box(Y.line), value: name }, { role: 'button', name: 'Save', box: box(Y.field) }];
/** The fixture's canvas: nothing named. */
export const CANVAS = (): Node[] => [app(), { role: 'other', name: '', box: box(Y.shape) }];

export type Scripted = { readonly platform: Platform; readonly acts: string[]; screen: Node[]; running: boolean; crash: string | null };

const within = (b: Node['box'], p: Point): boolean => p.x >= b.x && p.x <= b.x + b.w && p.y >= b.y && p.y <= b.y + b.h;

/** A phone by script: the tree is whatever the test set, every act is written down, a tap may move the screen,
 *  and a field tapped holds what is typed into it — struck out by `clear` — the way a real one does. */
export const scripted = (onTap: (s: Scripted, p: Point) => void = () => undefined): Scripted => {
  let focus: Point | null = null;
  const edit = (change: (value: string) => string): void => {
    s.screen = s.screen.map((n) => (n.role === 'textbox' && focus !== null && within(n.box, focus) ? { ...n, value: change(n.value ?? '') } : n));
  };
  const s: Scripted = {
    acts: [],
    screen: HOME(),
    running: true,
    crash: null,
    platform: {
      tree: () => Promise.resolve(ok(s.screen)),
      tap: (p) => { s.acts.push(`tap ${String(p.x)},${String(p.y)}`); focus = p; onTap(s, p); return Promise.resolve(ok('')); },
      swipe: (a, b) => { s.acts.push(`swipe ${String(a.y)}→${String(b.y)}`); return Promise.resolve(ok('')); },
      text: (t) => { s.acts.push(`text ${t}`); edit((v) => v + t); return Promise.resolve(ok('')); },
      key: (k) => { s.acts.push(`key ${k}`); return Promise.resolve(ok('')); },
      clear: (n) => { s.acts.push(`clear ${String(n)}`); edit((v) => v.slice(0, Math.max(0, v.length - n))); return Promise.resolve(ok('')); },
      hideKeyboard: () => { s.acts.push('hide keyboard'); s.screen = s.screen.filter((n) => n.role !== 'keyboard'); return Promise.resolve(ok('')); },
      button: (b) => { s.acts.push(`button ${b}`); return Promise.resolve(ok('')); },
      launch: (a) => { s.acts.push(`launch ${a}`); return Promise.resolve(ok('')); },
      terminate: () => Promise.resolve(ok('')),
      install: () => Promise.resolve(ok('')),
      openUrl: (u) => { s.acts.push(`open ${u}`); return Promise.resolve(ok('')); },
      screenshot: () => Promise.resolve(ok(Buffer.from('png'))),
      running: () => Promise.resolve(ok(s.running)),
      front: () => Promise.resolve(ok('dev.fixture')),
      crash: () => Promise.resolve(s.crash),
    },
  };
  return s;
};

export const device = { platform: 'ios' as const, udid: 'U', name: 'iPhone', screen: { ...SCREEN, scale: 3 } };
/** The hands on the fixture app, on a phone by script. */
export const opened = async (s: Scripted, eye: Eye = () => Promise.resolve(null)): Promise<ActingHands> => {
  const hands = await openApp({ device, platform: s.platform, app: 'dev.fixture', eye, log: () => undefined });
  if (!hands.ok) throw new Error(hands.error);
  return hands.value;
};
