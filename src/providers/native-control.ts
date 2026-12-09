// The daemon owns usage choices/cards. Repo hosts ask it before turns; no model or credential is used here.
import { err, type Result } from '../core/result.js';
import type { NativeUsage } from '../core/meter.js';

export type NativeControl = {
  readonly admit: () => Promise<Result<void, string>>;
  readonly halt: (why: string) => Promise<Result<void, string>>;
  readonly problem: (why: string) => void;
  readonly view: () => Promise<NativeUsage | null>;
  readonly configure: (words: readonly string[]) => Promise<Result<string, string>>;
};
let control: NativeControl = {
  admit: () => Promise.resolve(err('Briefy’s native Codex usage guard is not ready. Restart Briefy and retry.')),
  halt: () => Promise.resolve(err('Restart Briefy to recover its native Codex owner safely.')),
  problem: () => undefined,
  view: () => Promise.resolve(null),
  configure: () => Promise.resolve(err('Restart Briefy before changing its native Codex settings.')),
};
export const useNativeControl = (next: NativeControl): void => { control = next; };
export const nativeAdmission = (): Promise<Result<void, string>> => control.admit();
export const nativeProblem = (why: string): void => { if (why !== 'interrupted') control.problem(why); };
export const nativeUsage = (): Promise<NativeUsage | null> => control.view();
export const configureNative = (words: readonly string[]): Promise<Result<string, string>> => control.configure(words);
export const nativeHalt = (why: string): Promise<Result<void, string>> => control.halt(why);
