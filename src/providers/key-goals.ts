// Your yes to browser goals on an API key, where one goal is many paid requests: kept for this computer and for that key
// alone, as another key can bill another account. A no is not kept.
import { hashOf } from '../core/prefix.js';

type Saved = Readonly<Record<string, string>>;
type GoalYes = {
  readonly bind: (from?: { readonly saved: Saved; readonly keep: (saved: Saved) => void }) => void;
  readonly given: (vendor: string, key: string) => boolean;
  readonly give: (vendor: string, key: string) => void;
  /** Whether there was one to take back. */
  readonly takeBack: (vendor: string) => boolean;
};

const MARK_CHARS = 16;
/** Tells one key from another. A key cannot be read out of it. */
const markOf = (key: string): string => hashOf(key).slice(0, MARK_CHARS);

export const createGoalYes = (): GoalYes => {
  const held = new Map<string, string>();
  let keep: (saved: Saved) => void = () => undefined;
  return {
    bind: (from) => {
      held.clear();
      for (const [vendor, mark] of Object.entries(from?.saved ?? {})) held.set(vendor, mark);
      keep = from?.keep ?? (() => undefined);
    },
    given: (vendor, key) => held.get(vendor) === markOf(key),
    give: (vendor, key) => { held.set(vendor, markOf(key)); keep(Object.fromEntries(held)); },
    takeBack: (vendor) => {
      const had = held.delete(vendor);
      if (had) keep(Object.fromEntries(held));
      return had;
    },
  };
};
