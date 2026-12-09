// The door to `idb` (T22): what the iPhone simulator's hands say to it — the tree, a tap, a swipe, text, a key,
// a button, a screenshot, the apps — behind one interface with two doors. The companion door (`companion.ts`)
// speaks gRPC to `idb_companion` on its socket: a tap in 2 ms, the tree in 40, nineteen characters typed whole
// in 10 — the way a tester's finger is fast. The CLI door runs `idb ui …`, a Python process a call, ~150 ms
// each, and drops keystrokes into a React Native field; it is the door when the companion cannot be reached,
// said once in the log. The companion is idb's own daemon, started by `idb connect` when it is not up.
import { z } from 'zod';
import { existsSync } from 'node:fs';
import { err, ok, type Result } from '../core/result.js';
import { companionDoor } from './companion.js';
import type { Shell } from './channel.js';
import type { Platform } from './platform.js';
import type { Device } from './protocol.js';

/** One app on the simulator, as `list-apps` says it. */
type App = { readonly id: string; readonly name: string; readonly running: boolean };

/** The door: the platform's own tap, swipe, text, button and screenshot, plus the tree as JSON text, the apps,
 *  and HID usage codes pressed one after the other. */
export type IdbDoor = Pick<Platform, 'tap' | 'swipe' | 'text' | 'button' | 'screenshot'> & {
  readonly tree: () => Promise<Result<string, string>>;
  /** The simulator's screen in points, and its scale. */
  readonly screen: () => Promise<Result<Device['screen'], string>>;
  readonly apps: () => Promise<Result<readonly App[], string>>;
  readonly keys: (codes: readonly number[]) => Promise<Result<string, string>>;
  readonly close: () => void;
};

/** HID usage codes by the key's name in a step (`idb ui key`). */
export const KEYS: Readonly<Record<string, string>> = { enter: '40', return: '40', escape: '41', backspace: '42', delete: '42', tab: '43', space: '44' };
export const BACKSPACE = 42;
const SHIFT = 225;

/** A character → its HID usage code, and whether it is shifted — idb's own key map. */
const CODES = new Map<string, readonly [number, boolean]>();
const LETTERS_FROM = 4;
const DIGITS_FROM = 30;
const PLAIN: Readonly<Record<string, number>> = { '\n': 40, ' ': 44, '-': 45, '=': 46, '[': 47, ']': 48, '\\': 49, ';': 51, "'": 52, '`': 53, ',': 54, '.': 55, '/': 56 };
const SHIFTED: Readonly<Record<string, number>> = { '!': 30, '@': 31, '#': 32, $: 33, '%': 34, '^': 35, '&': 36, '*': 37, '(': 38, ')': 39, _: 45, '+': 46, '{': 47, '}': 48, '|': 49, ':': 51, '"': 52, '~': 53, '<': 54, '>': 55, '?': 56 };
const LETTERS = 'abcdefghijklmnopqrstuvwxyz';
const DIGITS = '1234567890';
for (let i = 0; i < LETTERS.length; i += 1) {
  CODES.set(LETTERS.charAt(i), [LETTERS_FROM + i, false]);
  CODES.set(LETTERS.charAt(i).toUpperCase(), [LETTERS_FROM + i, true]);
}
for (let i = 0; i < DIGITS.length; i += 1) CODES.set(DIGITS.charAt(i), [DIGITS_FROM + i, false]);
for (const [ch, code] of Object.entries(PLAIN)) CODES.set(ch, [code, false]);
for (const [ch, code] of Object.entries(SHIFTED)) CODES.set(ch, [code, true]);

/** A press as HID events: down, up — a shifted one inside shift's own down and up. */
export type Press = { readonly code: number; readonly shift: boolean };
export const pressesOf = (text: string): Result<readonly Press[], string> => {
  const out: Press[] = [];
  for (const ch of text) {
    const found = CODES.get(ch);
    if (found === undefined) return err(`device: no key for “${ch}” — the simulator's keyboard has none`);
    out.push({ code: found[0], shift: found[1] });
  }
  return ok(out);
};
export { SHIFT };

const APP_LINE = /^(\S+) \| (.*?) \| \S+ \| [^|]* \| (\w+) \|/u;
const idbScreen = z.object({ screen_dimensions: z.object({ density: z.number(), width_points: z.number(), height_points: z.number() }) });

/** The CLI door: `idb ui …`, one process a call. */
export const cliDoor = (sh: Shell, idb: string, udid: string): IdbDoor => {
  const ui = (args: readonly string[]): Promise<Result<string, string>> => sh(idb, ['ui', ...args, '--udid', udid]);
  return {
    tree: () => ui(['describe-all', '--nested', '--json']),
    screen: async () => {
      const said = await sh(idb, ['describe', '--json', '--udid', udid]);
      if (!said.ok) return said;
      const dims = idbScreen.safeParse(JSON.parse(said.value));
      return dims.success ? ok({ w: dims.data.screen_dimensions.width_points, h: dims.data.screen_dimensions.height_points, scale: dims.data.screen_dimensions.density }) : err('device: idb describe did not say the screen');
    },
    apps: async () => {
      const said = await sh(idb, ['list-apps', '--udid', udid]);
      if (!said.ok) return said;
      return ok(said.value.split('\n').flatMap((l) => { const m = APP_LINE.exec(l); return m === null ? [] : [{ id: m[1] ?? '', name: m[2] ?? '', running: m[3] === 'Running' }]; }));
    },
    tap: (p) => ui(['tap', String(p.x), String(p.y)]),
    swipe: (a, b) => ui(['swipe', String(a.x), String(a.y), String(b.x), String(b.y)]),
    text: async (s) => {
      // One character a call: a React Native field is a controlled input that re-renders on every change and
      // drops the keys that land meanwhile — "the quick brown fox" in one call came out "The q" (2026-09-18).
      for (const ch of s) {
        const typed = await ui(['text', ch]);
        if (!typed.ok) return typed;
      }
      return ok('');
    },
    keys: (codes) => ui(['key-sequence', ...codes.map(String)]),
    button: (name) => ui(['button', name.toUpperCase()]),
    screenshot: () => Promise.resolve(err('device: the CLI door takes no screenshot; simctl does')),
    close: () => undefined,
  };
};

const socketOf = (udid: string): string => `/tmp/idb/${udid}_companion.sock`;

/** The door to this simulator: the companion, started if it is not up; the CLI when it cannot be reached. */
export const idbDoor = async (sh: Shell, idb: string, udid: string, log: (line: string) => void): Promise<IdbDoor> => {
  if (!existsSync(socketOf(udid))) await sh(idb, ['connect', udid]);
  const companion = await companionDoor(socketOf(udid));
  if (companion.ok) return companion.value;
  log(`device: ${companion.error}; using the idb CLI, one process a call`);
  return cliDoor(sh, idb, udid);
};
