// **A vendor's loop says it is at work while a tool of it runs.** A chat round ends on ten minutes of silence
// (`harness/turn.ts roundClock`), and a long test run or a card nobody has answered yet says nothing. The CLI is not
// silent then: it is waiting. An agent with nothing open and nothing to say still ends at the limit.
const BEAT_MS = 30_000;

export type Heartbeat = {
  /** Something came from the CLI, drawn or not. */
  readonly stirred: () => void;
  readonly stop: () => void;
};

/** `say` at each beat while `busy`, or where the CLI stirred since the last one. */
export const heartbeat = (busy: () => boolean, say: () => void): Heartbeat => {
  let heard = false;
  const timer = setInterval(() => {
    if (heard || busy()) say();
    heard = false;
  }, BEAT_MS);
  timer.unref();
  return { stirred: () => { heard = true; }, stop: () => { clearInterval(timer); } };
};
