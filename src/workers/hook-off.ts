// Whether the user switched Briefy's hook off in their CLI, looked at for as long as a session is open. The choice is theirs: the
// session's row says so until the hook is on again, and nothing is held back or put back.
import { tryCatch } from '../core/result.js';

const LOOK_MS = 1000;
export type HookOff = { /** What the row says now, or null while the hook is on. */ readonly line: () => string | null; readonly close: () => void };
/** `now`: what the row is to say, or null. `changed`: told each time that is another. */
export const hookOff = (now: () => Promise<string | null>, changed: () => void): HookOff => {
  let last: string | null = null, looking = false, closed = false;
  const look = async (): Promise<void> => {
    if (looking) return;
    looking = true;
    const said = await tryCatch(now);
    looking = false;
    if (closed || !said.ok || said.value === last) return;
    last = said.value;
    changed();
  };
  const timer = setInterval(() => { void look(); }, LOOK_MS).unref();
  return { line: () => last, close: () => { closed = true; clearInterval(timer); } };
};
