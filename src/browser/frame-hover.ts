// A hover the page did not answer, in a frame other than the top, made with the browser's own pointer: a step by its
// words that its own frame did not have runs in the frame that does (`frames.ts elsewhere`), alone, and the runner there
// says the page did not answer it. The place it goes is the merged tree's, read after that runner brought it into view;
// the frame's own numbers count from the frame's corner, not the window's.
import { ok, type Result } from '../core/result.js';
import { frameOf, type Snapshot } from './frames.js';
import type { Answer, Box, Step } from './protocol.js';

type RunAnswer = Extract<Answer, { of: 'run' }>;
const HALF = 0.5;

/** The frame a moved hover's refusal came from, by the answer that carries it. */
const movedIn = new WeakMap<RunAnswer, number>();

const acts = (s: Step): boolean => s.step !== 'wait' && s.step !== 'expect';

/** One program's moved hover, as the runner keeps one of its own (`content-runner.ts pressBefore`): it stands while
 *  nothing but waits and checks follow it, up to the end or the failure. */
export const movedHovers = (): {
  readonly ran: (steps: readonly Step[], done: number) => number;
  readonly moved: (step: Step | undefined, ran: RunAnswer, o: { readonly at: number; readonly frame: number }) => number;
  readonly held: (ran: RunAnswer) => RunAnswer;
} => {
  let hovered: { readonly at: number; readonly frame: number } | null = null;
  return {
    ran: (steps, done) => {
      if (steps.slice(0, done).some(acts)) hovered = null;
      return done;
    },
    moved: (step, ran, o) => {
      if (step?.step === 'hover' && ran.untrusted === 0) hovered = o;
      else if (step === undefined || acts(step)) hovered = null;
      return 1;
    },
    held: (ran) => {
      if (hovered === null || ran.untrusted !== undefined) return ran;
      const answer = { ...ran, untrusted: hovered.at };
      movedIn.set(answer, hovered.frame);
      return answer;
    },
  };
};

/** Whether a box's centre lies inside the window the tree was read in: a press made for real goes to that centre, and a
 *  place past the window's edge is nobody's to press. No window said is no place known. */
export const centreShown = (box: Box, view: { readonly w: number; readonly h: number } | undefined): boolean => {
  const x = box.x + box.w * HALF, y = box.y + box.h * HALF;
  return view !== undefined && x >= 0 && y >= 0 && x < view.w && y < view.h;
};

const said = (words: string): string => words.replace(/\s+/gu, ' ').trim().toLowerCase();

/** The one row of the frame with the step's role and name, as the runner's own `find` compares them, in the window. */
export const placedIn = (step: Step | undefined, frame: number, tree: Snapshot): Box | null => {
  const name = step !== undefined && 'name' in step ? step.name : undefined, role = step !== undefined && 'role' in step ? step.role : undefined;
  if (name === undefined) return null;
  const rows = tree.refs.filter((r) => frameOf(r.ref) === frame && (role === undefined || role === '' || r.role === role) && said(r.name) === said(name));
  const [one] = rows;
  return one !== undefined && rows.length === 1 && centreShown(one.box, tree.view) ? one.box : null;
};

/** Where a moved hover goes, read now; undefined for an answer that carries none. */
export const framedBox = async (stopped: RunAnswer, step: Step | undefined, read: (find: string) => Promise<Result<Snapshot, string>>): Promise<Result<Box | null, string> | undefined> => {
  const frame = movedIn.get(stopped), name = step !== undefined && 'name' in step ? step.name : undefined;
  if (frame === undefined) return undefined;
  if (name === undefined) return ok(null);
  const tree = await read(name);
  return ok(tree.ok ? placedIn(step, frame, tree.value) : null);
};
