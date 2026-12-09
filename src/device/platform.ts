// What the two platforms answer alike (T22): the acts that touch the screen and the control of an app around
// them. `ios.ts` speaks `idb` and `simctl`, `android.ts` speaks `adb` and the accessibility helper; the runner
// (`hands.ts`) speaks only this.
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { err, ok, type Result } from '../core/result.js';
import type { Node } from './tree.js';

export type Point = { readonly x: number; readonly y: number };

/** The acts on the screen, every one answered when it has landed — never a sleep after. Points are in the
 *  tree's own units (points on iOS, pixels on Android), so a node's box centre is where a tap goes. */
type Acts = {
  readonly tree: () => Promise<Result<readonly Node[], string>>;
  readonly tap: (p: Point) => Promise<Result<string, string>>;
  readonly swipe: (from: Point, to: Point) => Promise<Result<string, string>>;
  readonly text: (s: string) => Promise<Result<string, string>>;
  readonly key: (name: string) => Promise<Result<string, string>>;
  /** What a field holds, struck out: `n` backspaces, one call. */
  readonly clear: (n: number) => Promise<Result<string, string>>;
  /** The keyboard put away, when the platform has a way — Android's Back does it; iOS has no one key. */
  readonly hideKeyboard: () => Promise<Result<string, string>>;
  readonly button: (name: string) => Promise<Result<string, string>>;
};

/** An app, around the acts. `crash` is the crash line of the app since `sinceMs`, or null: what ends a goal
 *  with the reason as its `why`. */
type Apps = {
  readonly launch: (app: string) => Promise<Result<string, string>>;
  readonly terminate: (app: string) => Promise<Result<string, string>>;
  readonly install: (path: string) => Promise<Result<string, string>>;
  readonly openUrl: (url: string) => Promise<Result<string, string>>;
  readonly screenshot: () => Promise<Result<Buffer, string>>;
  readonly running: (app: string) => Promise<Result<boolean, string>>;
  /** The app in front, by its id — what a goal with no app named starts in. */
  readonly front: () => Promise<Result<string, string>>;
  readonly crash: (app: string, sinceMs: number) => Promise<string | null>;
};

export type Platform = Acts & Apps;

/** A key a step names → the platform's code for it, or what keys there are. */
export const keyCode = (table: Readonly<Record<string, string>>, name: string): Result<string, string> => {
  const code = table[name.toLowerCase()];
  return code === undefined ? err(`device: no key called ${name} — ${Object.keys(table).join(', ')}`) : ok(code);
};

/** A picture the platform can only write to a file: written to a temp one, read, the file gone. */
export const viaFile = async (write: (file: string) => Promise<Result<string, string>>): Promise<Result<Buffer, string>> => {
  const dir = mkdtempSync(join(tmpdir(), 'briefy-shot-'));
  const file = join(dir, 'screen.png');
  try {
    const took = await write(file);
    return took.ok ? ok(readFileSync(file)) : took;
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
};
