// Stop: in the send button's place while a turn runs and the field holds nothing to send. It names the turn it stops, by
// its line, and stops that one by its id; pressed, it is quiet until the daemon says that the turn ended,
// or that the press stopped nothing.
import { cutAt } from '../src/core/fit.js';
import { must } from './page.js';

/** As much of a turn's line as names it. */
const NAME_CHARS = 60;
const nameOf = (input: string): string => {
  const [first = ''] = input.trim().split('\n');
  if (first === '') return 'this turn';
  return first.length > NAME_CHARS ? `“${first.slice(0, cutAt(first, NAME_CHARS))}…”` : `“${first}”`;
};

type Running = { readonly name: string; pressed: boolean };
type Options = { readonly onStop: (turnId: string) => void; /** Whether the field holds nothing to send. */ readonly empty: () => boolean };
export type Stop = {
  /** A turn runs, by its line as it stands now; one already pressed stays so. */
  readonly runs: (turnId: string, input: string) => void;
  readonly ended: (turnId: string) => void;
  /** A press that stopped nothing: the button of a turn that still runs can be pressed again. */
  readonly missed: (turnId: string) => void;
  /** No turn is known to run: the connection is gone. */
  readonly clear: () => void;
  readonly draw: () => void;
  /** Whether a turn is known to run. */
  readonly running: () => boolean;
  /** What the button does, from a key too: the turn that began last is stopped, once. */
  readonly press: () => void;
};

export const installStop = ({ onStop, empty }: Options): Stop => {
  const stop = must('stop');
  const sender = must('send');
  const running = new Map<string, Running>();
  /** The turn that began last: the one the user sees running. */
  const latest = (): readonly [string, Running] | undefined => [...running].at(-1);
  const draw = (): void => {
    const turn = latest()?.[1];
    const shown = turn !== undefined && empty();
    stop.hidden = !shown;
    sender.hidden = shown;
    if (turn === undefined) return;
    stop.toggleAttribute('disabled', turn.pressed);
    stop.ariaLabel = `${turn.pressed ? 'Stopping' : 'Stop'} ${turn.name}`;
    stop.title = stop.ariaLabel;
  };
  const press = (): void => {
    const turn = latest();
    if (turn === undefined || turn[1].pressed) return;
    turn[1].pressed = true;
    onStop(turn[0]);
    draw();
    // The button goes quiet and then goes: the keyboard is not left on it.
    must('input').focus();
  };
  stop.addEventListener('click', press);
  return {
    runs: (turnId, input) => {
      running.set(turnId, { name: nameOf(input), pressed: running.get(turnId)?.pressed ?? false });
      draw();
    },
    ended: (turnId) => {
      running.delete(turnId);
      draw();
    },
    missed: (turnId) => {
      const turn = running.get(turnId);
      if (turn !== undefined) turn.pressed = false;
      draw();
    },
    clear: () => {
      running.clear();
      draw();
    },
    draw,
    running: () => latest() !== undefined,
    press,
  };
};
