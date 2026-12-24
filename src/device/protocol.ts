// The phone's contract (T22): what the device hands can be asked and what they answer — the same shape as the
// browser's (`browser/protocol.ts`), on a channel that is two local processes instead of a socket. A step
// program is the shared grammar (`drive/steps.ts`) with the phone's verbs — `tap`, `swipe` — and the phone's
// signals and facts: `screen` (the foreground app or its top view changed), `idle` (the tree unchanged for
// `IDLE_MS`), `text` (words on the screen); `dialog` (an alert or a sheet), `count` (nodes called so), `keyboard`
// (up or down). A screen is read as refs — the ref shape of the browser's mirror, made from the accessibility
// tree, never from pixels (D4) — so `drive/tree.ts` keeps, diffs and fingerprints it unchanged.
import { z } from 'zod';
import { expectShape, foreseen, keyStep, named, pictureStep, typeStep, waitShape } from '../drive/steps.js';

/** One booted target the daemon can drive: a simulator or an emulator, by platform, with its screen in the
 *  tree's units — points on iOS, pixels on Android (`scale` units → pixels, for a screenshot the eye (T6) reads).
 *  Nothing crosses a wire here, so these are types, not schemas: the channel is two local programs. */
export type Device = { readonly platform: 'ios' | 'android'; readonly udid: string; readonly name: string; readonly screen: { readonly w: number; readonly h: number; readonly scale: number } };

/** The phone's step program. `tap` presses an element; `swipe` drags across one, or the screen in a direction;
 *  `type` taps the field first and types into it; `key` is one key on what has focus. */
export const deviceStep = z.discriminatedUnion('step', [
  z.object({ step: z.literal('tap'), ...named, ...foreseen }),
  typeStep,
  keyStep,
  z.object({ step: z.literal('swipe'), ...named, dir: z.enum(['up', 'down', 'left', 'right']).optional(), ...foreseen }),
  z.object({ ...waitShape, signal: z.enum(['screen', 'idle', 'text']) }),
  z.object({ ...expectShape, fact: z.enum(['screen', 'text', 'dialog', 'count', 'keyboard']) }),
  pictureStep,
]);
export type DeviceStep = z.infer<typeof deviceStep>;

/** What a screen does, as the daemon reads it between two trees (D4 "eyes = facts", `facts.ts`): the foreground
 *  moved, an alert opened or closed, the keyboard came up or went, the screen went quiet, a name's count moved,
 *  a picture of it was taken,
 *  the app crashed (the crash report's line), the app's own console said something. */
export type DeviceFact =
  | { readonly kind: 'screen'; readonly data: { readonly app: string; readonly view: string } }
  | { readonly kind: 'dialog'; readonly data: { readonly open: boolean; readonly text: string } }
  | { readonly kind: 'keyboard'; readonly data: { readonly up: boolean } }
  | { readonly kind: 'idle'; readonly data: { readonly ms: number } }
  | { readonly kind: 'count'; readonly data: { readonly name: string; readonly n: number } }
  | { readonly kind: 'picture'; readonly data: { readonly path: string } }
  | { readonly kind: 'crash'; readonly data: { readonly app: string; readonly text: string } }
  | { readonly kind: 'console'; readonly data: { readonly level: 'error' | 'warn'; readonly text: string } };

/** A screen is idle after this long with the same tree (T22): the wait every read and every step settles on,
 *  never a sleep — the tree is read again and again, and the clock between two equal reads is the signal. */
export const IDLE_MS = 300;
/** A screen with fewer named nodes than this is tree-less — a canvas, a game, a chart — and its elements are
 *  found by the eye (T6) when one is on this machine, never by a loop over an empty tree. */
export const TREELESS_BELOW = 3;
/** How long one act on the hands may take before it is an error: a tap through `idb` is a fifth of a second;
 *  ten is a companion that is gone. */
export const ACT_TIMEOUT_MS = 10_000;
/** What `device.read()` says a screen in at most, one line an element: past any screen a person reads, and short of a web
 *  view that lists its whole page. */
export const READ_LINES = 400;
