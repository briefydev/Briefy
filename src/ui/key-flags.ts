// Keyboard modifiers shared by input decoding, routing and pointer-generated keys.
export type KeyFlags = {
  /** Command on Mac, Super on other keyboards; distinct from Option/Alt. */
  readonly super?: boolean;
  readonly upArrow: boolean;
  readonly downArrow: boolean;
  readonly leftArrow: boolean;
  readonly rightArrow: boolean;
  readonly pageUp: boolean;
  readonly pageDown: boolean;
  readonly home: boolean;
  readonly end: boolean;
  readonly return: boolean;
  readonly escape: boolean;
  readonly ctrl: boolean;
  readonly shift: boolean;
  readonly tab: boolean;
  readonly backspace: boolean;
  readonly delete: boolean;
  readonly meta: boolean;
};

/** Every flag down: what a caller passes when the key it is standing in for is a plain letter and nothing else.
 *  Two of them wrote this literal out — an eval's own kit, and the pointer standing in for `^A a` — and one
 *  declaration is enough (R7). */
export const NO_KEYS: KeyFlags = { upArrow: false, downArrow: false, leftArrow: false, rightArrow: false, pageUp: false, pageDown: false, home: false, end: false, return: false, escape: false, ctrl: false, shift: false, tab: false, backspace: false, delete: false, meta: false };
